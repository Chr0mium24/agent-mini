import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { HOME, sleep, startServer } from '../fakes/harness.ts';

const UUID0 = '00000000-0000-4000-8000-000000000000';

describe('分享', () => {
  it('建 → 列 → 不登录也能看（只读页）→ 撤销；链接的地址按请求 / publicUrls 拼', async () => {
    const h = await startServer({ config: { publicUrls: [] } });
    try {
      const id = h.fake.seed({ cwd: `${HOME}/proj`, title: '要分享的' });
      const made = (await h.req('/api/share', { body: { id, tz: 'Asia/Shanghai' } })).json<{ t: string; at: number; exp: number; url: string }>();
      assert.match(made.t, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(made.url, `http://127.0.0.1:${h.port}/s/${made.t}/`);
      assert.equal(made.exp - made.at, 7 * 864e5);
      const list = (await h.req(`/api/shares?id=${id}`)).json<{ items: { t: string; url: string; n: number }[] }>();
      assert.deepEqual(list.items.map((x) => x.t), [made.t]);
      assert.equal(list.items[0]!.url, made.url);
      // 不用登录
      const page = await h.req(`/s/${made.t}/`, { cookie: false });
      assert.equal(page.status, 200);
      assert.match(String(page.headers['content-security-policy']), /sandbox/);
      assert.ok(!/<script/i.test(page.text()));
      assert.equal((await h.req(`/s/${'B'.repeat(22)}/`, { cookie: false })).status, 404);
      assert.deepEqual((await h.req('/api/unshare', { body: { t: made.t } })).json(), { ok: true });
      assert.equal((await h.req(`/s/${made.t}/`, { cookie: false })).status, 404);
      assert.deepEqual((await h.req('/api/unshare', { body: { t: made.t } })).json(), { ok: false });
      // 空会话不能分享
      const e = await h.req('/api/share', { body: { id: UUID0 } });
      assert.ok(e.status >= 400 && e.status < 500, String(e.status));
      assert.equal((await h.req('/api/share', { body: { id: 'x' } })).status, 400);
      assert.equal((await h.req('/api/shares?id=x')).status, 400);
    } finally { await h.close(); }
  });

  it('配了 publicUrls：链接用第一个；分享页不看 allowIPs', async () => {
    const h = await startServer({ config: { publicUrls: [{ url: 'https://mini.example.com', files: null }], allowIPs: ['192.0.2.7'] }, noLogin: true });
    try {
      const login = await h.req(`/?k=${h.token}`, { cookie: false, headers: { 'x-forwarded-for': '192.0.2.7' } });
      h.cookie = String(login.headers['set-cookie']?.[0]).split(';')[0]!;
      const id = h.fake.seed({ cwd: `${HOME}/proj` });
      const hdr = { 'x-forwarded-for': '192.0.2.7' };
      const made = (await h.req('/api/share', { body: { id }, headers: hdr })).json<{ t: string; url: string }>();
      assert.equal(made.url, `https://mini.example.com/s/${made.t}/`);
      assert.equal((await h.req(`/s/${made.t}/`, { cookie: false })).status, 200, '外人（不在白名单）也能看分享页');
    } finally { await h.close(); }
  });
});

describe('接口细节', () => {
  it('/api/dirs：子文件夹、上一级、不存在的；点开头的不列', async () => {
    const h = await startServer();
    try {
      fs.mkdirSync(path.join(HOME, 'proj/b-dir'), { recursive: true });
      fs.mkdirSync(path.join(HOME, 'proj/a-dir/inner'), { recursive: true });
      fs.mkdirSync(path.join(HOME, 'proj/.hidden-dir'), { recursive: true });
      fs.mkdirSync(path.join(HOME, 'proj/Thing.app'), { recursive: true });
      fs.writeFileSync(path.join(HOME, 'proj/file.txt'), 'x');
      const r = (await h.req('/api/dirs?p=' + encodeURIComponent(`${HOME}/proj`))).json<{ p: string; up: string; dirs: string[] }>();
      assert.equal(r.p, `${HOME}/proj`); assert.equal(r.up, HOME);
      assert.deepEqual(r.dirs, ['a-dir', 'b-dir']);
      assert.equal((await h.req('/api/dirs?p=~')).json<{ p: string }>().p, HOME);
      assert.equal((await h.req('/api/dirs')).json<{ p: string }>().p, HOME);
      assert.equal((await h.req('/api/dirs?p=/')).json<{ up: unknown }>().up, null);
      assert.match((await h.req('/api/dirs?p=' + encodeURIComponent(`${HOME}/nope`))).json<{ error: string }>().error, /不在了/);
    } finally { await h.close(); }
  });

  it('/api/session：id 要合法；end 要是非负整数；没文件的新会话是空的不是 500', async () => {
    const h = await startServer();
    try {
      assert.equal((await h.req('/api/session?id=zzz')).status, 400);
      assert.equal((await h.req('/api/session')).status, 400);
      const empty = await h.req(`/api/session?id=${UUID0}`);
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.json<{ items: unknown[]; id: string; b: string }>().items, []);
      const id = h.fake.seed({ cwd: `${HOME}/proj` });
      await h.req(`/api/session?id=${id}&end=100`);
      assert.equal(h.fake.reads.at(-1)!.end, 100);
      await h.req(`/api/session?id=${id}&end=-5`);
      assert.equal(h.fake.reads.at(-1)!.end, undefined);
      await h.req(`/api/session?id=${id}&end=abc`);
      assert.equal(h.fake.reads.at(-1)!.end, undefined);
      const v = (await h.req(`/api/session?id=${id}`)).json<{ b: string; quota: unknown; items: unknown[] }>();
      assert.equal(v.b, 'fake');
      assert.equal(v.quota, null);
    } finally { await h.close(); }
  });

  it('坏 JSON 当空对象；错误响应是 { error }；POST 没带 body 也不崩', async () => {
    const h = await startServer();
    try {
      const r = await h.req('/api/send', { body: '{oops', headers: { 'content-type': 'application/json' } });
      assert.equal(r.status, 400);
      assert.equal(r.json<{ error: string }>().error, 'empty');
      assert.equal((await h.req('/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' } })).status, 200);
      assert.equal((await h.req('/api/stream?id=' + UUID0, { method: 'POST', body: {} })).status, 404);
    } finally { await h.close(); }
  });

  it('大的 JSON 响应会 gzip', async () => {
    const h = await startServer();
    try {
      for (let i = 0; i < 40; i++) h.fake.seed({ cwd: '/home/me/proj', title: '一个很长很长的标题 '.repeat(5) + i });
      const raw = await new Promise<http.IncomingMessage>((ok, no) => {
        http.get({ host: '127.0.0.1', port: h.port, path: '/api/sessions', headers: { cookie: h.cookie, 'accept-encoding': 'gzip' } }, ok).on('error', no);
      });
      assert.equal(raw.headers['content-encoding'], 'gzip');
      raw.resume();
    } finally { await h.close(); }
  });
});

