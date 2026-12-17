import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INDEX_HTML, sleep, startServer } from '../fakes/harness.ts';
import type { Harness } from '../fakes/harness.ts';

const buildOf = async (h: Harness) => (await h.req('/api/build')).json<{ b: string }>().b;
type Backend = { id: string; name: string; caps: object; models: string[][]; def: object };
type Boot = { build: string; name: string; files: string | null; filePort: number; backends: Backend[] };
const bootOf = (html: string) => JSON.parse(/window\.BOOT = (.*?); window\.BUILD/s.exec(html)![1]!) as Boot;

describe('主页面', () => {
  it('__BOOT__ / __BUILD__ / __NONCE__ 换好；CSP 和别的安全头；nonce 每次不同', async () => {
    const h = await startServer({ adapterName: 'A</script><b>x' });
    try {
      const r = await h.req('/');
      assert.equal(r.status, 200);
      const html = r.text();
      const build = await buildOf(h);
      assert.match(build, /^[0-9a-f]{10}$/);
      assert.ok(html.includes(`window.BUILD = '${build}'`));
      assert.ok(html.includes(`/a/${build}/js/app.js`));
      assert.ok(!/__(BOOT|BUILD|NONCE)__/.test(html));
      const nonce = /<script nonce="([^"]+)">/.exec(html)![1]!;
      const csp = String(r.headers['content-security-policy']);
      assert.equal(csp, [
        "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`, "style-src 'self' 'unsafe-inline'",
        'img-src * data: blob:', 'media-src * data: blob:', 'frame-src *', "connect-src 'self' data: blob:", "worker-src 'self' blob:",
        "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
      ].join('; '));
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['referrer-policy'], 'no-referrer');
      assert.equal(r.headers['cache-control'], 'no-store');
      // BOOT 里的 < 转义了：后端名字里的 </script> 关不掉脚本块
      assert.ok(!html.includes('</script><b>'));
      const boot = bootOf(html);
      assert.equal(boot.build, build);
      assert.equal(boot.name, 'test-mini');
      assert.equal(boot.files, null);
      assert.equal(boot.filePort, h.filePort);
      assert.equal(boot.backends[0]!.name, 'A</script><b>x');
      assert.deepEqual(boot.backends[0]!.models, [['fast', 'Fast'], ['smart', 'Smart']]);
      assert.deepEqual(boot.backends[0]!.def, { model: 'fast', effort: 'high' });
      const r2 = await h.req('/');
      assert.notEqual(/'nonce-([^']+)'/.exec(String(r2.headers['content-security-policy']))![1], nonce);
    } finally { await h.close(); }
  });

  it('没有后端时 backends 是空数组；publicUrls 里的 files 按请求的 Host 对应', async () => {
    const publicUrls = [{ url: 'https://mini.example.com', files: 'https://mini-files.example.com' }, { url: 'https://other.example.com', files: null }];
    const h = await startServer({ adapters: [], config: { publicUrls } });
    try {
      const boot = async (host?: string) => bootOf((await h.req('/', { headers: host ? { host } : {} })).text());
      assert.deepEqual((await boot()).backends, []);
      assert.equal((await boot()).files, null);
      assert.equal((await boot('mini.example.com')).files, 'https://mini-files.example.com');
      assert.equal((await boot('other.example.com')).files, null);
    } finally { await h.close(); }
  });

  it('HEAD 只回头；index.html 不在 /a/ 下面给（它是模板）；没有 index.html 报一句人话', async () => {
    const h = await startServer();
    try {
      const r = await h.req('/', { method: 'HEAD' });
      assert.equal(r.status, 200); assert.equal(r.body.length, 0);
      assert.equal((await h.req(`/a/${await buildOf(h)}/index.html`)).status, 404);
      fs.rmSync(path.join(h.publicDir, 'index.html'));
      const miss = await h.req('/');
      assert.equal(miss.status, 500);
      assert.match(miss.json<{ error: string }>().error, /index\.html/);
    } finally { await h.close(); }
  });

  it('manifest：name 用 config.name；图标不用登录', async () => {
    const h = await startServer();
    try {
      const m = (await h.req('/manifest.json', { cookie: false })).json<{ name: string; short_name: string; icons: unknown[] }>();
      assert.equal(m.name, 'test-mini'); assert.equal(m.short_name, 'test-mini'); assert.equal(m.icons.length, 1);
      const ic = await h.req('/icon-192.png', { cookie: false });
      assert.equal(ic.status, 200); assert.equal(ic.headers['content-type'], 'image/png');
    } finally { await h.close(); }
  });
});

