import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { createAuth } from '../../src/auth.ts';
import { startServer } from '../fakes/harness.ts';

const API_GET = ['/api/build', '/api/sessions', '/api/dirs', '/api/session?id=00000000-0000-4000-8000-000000000000', '/api/stream', '/api/quota',
  '/api/fimg?p=/etc/hosts', '/api/img?s=' + '0'.repeat(40), '/api/shares?id=00000000-0000-4000-8000-000000000000',
  '/api/panel?id=00000000-0000-4000-8000-000000000000', '/api/panel/frame?id=00000000-0000-4000-8000-000000000000&p=x', '/api/panel/file?id=00000000-0000-4000-8000-000000000000&p=x', '/a/abc/js/app.js', '/index.html', '/nope'];
const API_POST = ['/api/send', '/api/stop', '/api/now', '/api/unqueue', '/api/share', '/api/unshare', '/api/upload', '/api/file',
  '/api/panel/state', '/api/panel/submit', '/api/panel/close'];

describe('没登录：什么都不给', () => {
  it('所有接口 401；/ 给登录页；登录页写着怎么拿链接，名字用 config.name', async () => {
    const h = await startServer({ noLogin: true });
    try {
      for (const p of API_GET) assert.equal((await h.req(p, { cookie: false })).status, 401, p);
      for (const p of API_POST) assert.equal((await h.req(p, { cookie: false, body: {} })).status, 401, p);
      const r = await h.req('/', { cookie: false });
      assert.equal(r.status, 401);
      assert.match(String(r.headers['content-type']), /text\/html/);
      assert.match(r.text(), /test-mini/);
      assert.match(r.text(), /npm run url/);
      assert.ok(!r.text().includes(h.token), '登录页里没有口令');
      assert.match(String(r.headers['content-security-policy']), /script-src 'nonce-/);
      assert.equal((await h.req('/login', { cookie: false })).status, 200, 'GET /login 给登录页');
      // PWA 取 manifest 和图标时不带 cookie；分享页也不用登录（没有这个 token：404，不是 401）
      assert.equal((await h.req('/manifest.json', { cookie: false })).status, 200);
      assert.equal((await h.req('/icon-192.png', { cookie: false })).status, 200);
      assert.equal((await h.req('/s/' + 'A'.repeat(22) + '/', { cookie: false })).status, 404);
      // 文件端口同样要登录
      assert.equal((await h.freq('/f/etc/hosts', { cookie: false })).status, 401);
      assert.equal((await h.freq('/', { cookie: false })).status, 401);
    } finally { await h.close(); }
  });

  it('没有 cookie 的 SSE 也 401，不会挂着', async () => {
    const h = await startServer({ noLogin: true });
    try { assert.equal((await h.req('/api/stream', { cookie: false })).status, 401); } finally { await h.close(); }
  });
});

describe('登录', () => {
  it('/?k= 换 cookie：303 回 /，HttpOnly、SameSite=Lax、Path=/；明文 HTTP 不带 Secure；auth.json 只存 sha256，0600；数据目录 0700', async () => {
    const h = await startServer({ noLogin: true });
    try {
      const r = await h.req(`/?k=${h.token}`, { cookie: false });
      assert.equal(r.status, 303);
      assert.equal(r.headers.location, '/');
      const sc = String(r.headers['set-cookie']?.[0]);
      assert.match(sc, /^am_test=[A-Za-z0-9_-]{20,64}; /);
      assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Lax/); assert.match(sc, /Path=\//); assert.match(sc, /Max-Age=34560000/);
      assert.ok(!/Secure/.test(sc));
      assert.equal(r.headers['referrer-policy'], 'no-referrer');
      const cookie = sc.split(';')[0]!;
      assert.equal((await h.req('/api/build', { cookie })).status, 200);
      assert.equal((await h.req('/', { cookie })).status, 200);
      const file = path.join(h.dataDir, 'auth.json');
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!text.includes(cookie.split('=')[1]!), 'cookie 本身不落盘');
      const j = JSON.parse(text) as { token: string; devs: Record<string, { ua: string }> };
      assert.equal(j.token, h.token);
      assert.equal(h.token.length, 24, '18 字节 = 144 位');
      assert.ok(Object.keys(j.devs).every((k) => /^[0-9a-f]{64}$/.test(k)));
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(h.dataDir).mode & 0o777, 0o700);
    } finally { await h.close(); }
  });

  it('POST /login（登录页的表单）：对了给 cookie，错了 403；口令里的空白被忽略', async () => {
    const h = await startServer({ noLogin: true });
    try {
      const bad = await h.req('/login', { cookie: false, body: { k: 'wrong' } });
      assert.equal(bad.status, 403);
      assert.equal(bad.json<{ error: string }>().error, '口令不对');
      const ok = await h.req('/login', { cookie: false, body: { k: ` ${h.token.slice(0, 10)}\n${h.token.slice(10)} ` } });
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.json(), { ok: true });
      assert.ok(ok.headers['set-cookie']?.[0]?.startsWith('am_test='));
      assert.equal((await h.req('/login', { cookie: false, body: 'k=1', headers: { 'content-type': 'text/plain' } })).status, 415);
    } finally { await h.close(); }
  });

  it('错口令限速：10 分钟内 10 次，之后连对的也要等；已经登录的设备不受影响', async () => {
    const h = await startServer();
    try {
      for (let i = 0; i < 10; i++) assert.equal((await h.req('/login', { cookie: false, body: { k: 'x' + i } })).status, 403);
      const r = await h.req('/login', { cookie: false, body: { k: h.token } });
      assert.equal(r.status, 403);
      assert.match(r.json<{ error: string }>().error, /试错太多次/);
      assert.match((await h.req(`/?k=${h.token}`, { cookie: false })).text(), /试错太多次/);
      assert.equal((await h.req('/api/build')).status, 200, '登录过的设备照常用');
      assert.equal((await h.req('/api/sessions')).status, 200);
    } finally { await h.close(); }
  });

  it('错口令限速按来源分：别的来源（反代带 X-Forwarded-For）把自己的次数用完，不影响主人登录；伪造的来源不会让表无限涨', async () => {
    const h = await startServer({ noLogin: true });
    try {
      const evil = { 'x-forwarded-for': '198.51.100.9' }, owner = { 'x-forwarded-for': '203.0.113.7' };
      for (let i = 0; i < 12; i++) await h.req('/login', { cookie: false, body: { k: 'x' + i }, headers: evil });
      const locked = await h.req('/login', { cookie: false, body: { k: h.token }, headers: evil });
      assert.equal(locked.status, 403, '这个来源自己被拦');
      assert.match(locked.json<{ error: string }>().error, /试错太多次/);
      const ok = await h.req(`/?k=${h.token}`, { cookie: false, headers: owner });
      assert.equal(ok.status, 303, '主人从另一个来源登录不受影响');
      assert.ok(ok.headers['set-cookie']?.[0]?.startsWith('am_test='));
      // 没有反代头（直连）的来源是 127.0.0.1，自成一份
      assert.equal((await h.req('/login', { cookie: false, body: { k: 'wrong' } })).status, 403);
      assert.equal((await h.req(`/?k=${h.token}`, { cookie: false })).status, 303);
      // 一千多个不同的假来源各错一次：只是过一遍，不出错、之前被拦的来源也被挤出去（表有上限）
      for (let i = 0; i < 1100; i++) await h.req('/login', { cookie: false, body: { k: 'y' }, headers: { 'x-forwarded-for': `198.51.${i >> 8}.${i & 255}` } });
      assert.equal((await h.req(`/?k=${h.token}`, { cookie: false, headers: owner })).status, 303);
      assert.equal((await h.req(`/?k=${h.token}`, { cookie: false, headers: evil })).status, 303, '最早的来源已被挤出表：不再被拦（表有上限）');
    } finally { await h.close(); }
  });

  it('同名 cookie 有好几个（文件端口上的网页种了假的，排在真的前面）：有一个对就算登录', async () => {
    const h = await startServer();
    try {
      const junk = 'am_test=' + 'x'.repeat(32);
      const get = async (cookie: string) => (await h.req('/api/build', { cookie: false, headers: { cookie } })).status;
      assert.equal(await get(h.cookie), 200);
      assert.equal(await get(`${junk}; ${h.cookie}`), 200, '假的在前');
      assert.equal(await get(`${h.cookie}; ${junk}`), 200, '真的在前');
      assert.equal(await get(`${junk};${h.cookie}`), 200, '分号后没有空格');
      assert.equal(await get(`${junk}; am_test=${'y'.repeat(32)}; other=1; ${h.cookie}; z=2`), 200, '夹在别的 cookie 中间');
      assert.equal(await get(junk), 401, '全是假的还是 401');
      assert.equal(await get(`${junk}; am_test_x=${h.cookie.split('=')[1]}`), 401, '名字只是前缀相同的不算');
      assert.equal((await h.freq('/f/x', { cookie: false, headers: { cookie: `${junk}; ${h.cookie}` } })).status, 404, '文件端口同样（404 = 过了登录）');
    } finally { await h.close(); }
  });

  it('错的 /?k= 给登录页和一句话，不给 cookie', async () => {
    const h = await startServer({ noLogin: true });
    try {
      const r = await h.req('/?k=nope', { cookie: false });
      assert.equal(r.status, 401);
      assert.match(r.text(), /口令不对/);
      assert.equal(r.headers['set-cookie'], undefined);
    } finally { await h.close(); }
  });

  it('改 auth.json 立刻生效：删掉这台设备，下一个请求就 401', async () => {
    const h = await startServer();
    try {
      assert.equal((await h.req('/api/build')).status, 200);
      const file = path.join(h.dataDir, 'auth.json');
      const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { token: string; devs: object };
      fs.writeFileSync(file, JSON.stringify({ token: j.token, devs: {} }));
      assert.equal((await h.req('/api/build')).status, 401);
      // 重新登录：写回的不会带回刚删掉的
      const again = await h.req(`/?k=${h.token}`, { cookie: false });
      assert.equal(again.status, 303);
      assert.equal(Object.keys((JSON.parse(fs.readFileSync(file, 'utf8')) as { devs: object }).devs).length, 1);
      assert.equal((await h.req('/api/build')).status, 401, '旧 cookie 还是不行');
    } finally { await h.close(); }
  });

  it('auth.json 读坏了不放行也不踢人，沿用内存里的', async () => {
    const h = await startServer();
    try {
      fs.writeFileSync(path.join(h.dataDir, 'auth.json'), '{ not json');
      assert.equal((await h.req('/api/build')).status, 200);
    } finally { await h.close(); }
  });

  it('重启后口令不变、设备仍然有效；口令只在第一次生成时标记 created', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-auth-'));
    try {
      const cfg = { dataDir, cookie: 'am_x', publicUrls: [], allowIPs: [], name: 'n' };
      const a1 = createAuth({ config: cfg });
      assert.equal(a1.created, true);
      const a2 = createAuth({ config: cfg });
      assert.equal(a2.created, false);
      assert.equal(a2.token, a1.token);
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
});