describe('SSE：客户端走了不能让服务崩', () => {
  it('订阅后直接掐连接，再让这个会话出事件：服务还活着，订阅表清掉了', async () => {
    const h = await startServer();
    try {
      const r = await h.send({ cwd: `${HOME}/proj`, text: 'slow 掐连接' });
      const id = String(r.id);
      const s1 = await h.sse(`/api/stream?id=${id}`);
      const s2 = await h.sse('/api/stream');
      await s1.wait((e) => e.k === 'run');
      // 半路掐断（不是正常关闭）
      s1.close(); s2.close();
      await sleep(50);
      h.app.runs.emit(id, { k: 'd', t: 'x'.repeat(1e5) });
      h.app.runs.emitAll({ k: 'l' });
      h.fake.finish(id);
      const s3 = await h.sse(`/api/stream?id=${id}`);
      await s3.wait((e) => e.k === 'idle' || e.k === 'end' || e.k === 'run');
      assert.equal((await h.req('/api/build')).status, 200);
      s3.close();
    } finally { await h.close(); }
  });

  it('已经销毁的 response 上写事件不抛', async () => {
    const h = await startServer();
    try {
      const s = await h.sse('/api/stream');
      s.close();
      await sleep(30);
      for (let i = 0; i < 20; i++) h.app.runs.emitAll({ k: 'l' });
      assert.equal((await h.req('/api/build')).status, 200);
    } finally { await h.close(); }
  });

  it('外部改了会话文件：订阅这个会话的页面收到 reload', async () => {
    const h = await startServer();
    try {
      const id = h.fake.seed({ cwd: `${HOME}/proj` });
      const s = await h.sse(`/api/stream?id=${id}`);
      await s.wait((e) => e.k === 'idle');
      await sleep(200);
      const file = h.fake.sessions.get(id)!.file;
      fs.appendFileSync(file, JSON.stringify({ r: 'a', t: 'from terminal' }) + '\n');
      const now = new Date(Date.now() + 5000);
      fs.utimesSync(file, now, now);
      await s.wait((e) => e.k === 'reload', 6000);
      s.close();
    } finally { await h.close(); }
  });
});

