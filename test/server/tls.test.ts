// TLS：证书文件变了自动热换；走 TLS 的登录 cookie 带 Secure；明文监听非 loopback 地址时提醒一句。
// 要用 openssl 现做自签证书；没有 openssl 的机器跳过。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { HOME, sleep } from '../fakes/harness.ts';
import { createFake } from '../fakes/adapter.ts';
import { createApp } from '../../src/main.ts';
import type { Config } from '../../src/contracts.ts';

const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const cfg = (dataDir: string, listen: Config['listen'], cookie: string): Config =>
  ({ dataDir, listen, publicUrls: [], allowIPs: [], name: 'tls-test', cookie, shareDays: 7, backends: null });

function makeCert(dir: string, cn: string, name: string): { cert: string; key: string } {
  const cert = path.join(dir, `${name}.pem`), key = path.join(dir, `${name}.key`);
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${cn}`];
  const r = spawnSync('openssl', args, { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { cert, key };
}
const cnOf = (port: number) => new Promise<string>((ok, no) => {
  const s = tls.connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => { const c = s.getPeerCertificate().subject.CN; s.end(); ok(String(c)); });
  s.on('error', no);
});

describe('TLS', { skip: !hasOpenssl && '没有 openssl' }, () => {
  it('https 监听：登录 cookie 带 Secure；证书文件换了自动用新的，不用重启', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-tls-'));
    const a = makeCert(dir, 'cert-a.example.test', 'a'), b = makeCert(dir, 'cert-b.example.test', 'b');
    const live = { cert: path.join(dir, 'live.pem'), key: path.join(dir, 'live.key') };
    fs.copyFileSync(a.cert, live.cert); fs.copyFileSync(a.key, live.key);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-tlsdata-'));
    const config = cfg(dataDir, [{ host: '127.0.0.1', port: 0, filePort: 0, tls: live }], 'am_t');
    const app = createApp(config, { adapters: [createFake({ dir: path.join(dir, 's') })], publicDir: path.join(dir, 'pub'), tlsCheckMs: 100 });
    const [info] = await app.listen();
    try {
      assert.equal(info!.tls, true);
      assert.equal(await cnOf(info!.port), 'cert-a.example.test');
      assert.equal(await cnOf(info!.filePort), 'cert-a.example.test', '文件端口同一张证书');
      const r = await new Promise<{ status: number; cookie: string }>((ok, no) => {
        https.get({ host: '127.0.0.1', port: info!.port, path: `/?k=${app.auth.token}`, rejectUnauthorized: false }, (res) => {
          res.resume();
          ok({ status: res.statusCode ?? 0, cookie: String(res.headers['set-cookie']?.[0]) });
        }).on('error', no);
      });
      assert.equal(r.status, 303);
      assert.match(r.cookie, /; Secure/);
      // 证书续期：文件内容变了
      fs.copyFileSync(b.cert, live.cert); fs.copyFileSync(b.key, live.key);
      let cn = '';
      for (let i = 0; i < 30 && cn !== 'cert-b.example.test'; i++) { await sleep(100); cn = await cnOf(info!.port); }
      assert.equal(cn, 'cert-b.example.test');
      assert.equal(await cnOf(info!.filePort), 'cert-b.example.test');
      // 写了一半 / 读不了：沿用旧的，不崩
      fs.writeFileSync(live.cert, 'garbage');
      await sleep(300);
      assert.equal(await cnOf(info!.port), 'cert-b.example.test');
    } finally { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('证书文件不存在：启动时报一句人话，端口不留着', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-tlsdata-'));
    const tlsFiles = { cert: '/nonexistent/c.pem', key: '/nonexistent/k.pem' };
    const config = cfg(dataDir, [{ host: '127.0.0.1', port: 0, filePort: 0, tls: tlsFiles }], 'am_t');
    const app = createApp(config, { adapters: [], publicDir: HOME });
    try { await assert.rejects(app.listen(), /读不了证书文件/); } finally { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
});

describe('明文监听', () => {
  it('非 loopback 地址上没配 TLS：启动时打印一行提醒；loopback 不提醒', async () => {
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (...a: unknown[]) => { warns.push(a.join(' ')); };
    const mk = (host: string) => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-plain-'));
      const config = cfg(dataDir, [{ host, port: 0, filePort: 0 }], 'am_p');
      return { dataDir, app: createApp(config, { adapters: [], publicDir: HOME }) };
    };
    const a = mk('127.0.0.1'), b = mk('0.0.0.0');
    try {
      await a.app.listen();
      assert.deepEqual(warns.filter((w) => w.includes('明文')), []);
      await b.app.listen();
      const w = warns.filter((x) => x.includes('明文'));
      assert.equal(w.length, 1);
      assert.match(w[0]!, /0\.0\.0\.0:\d+ 是明文 HTTP，只在可信网络里用/);
    } finally {
      console.warn = orig;
      await a.app.close(); await b.app.close();
      fs.rmSync(a.dataDir, { recursive: true, force: true }); fs.rmSync(b.dataDir, { recursive: true, force: true });
    }
  });
});