describe('Host / Origin / Content-Type / IP', () => {
  it('Host 只认 IP、localhost、单个词、*.ts.net 和 publicUrls 里的域名', async () => {
    const h = await startServer({ config: { publicUrls: [{ url: 'https://mini.example.com', files: 'https://files.example.net' }] } });
    try {
      const get = async (host: string) => (await h.req('/api/build', { headers: { host } })).status;
      assert.equal(await get('evil.example.org'), 403);
      assert.equal(await get('evil.example.org:3020'), 403);
      assert.equal(await get('127.0.0.1:3020'), 200);
      assert.equal(await get('localhost'), 200);
      assert.equal(await get('[::1]:3020'), 200);
      assert.equal(await get('mybox'), 200);
      assert.equal(await get('box.tail1234.ts.net'), 200);
      assert.equal(await get('mini.example.com'), 200);
      assert.equal(await get('MINI.example.com:443'), 200);
      assert.equal(await get('files.example.net'), 200);
      assert.equal(await get('other.example.com'), 403);
    } finally { await h.close(); }
  });

  it('写操作的 Origin 必须是自己；GET 不查；没有 Origin 的（curl）放行', async () => {
    const h = await startServer({ config: { publicUrls: [{ url: 'https://mini.example.com', files: 'https://files.example.net' }] } });
    try {
      const post = async (origin?: string, host?: string) =>
        (await h.req('/api/stop', { body: { id: 'x' }, headers: { ...(origin ? { origin } : {}), ...(host ? { host } : {}) } })).status;
      const self = `http://127.0.0.1:${h.port}`;
      assert.equal(await post(self), 200);
      assert.equal(await post('https://evil.example.org'), 403);
      assert.equal(await post('null'), 403);
      assert.equal(await post(undefined), 200);
      assert.equal(await post('https://mini.example.com', 'mini.example.com'), 200);
      assert.equal(await post('https://mini.example.com'), 200, '反代把 Host 改写成了本机：Origin 是公开地址也认');
      assert.equal(await post('https://files.example.net', 'mini.example.com'), 403, '文件域名那个源里是别人写的网页，不算自己');
      assert.equal((await h.req('/api/build', { headers: { origin: 'https://evil.example.org' } })).status, 200);
    } finally { await h.close(); }
  });

  it('请求体只收 JSON：text/plain 的简单请求（跨站表单能发的）一律 415', async () => {
    const h = await startServer();
    try {
      for (const p of ['/api/send', '/api/stop', '/api/now', '/api/unqueue', '/api/share', '/api/unshare']) {
        const r = await h.req(p, { body: '{"id":"x"}', headers: { 'content-type': 'text/plain' } });
        assert.equal(r.status, 415, p);
      }
      assert.equal((await h.req('/api/file', { body: 'abc', headers: { 'content-type': 'text/plain', 'x-name': 'a.txt' } })).status, 400);
      assert.equal((await h.req('/api/upload', { body: 'abc', headers: { 'content-type': 'text/plain' } })).status, 400);
    } finally { await h.close(); }
  });

  it('allowIPs 是额外的一道：不在名单里 403；本机反代带来的 X-Forwarded-For 才算真来源', async () => {
    const h = await startServer({ config: { allowIPs: ['192.0.2.7'] }, noLogin: true });
    try {
      assert.equal((await h.req(`/?k=${h.token}`, { cookie: false })).status, 403, '不在名单里：连登录都不行');
      const login = await h.req(`/?k=${h.token}`, { cookie: false, headers: { 'x-forwarded-for': '192.0.2.7' } });
      h.cookie = String(login.headers['set-cookie']?.[0]).split(';')[0]!;
      assert.equal((await h.req('/api/build')).status, 403);
      assert.equal((await h.req('/api/build', { headers: { 'x-forwarded-for': '198.51.100.1, 192.0.2.7' } })).status, 200);
      assert.equal((await h.req('/api/build', { headers: { 'x-forwarded-for': '192.0.2.7, 198.51.100.1' } })).status, 403, '取最后一个：最靠近我们的那一跳写的');
      assert.equal((await h.freq('/f/x', { headers: { 'x-forwarded-for': '198.51.100.1' } })).status, 403, '文件端口同样');
      // 名单放行了也还要登录
      assert.equal((await h.req('/api/build', { cookie: false, headers: { 'x-forwarded-for': '192.0.2.7' } })).status, 401);
    } finally { await h.close(); }
  });
});