describe('/a/<版本号>/ 静态文件', () => {
  it('版本号对：长期缓存；错的也给当前文件但不缓存；gzip 只给能压的；压过的结果缓存', async () => {
    const h = await startServer();
    try {
      const build = await buildOf(h);
      const gz = { 'accept-encoding': 'gzip' };
      const ok = await h.req(`/a/${build}/js/app.js`, { headers: gz });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers['content-type'], 'text/javascript; charset=utf-8');
      assert.equal(ok.headers['cache-control'], 'private, max-age=31536000, immutable');
      assert.equal(ok.headers['content-encoding'], 'gzip');
      assert.equal(ok.headers['x-content-type-options'], 'nosniff');
      assert.ok(ok.text().startsWith('export const x = 1;'));
      const stale = await h.req('/a/0000000000/js/app.js');
      assert.equal(stale.status, 200);
      assert.equal(stale.headers['cache-control'], 'no-cache');
      assert.equal(stale.text(), ok.text());
      const etag = String(stale.headers.etag);
      assert.equal((await h.req('/a/0000000000/js/app.js', { headers: { 'if-none-match': etag } })).status, 304);
      // wasm 能压、png 不压
      assert.equal((await h.req(`/a/${build}/heif.wasm`, { headers: gz })).headers['content-encoding'], 'gzip');
      assert.equal((await h.req(`/a/${build}/icon-192.png`, { headers: gz })).headers['content-encoding'], undefined);
      assert.equal((await h.req(`/a/${build}/heif.wasm`, { headers: gz })).headers['content-type'], 'application/wasm');
      // 同一个版本压一次：拿到的是同一块内存
      const a = await h.app.http.static.lookup('js/app.js');
      assert.ok(a);
      assert.equal(await h.app.http.static.gz(a), await h.app.http.static.gz(a));
      assert.equal((await h.req(`/a/${build}/js/app.js`)).headers['content-encoding'], undefined, '不要 gzip 就不给');
      assert.equal((await h.req(`/a/${build}/nope.js`)).status, 404);
    } finally { await h.close(); }
  });

  it('版本号 = 所有文件内容的哈希：内容不变不变，改一个字、加一个文件、删一个文件都变；改了刷新就生效', async () => {
    const h = await startServer();
    try {
      const b0 = await buildOf(h);
      assert.equal(await buildOf(h), b0);
      assert.equal((await h.req('/')).text().includes(`window.BUILD = '${b0}'`), true);
      fs.writeFileSync(path.join(h.publicDir, 'js/app.js'), 'export const x = 2;\n'.repeat(200));
      // 不用等：刚改完马上刷新就是新的（开发时靠这个）
      const r = await h.req(`/a/${b0}/js/app.js`);
      assert.ok(r.text().startsWith('export const x = 2;'));
      assert.equal(r.headers['cache-control'], 'no-cache', '旧版本号 + 新内容：不能长期缓存');
      const b1 = await buildOf(h);
      assert.notEqual(b1, b0);
      assert.equal((await h.req('/')).text().includes(`window.BUILD = '${b1}'`), true);
      assert.equal((await h.req(`/a/${b1}/js/app.js`)).headers['cache-control'], 'private, max-age=31536000, immutable');
      fs.writeFileSync(path.join(h.publicDir, 'js/new.js'), 'x');
      await sleep(350);
      assert.equal((await h.req(`/a/${b1}/js/new.js`)).status, 200, '新加的文件马上能取');
      const b2 = await buildOf(h);
      assert.notEqual(b2, b1);
      fs.rmSync(path.join(h.publicDir, 'js/new.js'));
      assert.equal(await buildOf(h), b1, '删回去就回到原来的版本号');
    } finally { await h.close(); }
  });

  it('相同内容的两个目录版本号一样（和路径、时间无关）', async () => {
    const a = await startServer(), b = await startServer();
    try { assert.equal(await buildOf(a), await buildOf(b)); } finally { await a.close(); await b.close(); }
  });

  it('目录穿越、隐藏文件、符号链接、奇怪的路径：全部 404', async () => {
    const h = await startServer({ publicFiles: { '.secret': 'x', 'js/.hidden.js': 'x' } });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'am-out-'));
    fs.writeFileSync(path.join(outside, 'x.txt'), 'outside');
    fs.symlinkSync(path.join(outside, 'x.txt'), path.join(h.publicDir, 'link.txt'));
    fs.symlinkSync(outside, path.join(h.publicDir, 'linkdir'));
    try {
      const b = await buildOf(h);
      const paths = [
        `/a/${b}/../../auth.json`, `/a/${b}/%2e%2e/%2e%2e/auth.json`, `/a/${b}/..%2f..%2fauth.json`, `/a/${b}/js/../../../etc/hosts`,
        `/a/${b}//etc/hosts`, `/a/${b}/%00`, `/a/${b}/js%2f..%2f..%2fauth.json`, `/a/${b}/\\..\\auth.json`, `/a/${b}/.secret`, `/a/${b}/js/.hidden.js`,
        `/a/${b}/link.txt`, `/a/${b}/linkdir/x.txt`, `/a/${b}/js`, `/a/${b}/js/`, `/a/${b}/`, `/a//js/app.js`, `/a/${b}/%`,
      ];
      for (const p of paths) {
        const r = await h.req(p);
        assert.ok(r.status === 404 || r.status === 400, `${p} → ${r.status}`);
        assert.ok(!/outside|root:|"token"/.test(r.text()), p);
      }
      // 隐藏文件和符号链接不参与版本号
      const b2 = await buildOf(h);
      fs.writeFileSync(path.join(h.publicDir, '.another'), 'y');
      assert.equal(await buildOf(h), b2);
    } finally { await h.close(); fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it('没登录取静态文件 401（图标除外）', async () => {
    const h = await startServer();
    try {
      const b = await buildOf(h);
      assert.equal((await h.req(`/a/${b}/js/app.js`, { cookie: false })).status, 401);
      assert.equal((await h.req(`/a/${b}/icon-192.png`, { cookie: false })).status, 200);
    } finally { await h.close(); }
  });
});

describe('路由', () => {
  it('未知路径 404；不对的方法 404；HEAD 当 GET 路由', async () => {
    const h = await startServer();
    try {
      assert.equal((await h.req('/nope')).status, 404);
      assert.equal((await h.req('/api/send', { method: 'GET' })).status, 404);
      assert.equal((await h.req('/api/build', { method: 'HEAD' })).status, 200);
      assert.equal((await h.req('//evil.example.org/api/build')).status, 404, '以 // 开头的不会被当成别的主机');
      assert.ok(INDEX_HTML.includes('__BOOT__'));
    } finally { await h.close(); }
  });
});
