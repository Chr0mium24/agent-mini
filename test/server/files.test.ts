import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME, makePng, startServer } from '../fakes/harness.ts';
import type { Harness } from '../fakes/harness.ts';

const url = (p: string) => '/f' + p.split('/').map(encodeURIComponent).join('/');
const write = (rel: string, data: string | Buffer) => {
  const p = path.join(HOME, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
};

describe('文件端口：能给什么', () => {
  let h: Harness;
  let outside: string;
  const video = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  before(async () => {
    h = await startServer();
    // 「home 以外的地方」：不能是 /tmp/claude-<uid> 底下（那是放行的 scratchpad），所以不用 os.tmpdir()
    outside = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync('/var/tmp') ? '/var/tmp' : os.tmpdir(), 'am-outside-')));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
    write('proj/a.txt', 'hello 你好');
    write('proj/pic.png', makePng(4, 4));
    write('proj/clip.mp4', video);
    write('proj/page.html', '<h1>hi</h1><script>1</script>');
    write('proj/note.md', '# 标题\n\n正文');
    write('proj/data.xyz', 'unknown type');
    write('proj/中文 name.txt', 'cn');
    write('site/index.html', '<p>index</p>');
    write('.hidden/secret.txt', 'hidden dir');
    write('proj/.env', 'KEY=1');
    write('proj/.git/config', 'x');
    write('Library/Preferences/x.txt', 'lib');
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(HOME, 'proj/link-out.txt'));
    fs.symlinkSync(outside, path.join(HOME, 'proj/linkdir'));
    fs.symlinkSync(path.join(HOME, '.hidden'), path.join(HOME, 'proj/link-hidden'));
    fs.symlinkSync(path.join(HOME, 'proj/a.txt'), path.join(HOME, 'proj/link-ok.txt'));
  });
  after(async () => { await h.close(); fs.rmSync(outside, { recursive: true, force: true }); });

  it('home 下面的普通文件：类型、Last-Modified、nosniff；~ 写法也行', async () => {
    const r = await h.freq(url(`${HOME}/proj/a.txt`));
    assert.equal(r.status, 200);
    assert.equal(r.text(), 'hello 你好');
    assert.equal(r.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.ok(r.headers['last-modified']);
    assert.equal((await h.freq('/f/~/proj/a.txt')).text(), 'hello 你好');
    assert.equal((await h.freq(url(`${HOME}/proj/中文 name.txt`))).text(), 'cn');
    assert.equal((await h.freq(url(`${HOME}/proj/pic.png`))).headers['content-type'], 'image/png');
    assert.equal((await h.freq(url(`${HOME}/proj/link-ok.txt`))).status, 200, '链接指到 home 里别的普通文件：给');
  });

  it('不认识的类型、隐藏目录、隐藏文件、~/Library：404', async () => {
    const paths = ['proj/data.xyz', '.hidden/secret.txt', 'proj/.env', 'proj/.git/config', 'Library/Preferences/x.txt', 'proj/nope.txt'];
    for (const p of paths.map((x) => `${HOME}/${x}`)) {
      assert.equal((await h.freq(url(p))).status, 404, p);
    }
  });

  it('符号链接逃逸（指到 home 外、指到隐藏目录）：404', async () => {
    for (const p of [`${HOME}/proj/link-out.txt`, `${HOME}/proj/linkdir/secret.txt`, `${HOME}/proj/link-hidden/secret.txt`]) {
      const r = await h.freq(url(p));
      assert.equal(r.status, 404, p);
      assert.ok(!r.text().includes('SECRET') && !r.text().includes('hidden dir'));
    }
    assert.equal((await h.freq(url(path.join(outside, 'secret.txt')))).status, 404, 'home 外面的直接路径也不给');
    assert.equal((await h.freq('/f/etc/hosts')).status, 404);
  });

  it('.. 和各种编码：全部 404，不泄露', async () => {
    const raw = [
      `/f${HOME}/proj/../../../../../../etc/hosts`, `/f${HOME}/proj/%2e%2e/%2e%2e/%2e%2e/etc/hosts`, `/f${HOME}/proj/..%2f..%2f..%2f..%2f..%2fetc/hosts`,
      `/f${HOME}/proj/a.txt%00.png`, `/f${HOME}/proj/%2e%2e%2f.hidden/secret.txt`, `/f${HOME}/.hidden/../proj/../.hidden/secret.txt`, `/f/%`, '/f//etc/hosts',
      `/f/..%5c..%5cetc/hosts`, `/f${HOME}//../.hidden/secret.txt`,
    ];
    for (const p of raw) {
      const r = await h.freq(p);
      assert.ok(r.status === 404 || r.status === 400, `${p} → ${r.status}`);
      assert.ok(!/root:|hidden dir|SECRET/.test(r.text()), p);
    }
  });

  it('Range：区间、后缀、开区间、越界 416、乱写当整个文件', async () => {
    const url_ = url(`${HOME}/proj/clip.mp4`);
    const full = await h.freq(url_);
    assert.equal(full.status, 200);
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers['content-length'], '1000');
    assert.deepEqual(full.body, video);
    const a = await h.freq(url_, { headers: { range: 'bytes=0-99' } });
    assert.equal(a.status, 206);
    assert.equal(a.headers['content-range'], 'bytes 0-99/1000');
    assert.equal(a.headers['content-length'], '100');
    assert.deepEqual(a.body, video.subarray(0, 100));
    const b = await h.freq(url_, { headers: { range: 'bytes=-100' } });
    assert.equal(b.headers['content-range'], 'bytes 900-999/1000');
    assert.deepEqual(b.body, video.subarray(900));
    const c = await h.freq(url_, { headers: { range: 'bytes=990-' } });
    assert.equal(c.status, 206);
    assert.deepEqual(c.body, video.subarray(990));
    const d = await h.freq(url_, { headers: { range: 'bytes=500-5000' } });
    assert.equal(d.headers['content-range'], 'bytes 500-999/1000');
    for (const bad of ['bytes=2000-', 'bytes=5-2', 'bytes=1000-1001']) {
      const e = await h.freq(url_, { headers: { range: bad } });
      assert.equal(e.status, 416, bad);
      assert.equal(e.headers['content-range'], 'bytes */1000');
    }
    assert.equal((await h.freq(url_, { headers: { range: 'bytes=a-b' } })).status, 200);
    assert.equal((await h.freq(url_, { headers: { range: 'lines=1-2' } })).status, 200);
  });

  it('HEAD 不带内容；If-Modified-Since 304；text 类压缩，视频不压；?dl 下载名', async () => {
    const u = url(`${HOME}/proj/a.txt`);
    const head = await h.freq(u, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(head.body.length, 0); assert.equal(head.headers['content-length'], String(Buffer.byteLength('hello 你好')));
    const lm = String(head.headers['last-modified']);
    assert.equal((await h.freq(u, { headers: { 'if-modified-since': lm } })).status, 304);
    assert.equal((await h.freq(url(`${HOME}/proj/page.html`), { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding'], 'gzip');
    assert.equal((await h.freq(url(`${HOME}/proj/clip.mp4`), { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding'], undefined);
    const dl = await h.freq(u + '?dl');
    assert.equal(dl.headers['content-disposition'], "attachment; filename*=UTF-8''a.txt");
    const cn = await h.freq(url(`${HOME}/proj/中文 name.txt`) + '?dl');
    assert.match(String(cn.headers['content-disposition']), /filename\*=UTF-8''%E4%B8%AD%E6%96%87%20name\.txt/);
  });

  it('目录：缺结尾斜杠先 301，再给 index.html；没有 index.html 的目录 404', async () => {
    const r = await h.freq(url(`${HOME}/site`) + '?x=1');
    assert.equal(r.status, 301);
    assert.ok(String(r.headers.location).endsWith('/site/?x=1'));
    assert.equal((await h.freq(url(`${HOME}/site`) + '/')).text(), '<p>index</p>');
    assert.equal((await h.freq(url(`${HOME}/proj`) + '/')).status, 404);
  });

  it('?view：md / txt 排成静态页（不跑脚本）；文件不在了也给一页；别的类型走普通文件', async () => {
    const r = await h.freq(url(`${HOME}/proj/note.md`) + '?view');
    assert.equal(r.status, 200);
    assert.match(String(r.headers['content-type']), /text\/html/);
    assert.match(String(r.headers['content-security-policy']), /default-src 'none'/);
    assert.match(r.text(), /标题/);
    assert.ok(!/<script/i.test(r.text()));
    const x = await h.freq(url(`${HOME}/proj/note.md`) + '?view=codex');
    assert.equal(x.status, 200);
    const gone = await h.freq(url(`${HOME}/proj/gone.md`) + '?view');
    assert.equal(gone.status, 404);
    assert.match(gone.text(), /文件不在了/);
    assert.equal((await h.freq(url(`${HOME}/proj/pic.png`) + '?view')).headers['content-type'], 'image/png');
  });

  it('不是 GET / HEAD 的方法 405；路径不在 /f/ 下 404', async () => {
    assert.equal((await h.freq(url(`${HOME}/proj/a.txt`), { method: 'DELETE' })).status, 405);
    assert.equal((await h.freq(url(`${HOME}/proj/a.txt`), { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } })).status, 405);
    assert.equal((await h.freq('/proj/a.txt')).status, 404);
  });

  it('/api/fimg：只给 home 里的图片，别的类型和范围外 404；带 sandbox CSP', async () => {
    const r = await h.req('/api/fimg?p=' + encodeURIComponent(`${HOME}/proj/pic.png`));
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'image/png');
    assert.equal(r.headers['content-security-policy'], 'sandbox');
    assert.equal((await h.req('/api/fimg?p=' + encodeURIComponent('/~/proj/pic.png'))).status, 200);
    assert.equal((await h.req('/api/fimg?p=' + encodeURIComponent(`${HOME}/proj/a.txt`))).status, 404);
    assert.equal((await h.req('/api/fimg?p=' + encodeURIComponent(`${HOME}/proj/link-out.txt`))).status, 404);
    assert.equal((await h.req('/api/fimg?p=relative.png')).status, 404);
  });
});

describe('文件端口：数据目录一律不给，只给附件目录', () => {
  // 数据目录在 home 里面，两种放法：不带点的（只能靠「数据目录不给」挡住）、带点的 ~/.agent-mini（隐藏目录规则 + 附件要显式放行）
  for (const name of ['mini-data', '.agent-mini']) {
    it(`数据目录是 ~/${name}`, async () => {
      const h = await startServer({ dataDir: path.join(HOME, name) });
      try {
        const up = async (fname: string, body: string) => {
          const headers = { 'content-type': 'application/octet-stream', 'x-name': encodeURIComponent(fname) };
          return (await h.req('/api/file', { body: Buffer.from(body), headers })).json<{ p: string }>();
        };
        const att = await up('doc.txt', 'attached');
        assert.ok(att.p.startsWith(h.app.media.filesDir));
        const got = await h.freq(url(att.p));
        assert.equal(got.status, 200, '附件能取回');
        assert.equal(got.text(), 'attached');
        const html = await up('page.html', '<script>alert(1)</script>');
        assert.equal((await h.freq(url(html.p))).headers['content-security-policy'], 'sandbox', '上传的网页放沙箱里');
        const svg = await up('x.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
        assert.equal((await h.freq(url(svg.p))).headers['content-security-policy'], 'sandbox');
        assert.equal((await h.freq(url(path.join(HOME, 'proj'))  + '/')).status, 404);
        // 数据目录里的一切：口令、状态、配置、图片仓库、分享快照
        const png = (await h.req('/api/upload', { body: makePng(2, 2), headers: { 'content-type': 'image/png' } })).json<{ s: string }>();
        fs.writeFileSync(path.join(h.dataDir, 'config.json'), '{}');
        fs.writeFileSync(path.join(h.dataDir, 'notes.txt'), 'x');
        fs.mkdirSync(path.join(h.dataDir, 'share/abc'), { recursive: true });
        fs.writeFileSync(path.join(h.dataDir, 'share/abc/index.html'), '<p>x</p>');
        for (const f of ['auth.json', 'state.json', 'config.json', 'notes.txt', `img/${png.s}.png`, 'share/abc/index.html']) {
          const r = await h.freq(url(path.join(h.dataDir, f)));
          assert.equal(r.status, 404, f);
          assert.ok(!r.text().includes(h.token));
        }
        assert.equal((await h.freq(url(h.dataDir) + '/')).status, 404);
        assert.equal((await h.freq(url(h.app.media.filesDir) + '/')).status, 404, '附件目录本身不列');
        // 上传到一半的临时文件（点开头）不给
        fs.writeFileSync(path.join(h.app.media.filesDir, '.up-123'), 'partial');
        assert.equal((await h.freq(url(path.join(h.app.media.filesDir, '.up-123')))).status, 404);
        // 附件目录里放符号链接指到数据目录别处：按真实路径判断，挡住
        fs.symlinkSync(path.join(h.dataDir, 'auth.json'), path.join(h.app.media.filesDir, 'sneaky.txt'));
        assert.equal((await h.freq(url(path.join(h.app.media.filesDir, 'sneaky.txt')))).status, 404);
        // 同一台机器的 /api/fimg 也走同一套规则
        assert.equal((await h.req('/api/fimg?p=' + encodeURIComponent(path.join(h.dataDir, `img/${png.s}.png`)))).status, 404);
      } finally { await h.close(); }
    });
  }
});

describe('文件端口：数据目录的大小写和磁盘上的不一样', () => {
  // macOS / Windows 默认大小写不敏感：AGENT_MINI_HOME 写成 ~/mini-case，磁盘上叫 ~/Mini-Case。
  // 请求里的路径经 realpath 会变成磁盘上的大小写，数据目录如果还按写的样子比较，「数据目录一律不给」就失效，auth.json（口令）从文件端口漏出去
  const onDisk = path.join(HOME, 'Mini-Case'), typed = path.join(HOME, 'mini-case');
  fs.mkdirSync(onDisk, { mode: 0o700 });
  const insensitive = fs.existsSync(typed);
  it('口令、状态不给；附件照样放沙箱；分享页照样能开', { skip: insensitive ? false : '这个文件系统区分大小写，不会出现这种情况' }, async () => {
    const h = await startServer({ dataDir: typed });
    try {
      assert.equal(h.dataDir, typed, '数据目录按写的样子给主体（这正是要测的情况）');
      for (const dir of [onDisk, typed]) {
        for (const f of ['auth.json', 'state.json']) {
          const r = await h.freq(url(path.join(dir, f)));
          assert.equal(r.status, 404, `${dir}/${f}`);
          assert.ok(!r.text().includes(h.token));
        }
      }
      const up = (await h.req('/api/file', { body: Buffer.from('<script>1</script>'), headers: { 'content-type': 'application/octet-stream', 'x-name': 'p.html' } })).json<{ p: string }>();
      assert.equal((await h.freq(url(up.p))).headers['content-security-policy'], 'sandbox', '附件目录按磁盘上的大小写认，网页还是放沙箱');
      const id = h.fake.seed({ cwd: `${HOME}/proj`, title: '大小写' });
      const t = (await h.req('/api/share', { body: { id } })).json<{ t: string }>().t;
      assert.equal((await h.req(`/s/${t}/`, { cookie: false })).status, 200);
    } finally { await h.close(); }
  });
});