describe('X-Forwarded-Proto 只信 loopback', () => {
  it('本机反代说 https：登录 cookie 带 Secure；不说就不带', async () => {
    const h = await startServer({ noLogin: true });
    try {
      const a = await h.req(`/?k=${h.token}`, { cookie: false, headers: { 'x-forwarded-proto': 'https' } });
      assert.match(String(a.headers['set-cookie']?.[0]), /; Secure/);
      const b = await h.req(`/?k=${h.token}`, { cookie: false, headers: { 'x-forwarded-proto': 'http' } });
      assert.ok(!/Secure/.test(String(b.headers['set-cookie']?.[0])));
    } finally { await h.close(); }
  });

  it('别的地址连进来带的 X-Forwarded-* 当伪造；TLS 直连算 https', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-auth-'));
    try {
      const auth = createAuth({ config: { dataDir, cookie: 'c', publicUrls: [], allowIPs: [], name: 'n' } });
      const fake = (ip: string, headers: Record<string, string>, encrypted = false) =>
        ({ socket: { remoteAddress: ip, encrypted }, headers }) as unknown as IncomingMessage;
      assert.equal(auth.isSecure(fake('192.0.2.5', { 'x-forwarded-proto': 'https' })), false);
      assert.equal(auth.isSecure(fake('127.0.0.1', { 'x-forwarded-proto': 'https' })), true);
      assert.equal(auth.isSecure(fake('::1', { 'x-forwarded-proto': 'https' })), true);
      assert.equal(auth.isSecure(fake('::ffff:127.0.0.1', { 'x-forwarded-proto': 'https' })), true);
      assert.equal(auth.isSecure(fake('192.0.2.5', {}, true)), true);
      assert.equal(auth.isSecure(fake('127.0.0.1', {})), false);
      assert.equal(auth.clientIP(fake('192.0.2.5', { 'x-forwarded-for': '203.0.113.9' })), '192.0.2.5');
      assert.equal(auth.clientIP(fake('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9');
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });
});