describe('多组 listen', () => {
  it('每组各开主端口 + 文件端口；页面里的 filePort 是自己这一组的；cookie 通用；端口 0 回填真端口', async () => {
    const { createApp } = await import('../../src/main.ts');
    const { createFake } = await import('../fakes/adapter.ts');
    const os = await import('node:os');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-multi-'));
    const pub = fs.mkdtempSync(path.join(os.tmpdir(), 'am-multipub-'));
    fs.writeFileSync(path.join(pub, 'index.html'), '<script nonce="__NONCE__">var b = __BOOT__;</script>');
    const config = {
      dataDir, listen: [{ host: '127.0.0.1', port: 0, filePort: 0 }, { host: '127.0.0.1', port: 0, filePort: 0 }],
      publicUrls: [], allowIPs: [], name: 'multi', cookie: 'am_m', shareDays: 7, backends: null,
    };
    const app = createApp(config, { adapters: [createFake({ dir: path.join(dataDir, 's') })], publicDir: pub });
    const infos = await app.listen();
    try {
      assert.equal(infos.length, 2);
      assert.equal(new Set(infos.flatMap((i) => [i.port, i.filePort])).size, 4, '四个端口互不相同');
      assert.deepEqual(config.listen.map((l) => [l.port, l.filePort]), infos.map((i) => [i.port, i.filePort]));
      const get = (port: number, p: string, cookie = '') => new Promise<{ status: number; body: string; cookie?: string }>((ok, no) => {
        http.get({ host: '127.0.0.1', port, path: p, headers: cookie ? { cookie } : {} }, (res) => {
          let b = ''; res.on('data', (c: Buffer) => { b += c; });
          res.on('end', () => ok({ status: res.statusCode ?? 0, body: b, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }));
        }).on('error', no);
      });
      const login = await get(infos[0]!.port, `/?k=${app.auth.token}`);
      assert.equal(login.status, 303);
      for (const i of infos) {
        const page = await get(i.port, '/', login.cookie);
        assert.equal(page.status, 200);
        assert.equal(JSON.parse(/var b = (.*?);<\/script>/.exec(page.body)![1]!).filePort, i.filePort);
        assert.equal((await get(i.filePort, '/f/x', login.cookie)).status, 404, '文件端口：登录了，只是没有这个文件');
        assert.equal((await get(i.filePort, '/f/x')).status, 401);
      }
    } finally { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(pub, { recursive: true, force: true }); }
  });
});
