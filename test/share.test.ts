import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import type { Item, ImageFile } from '../src/adapters/types.ts';
import type { SessionView, ShareDeps, Shares, StateData } from '../src/contracts.ts';
import { createShares } from '../src/share.ts';

// ---- 自编的假环境：数据目录、「home」、假会话，全放在一个临时目录里 ----
const base = process.env.AGENT_MINI_HOME ?? os.tmpdir();
const root = fs.realpathSync(fs.mkdtempSync(path.join(base, 'share-test-')));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const HOME = path.join(root, 'home');   // resolveFile 只放这里面的文件
const OUTSIDE = path.join(root, 'outside');
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(OUTSIDE, { recursive: true });
let nDir = 0;

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('not really a png, only the signature matters')]);
const JPG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.from('fake jpeg')]);
const put = (dir: string, name: string, data: string | Buffer) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
const sha = (b: Buffer) => crypto.createHash('sha1').update(b).digest('hex');

interface Env {
  dir: string; shares: Shares; data: StateData; sessions: Map<string, SessionView>; saves: number[];
  imgs: Map<string, { path: string; thumb?: string; boom?: boolean }>; server: http.Server; port: number; reads: number[];
}
const PORTS = Array.from({ length: 40 }, (_, i) => 4660 + i);
async function listen(server: http.Server): Promise<number> {
  for (const p of PORTS) {
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      server.listen(p, '127.0.0.1', () => resolve(true));
    });
    if (ok) return p;
  }
  throw new Error('46xx 端口都被占了');
}
const view = (b: string, items: Item[], extra: Partial<SessionView> = {}): SessionView => ({
  id: '11111111-1111-4111-8111-111111111111', b, items, start: 0, title: '测试会话',
  cwd: null, model: null, effort: null, ctx: null, wrap: null, mtimeMs: 0, ...extra,
});

async function setup(opts: { shareDays?: number; pageSize?: number } = {}): Promise<Env> {
  const dir = path.join(root, 'data' + nDir++);
  fs.mkdirSync(dir, { recursive: true });
  const data: StateData = { mine: {}, quota: {}, memo: {}, shares: {} };
  const sessions = new Map<string, SessionView>(), imgs = new Map<string, { path: string; thumb?: string; boom?: boolean }>();
  const saves: number[] = [], reads: number[] = [];
  const pageSize = opts.pageSize ?? 1000;
  const deps: ShareDeps = {
    config: { dataDir: dir, shareDays: opts.shareDays ?? 7 },
    state: { data, save: () => { saves.push(Date.now()); }, flush: async () => {} },
    // 假的分页：start 是「第几条」×100，和真实的字节偏移一样只要求「越来越小、0 = 到头」
    async read(id, end) {
      const s = sessions.get(id);
      if (!s) throw new Error('no such session');
      reads.push(end ?? -1);
      const to = end === undefined ? s.items.length : end / 100, from = Math.max(0, to - pageSize);
      return { ...s, items: s.items.slice(from, to), start: from * 100 };
    },
    async resolveFile(p) {
      const rp = await fs.promises.realpath(p).catch(() => null);
      if (!rp || !(rp === HOME || rp.startsWith(HOME + '/'))) return null;
      return rp.slice(HOME.length).split('/').some((s) => s.startsWith('.')) ? null : rp;
    },
    media: {
      async imageFile(s): Promise<ImageFile | null> {
        const m = imgs.get(s);
        if (m?.boom) throw new Error('image store down');
        return m ? { path: m.path, mime: 'image/png' } : null;
      },
      async thumbFile(s): Promise<ImageFile | null> { const m = imgs.get(s); return m ? { path: m.thumb ?? m.path, mime: 'image/jpeg' } : null; },
    },
    hostOk: (h) => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(h),
  };
  const shares = createShares(deps);
  const server = http.createServer((req, res) => {
    if (shares.owns((req.url ?? '').split('?')[0])) return void shares.handle(req, res);
    res.writeHead(200); res.end('main');
  });
  const port = await listen(server);
  return { dir, shares, data, sessions, saves, imgs, server, port, reads };
}
const close = (e: Env) => new Promise<void>((r) => { e.server.close(() => r()); e.server.closeAllConnections(); });

interface Resp { status: number; headers: http.IncomingHttpHeaders; body: Buffer; text: string }
function req(e: Env, rawPath: string, o: { method?: string; headers?: Record<string, string>; host?: string } = {}): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const headers = { ...o.headers, ...(o.host ? { Host: o.host } : {}) };
    const r = http.request({ host: '127.0.0.1', port: e.port, path: rawPath, method: o.method ?? 'GET', headers }, (res) => {
      const bufs: Buffer[] = [];
      res.on('data', (c: Buffer) => bufs.push(c));
      res.on('end', () => {
        const body = Buffer.concat(bufs);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString('utf8') });
      });
    });
    r.on('error', reject);
    r.end();
  });
}
const ID = '11111111-1111-4111-8111-111111111111';
const userA = (t: string, ts?: number): Item => ({ r: 'u', t, ...(ts ? { ts } : {}) });
const asst = (t: string): Item => ({ r: 'a', t });
const tokDir = (e: Env, t: string) => path.join(e.dir, 'share', t);
const pageOf = (e: Env, t: string) => fs.readFileSync(path.join(tokDir(e, t), 'index.html'), 'utf8');
const without = (h: http.IncomingHttpHeaders) => { const { date, ...rest } = h; void date; return rest; };

test('生成：目录里只有 index.html，页面是没有脚本的静态页，登记和列表对得上', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('codex', [userA('你好 <b>世界</b>', Date.UTC(2026, 0, 2, 3, 4)), asst('# 标题\n\n回复 **粗** `code`\n\n- 甲\n- 乙')]));
    const t = await e.shares.make(ID, 'Asia/Shanghai');
    assert.match(t, /^[A-Za-z0-9_-]{22}$/, '16 字节随机 = 22 个 base64url 字符');
    assert.deepEqual(fs.readdirSync(tokDir(e, t)), ['index.html']);
    const page = pageOf(e, t);
    assert.match(page, /^<!DOCTYPE html>\n<html lang="zh" data-bk="codex">/);
    assert.ok(!/<script|javascript:|onerror=|<iframe|<form/i.test(page), '页面里没有脚本');
    assert.ok(page.includes('<title>测试会话</title>') && page.includes('<h1 class="ttl">测试会话</h1>'));
    assert.ok(page.includes('你好 &lt;b&gt;世界&lt;/b&gt;'), '用户消息转义');
    assert.ok(page.includes('<h4>标题</h4>') && page.includes('<b>粗</b>') && page.includes('<code>code</code>'));
    assert.ok(page.includes('<meta name="robots" content="noindex,nofollow,noarchive">'));
    assert.ok(page.includes('<meta name="theme-color" content="#f7f8fa" media="(prefers-color-scheme: light)">'), '配色按后端：codex');
    // 登记
    assert.equal(e.data.shares[t].id, ID);
    assert.equal(e.data.shares[t].n, 2);
    assert.ok(e.saves.length > 0, '登记后存盘');
    const l = e.shares.list(ID);
    assert.equal(l.length, 1);
    assert.deepEqual(Object.keys(l[0]).sort(), ['at', 'exp', 'n', 't']);
    assert.equal(l[0].exp - l[0].at, 7 * 864e5);
    assert.deepEqual(e.shares.get(t), { at: l[0].at, exp: l[0].exp });
    assert.equal(e.shares.get('x'.repeat(22)), null);
    assert.deepEqual(e.shares.list('22222222-2222-4222-8222-222222222222'), []);
  } finally { await close(e); }
});

test('页面：标题和配色按后端 id，不认识的后端用默认，没有写死 Claude', async () => {
  const e = await setup();
  try {
    const cases = [['claude', '#faf9f5', ' data-bk="claude"'], ['pi', '#f8f8f7', ' data-bk="pi"'], ['mybackend', '#faf9f5', ' data-bk="mybackend"']];
    for (const [b, color, attr] of cases) {
      e.sessions.set(ID, view(b, [userA('x')], { title: '' }));
      const page = pageOf(e, await e.shares.make(ID));
      assert.ok(page.includes(`<html lang="zh"${attr}>`), b);
      assert.ok(page.includes(`content="${color}" media="(prefers-color-scheme: light)"`), b);
      assert.ok(page.includes('<title>会话</title>') && !/claude/i.test(page.replace(/data-bk="claude"/, '')), '没有标题时用中性的默认，不写死某个后端的名字');
      // 配色表在 CSS 里：默认 + codex + pi 三段
      assert.ok(page.includes('html[data-bk="codex"]') && page.includes('html[data-bk="pi"]'));
      fs.rmSync(path.join(e.dir, 'share'), { recursive: true, force: true }); fs.mkdirSync(path.join(e.dir, 'share')); e.data.shares = {};
    }
    // 奇怪的后端 id 不进属性
    e.sessions.set(ID, view('x"><script>', [userA('x')]));
    const page = pageOf(e, await e.shares.make(ID));
    assert.ok(!page.includes('<script>') && /^<html lang="zh">$/m.test(page));
  } finally { await close(e); }
});

test('页面：转义（标题、用户、报错、回复里的标签和 javascript: 链接）', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('claude', [
      userA('> 引用 <u>\n\n<img src=x onerror=alert(1)>正文'),
      asst('<script>alert(1)</script> [点](javascript:alert(1)) [ok](https://example.com/a"onmouseover="x) ![](javascript:alert(2))'),
      { r: 'e', t: '出错了 <b>' },
    ], { title: '<script>alert("t")</script>' }));
    const t = await e.shares.make(ID);
    const page = pageOf(e, t);
    assert.ok(!/<script>|<img src=x|<u>|<b>出错/.test(page), page);
    assert.ok(!/href="javascript:/i.test(page));
    assert.ok(!page.includes('"onmouseover="'));
    assert.ok(page.includes('<title>&lt;script&gt;alert(&quot;t&quot;)&lt;/script&gt;</title>'));
    assert.ok(page.includes('<div class="e">出错了 &lt;b&gt;</div>'));
    assert.ok(page.includes('<div class="uq">引用 &lt;u&gt;</div>'), '开头的 > 行是引用');
  } finally { await close(e); }
});

test('页面：时间按分享人的时区写，来路不明的时区退回服务器时区而不是报错', async () => {
  const e = await setup();
  try {
    const ts = Date.UTC(2026, 5, 15, 23, 30);   // UTC 23:30
    e.sessions.set(ID, view('claude', [userA('甲', ts), asst('乙')]));
    const hm = async (tz: unknown) => {
      const page = pageOf(e, await e.shares.make(ID, tz));
      return /<span class="ut">(\d\d:\d\d)<\/span>/.exec(page)![1] + ' ' + /<div class="tm">([^<]+)<\/div>/.exec(page)![1];
    };
    assert.equal(await hm('Asia/Shanghai'), '07:30 06-16');
    assert.equal(await hm('America/New_York'), '19:30 06-15');
    assert.equal(await hm('Pacific/Kiritimati'), '13:30 06-16');
    const server = await hm(undefined);
    for (const bad of ['Not/AZone', '../../etc/passwd', 'x'.repeat(100), '<script>', 42, {}, null, '']) assert.equal(await hm(bad), server, String(bad));
    // 跨年的日期带年份
    e.sessions.set(ID, view('claude', [userA('旧', Date.UTC(2019, 0, 5, 12)), asst('a'), userA('新', Date.now()), asst('b')]));
    const page = pageOf(e, await e.shares.make(ID, 'UTC'));
    assert.ok(page.includes('<div class="tm">2019-01-05</div>'));
  } finally { await close(e); }
});

test('带上的东西：回复里的图和 md 拷进快照，自己发的图原图 + 缩略图', async () => {
  const e = await setup();
  try {
    const pic = put(HOME, 'pic.png', PNG), photo = put(HOME, 'photo.jpg', JPG);
    const notes = put(HOME, 'notes.md', '# 笔记\n\n正文 **粗** [外链](https://example.com) [本机](/etc/passwd) ![x](/etc/passwd.png)\n');
    const data = put(HOME, 'data.csv', 'a,b\n1,2\n');
    const mine = put(OUTSIDE, 'mine.png', PNG), thumb = put(OUTSIDE, 'mine.t.jpg', JPG), small = put(OUTSIDE, 'small.png', PNG);
    const s1 = 'a'.repeat(40), s2 = 'b'.repeat(40), s3 = 'c'.repeat(40);
    e.imgs.set(s1, { path: mine, thumb }); e.imgs.set(s2, { path: small }); e.imgs.set(s3, { path: path.join(root, 'gone.png') });
    e.sessions.set(ID, view('claude', [
      { r: 'u', t: '看图', ts: Date.now(), im: [{ s: s1, w: 440, h: 480 }] },
      { r: 'u', t: '', im: [{ s: s1, w: 1, h: 1 }, { s: s2, w: 1, h: 1 }, { s: s3, w: 1, h: 1 }, { s: 'zz', w: 1, h: 1 }] },
      { r: 'u', t: `请看\n📎 ${path.join(HOME, 'x', 'upload one.pdf')}\n📎 /home/me/b.txt` },
      asst(`图：\n![风景](${pic})\n\n文档：\n[笔记](${notes})\n\n句子里的 [数据](${data}) 和 ![行内](${photo}) 在这里。`),
    ]));
    const t = await e.shares.make(ID);
    const d = tokDir(e, t), files = fs.readdirSync(d).sort();
    const nPic = sha(PNG) + '.png', nPhoto = sha(JPG) + '.jpg', nNotes = sha(fs.readFileSync(notes)) + '.md', nData = sha(fs.readFileSync(data)) + '.csv';
    assert.deepEqual(files, [nPhoto, nPic, nNotes, nData, s1 + '.png', s1 + '.t.jpg', s2 + '.png', 'index.html', 'names.json'].sort());
    const page = pageOf(e, t);
    // 自己发的图：缩略图显示，点开是原图；小图没有缩略图就用原图；单张按比例缩小；缺文件的不出现
    assert.ok(page.includes(`<a href="${s1}.png"><img src="${s1}.t.jpg" style="width:220px;height:240px" alt=""`));
    assert.ok(page.includes(`<a href="${s2}.png"><img src="${s2}.png" alt=""`));
    assert.ok(!page.includes(s3) && !page.includes('zz'));
    assert.ok(page.includes('<div class="bim multi solo">'));
    // 附件只留文件名
    assert.ok(page.includes('<span class="fl"><svg width="14" height="14"><use href="#i-clip"/></svg><span>upload one.pdf</span></span>'));
    assert.ok(page.includes('<span>b.txt</span>') && !page.includes(path.join(HOME, 'x')));
    // 回复里嵌的图
    assert.ok(page.includes(`<a class="mi" href="${nPic}"><img class="mimg" src="${nPic}" alt="风景"`));
    // 文件卡片 + 覆盖层
    assert.ok(page.includes(`<a class="dc" href="#f-${nNotes.slice(0, 40)}"><span class="dh">notes.md</span>`));
    assert.ok(page.includes(`<section class="fv" id="f-${nNotes.slice(0, 40)}">`) && page.includes(`href="${nNotes}?dl"`));
    // 句子里的链接：md / csv / 图点开覆盖层，![](…) 写法在句子里只是链接
    assert.ok(page.includes(`<a href="#f-${nData.slice(0, 40)}">数据</a>`));
    assert.ok(page.includes(`<a href="#f-${nPhoto.slice(0, 40)}">行内</a>`), '链接的图也是点开覆盖层看');
    assert.ok(page.includes(`<div class="fc a"><img src="${nPhoto}" alt="" loading="lazy" decoding="async"></div>`));
    // 覆盖层里：网上的链接保留，本机的链接和图只留文字 / 名字，没有指向本机路径的东西
    const sec = page.slice(page.indexOf(`<section class="fv" id="f-${nNotes.slice(0, 40)}">`));
    assert.ok(sec.includes('<a href="https://example.com" rel="noopener noreferrer nofollow">外链</a>'));
    assert.ok(sec.includes('本机') && !sec.includes('href="/etc/passwd"'));
    assert.ok(sec.includes('<div class="mph">passwd.png</div>') || sec.includes('<div class="mph">x</div>') || !sec.includes('<img src="/'));
    assert.ok(!page.includes(HOME) && !page.includes(OUTSIDE), '页面里不出现本机路径');
    // 原文件名只记在 names.json（外面取不到）
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'names.json'), 'utf8')), { [nNotes]: 'notes.md', [nData]: 'data.csv', [nPhoto]: 'photo.jpg' });
    assert.equal((await req(e, `/s/${t}/names.json`)).status, 404);
    assert.equal(e.data.shares[t].n, 4);
    assert.ok((e.data.shares[t] as { r?: number }).r! > 0);
  } finally { await close(e); }
});

test('不带的东西：不认的类型、范围外、假图片、符号链接、超大文件只留名字（音视频链接带，嵌入只留名字）', async () => {
  const e = await setup();
  try {
    const cfg = put(HOME, 'settings.json', '{"token":"s3cr3t"}'), code = put(HOME, 'run.sh', 'echo hi');
    const mp3 = put(HOME, 'song.mp3', 'ID3'), mp4 = put(HOME, 'clip.mp4', 'x'), page1 = put(HOME, 'index.html', '<b>x</b>');
    const secret = put(OUTSIDE, 'secret.md', 's3cr3t md'), secretPng = put(OUTSIDE, 'secret.png', PNG);
    fs.symlinkSync(secret, path.join(HOME, 'link.md')); fs.symlinkSync(secretPng, path.join(HOME, 'link.png'));
    fs.mkdirSync(path.join(HOME, '.hidden')); const hid = put(path.join(HOME, '.hidden'), 'h.md', 'HIDDEN-CONTENT');
    const fake = put(HOME, 'fake.png', 'SECRET NOTES, not an image'), fakeSvg = put(HOME, 'fake.svg', 'SECRET <b>not svg</b>');
    const bomb = put(HOME, 'bomb.svg', '<!-- x -->'.repeat(600) + 'not svg');   // 原来的正则会在这种文件上指数级回溯
    const bigPng = put(HOME, 'big.png', PNG); fs.truncateSync(bigPng, 25e6 + 1);
    const bigPdf = put(HOME, 'big.pdf', '%PDF'); fs.truncateSync(bigPdf, 50e6 + 1);
    const okPdf = put(HOME, 'ok.pdf', '%PDF-1.4 small');
    const okSvg = put(HOME, 'ok.svg', '<?xml version="1.0"?>\n<!-- c -->\n<!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg"/>');
    const links = [cfg, code, mp3, mp4, page1, secret, hid, fake, fakeSvg, bomb, bigPng, bigPdf, okPdf, okSvg,
      path.join(HOME, 'nonexistent.md'), '/etc/hosts', '/etc/passwd.md'];
    const lines = links.map((p) => `[${path.basename(p)}](${p})`);
    const embeds = [path.join(HOME, 'link.png'), fake, mp3, mp4, page1].map((p) => `![](${p})`);
    const all = [...lines, ...embeds, `[l](${path.join(HOME, 'link.md')})`].join('\n\n');
    e.sessions.set(ID, view('claude', [userA('x'), asst(all)]));
    const t0 = performance.now();
    const t = await e.shares.make(ID);
    assert.ok(performance.now() - t0 < 3000, '假 svg 不会拖住服务');
    const files = fs.readdirSync(tokDir(e, t)).sort();
    const want = [
      sha(Buffer.from('ID3')) + '.mp3', sha(Buffer.from('x')) + '.mp4', sha(Buffer.from('%PDF-1.4 small')) + '.pdf',
      sha(fs.readFileSync(okSvg)) + '.svg', sha(fs.readFileSync(page1)) + '.html', 'index.html', 'names.json',
    ].sort();
    assert.deepEqual(files, want);
    const page = pageOf(e, t);
    for (const bad of ['s3cr3t', 'SECRET', 'echo hi', 'HIDDEN-CONTENT']) assert.ok(!page.includes(bad), bad);
    // 名字还在（页面上能看出这里本来有个文件）
    for (const n of ['settings.json', 'run.sh', 'secret.md', 'fake.png', 'big.pdf']) assert.ok(page.includes(n), n);
    assert.ok(!fs.readdirSync(tokDir(e, t)).some((n) => n.startsWith('.')));
    // 不带的链接只留文字，没有 <a>
    assert.ok(!page.includes('<a href="settings.json"') && !/<a href="[^"#][^"]*\.(json|sh)"/.test(page));
  } finally { await close(e); }
});

test('取页面：响应头、gzip、资源的类型和下载名', async () => {
  const e = await setup();
  try {
    const notes = put(HOME, 'notes.md', '# n\n'), pic = put(HOME, 'pic.png', PNG);
    const page1 = put(HOME, '演示页.html', '<b>x</b>'), pdf = put(HOME, 'a.pdf', '%PDF-1.4');
    e.sessions.set(ID, view('claude', [userA('x'), asst(`![](${pic})\n\n[笔记](${notes}) 与 [网页](${page1}) 与 [pdf](${pdf})\n\n${'填充文字 '.repeat(400)}`)]));
    const t = await e.shares.make(ID);
    const host = `127.0.0.1:${e.port}`;
    const r = await req(e, `/s/${t}/`);
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(r.headers['cache-control'], 'no-store', '页面每次都问服务器：撤销了就立刻看不到');
    const csp = String(r.headers['content-security-policy']);
    assert.ok(csp.startsWith("default-src 'none'; "));
    assert.ok(csp.includes(`img-src http://${host}/s/${t}/ https://${host}/s/${t}/ data:`), 'img-src 只放这个快照自己的目录');
    assert.ok(!/'self'|script-src|connect-src/.test(csp));
    const parts = ["style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", 'sandbox allow-downloads'];
    for (const p of parts) assert.ok(csp.includes(p), p);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow, noarchive');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.ok(r.text.startsWith('<!DOCTYPE html>') && r.headers['content-encoding'] === undefined);
    assert.equal(Number(r.headers['content-length']), r.body.length);
    // gzip
    const gz = await req(e, `/s/${t}/`, { headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gz.headers.vary, 'Accept-Encoding');
    assert.equal(zlib.gunzipSync(gz.body).toString('utf8'), r.text);
    // 资源
    const nPic = sha(PNG) + '.png', nNotes = sha(Buffer.from('# n\n')) + '.md';
    const nHtml = sha(Buffer.from('<b>x</b>')) + '.html', nPdf = sha(Buffer.from('%PDF-1.4')) + '.pdf';
    const img = await req(e, `/s/${t}/${nPic}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers['content-type'], 'image/png');
    assert.equal(img.headers['cache-control'], 'private, no-cache');
    assert.equal(img.headers['content-disposition'], undefined, '图片直接显示');
    assert.deepEqual(img.body, PNG);
    assert.ok(String(img.headers['content-security-policy']).includes("sandbox allow-downloads"));
    // 304
    const lm = String(img.headers['last-modified']);
    assert.equal((await req(e, `/s/${t}/${nPic}`, { headers: { 'If-Modified-Since': lm } })).status, 304);
    // 链接的文件：原名在 Content-Disposition 里；md 直接看，网页 / 视频只能下载
    const md = await req(e, `/s/${t}/${nNotes}`);
    assert.equal(md.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(md.headers['content-disposition'], "inline; filename*=UTF-8''notes.md");
    assert.equal((await req(e, `/s/${t}/${nNotes}?dl`)).headers['content-disposition'], "attachment; filename*=UTF-8''notes.md");
    const html = await req(e, `/s/${t}/${nHtml}`);
    assert.equal(html.headers['content-disposition'], `attachment; filename*=UTF-8''${encodeURIComponent('演示页.html')}`);
    assert.ok(String(html.headers['content-security-policy']).includes('sandbox'), '下载的网页响应头也不给脚本');
    const pd = await req(e, `/s/${t}/${nPdf}`);
    assert.equal(pd.headers['content-type'], 'application/pdf');
    assert.equal(pd.headers['content-security-policy'], "frame-ancestors 'none'");
    // 不带结尾斜杠：301 回带斜杠的地址（页面里的图是相对路径）
    const mv = await req(e, `/s/${t}`);
    assert.equal(mv.status, 301);
    assert.equal(mv.headers.location, `/s/${t}/`);
    // 别的方法
    const post = await req(e, `/s/${t}/`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET, HEAD');
    // Host 不合格：图片来源一个都不放，不会把怪字符拼进 CSP
    const bad = await req(e, `/s/${t}/`, { host: "evil.example;script-src *" });
    assert.ok(String(bad.headers['content-security-policy']).includes('img-src data:') && !String(bad.headers['content-security-policy']).includes('evil'));
  } finally { await close(e); }
});

test('HEAD：头和 GET 一样，没有正文', async () => {
  const e = await setup();
  try {
    put(HOME, 'h.png', PNG);
    e.sessions.set(ID, view('claude', [userA('x'), asst(`![](${path.join(HOME, 'h.png')})`)]));
    const t = await e.shares.make(ID);
    for (const p of [`/s/${t}/`, `/s/${t}/${sha(PNG)}.png`]) {
      const g = await req(e, p), h = await req(e, p, { method: 'HEAD' });
      assert.equal(h.status, 200);
      assert.equal(h.body.length, 0);
      assert.equal(h.headers['content-length'], String(g.body.length));
      assert.deepEqual(without(h.headers), without(g.headers));
    }
    assert.equal((await req(e, `/s/${'A'.repeat(22)}/`, { method: 'HEAD' })).status, 404);
  } finally { await close(e); }
});

test('一律同一个 404：路径穿越、没登记的 token、不合规的名字、撤销、过期', async () => {
  const e = await setup();
  try {
    put(HOME, 'x.md', 'x');
    e.sessions.set(ID, view('claude', [userA('x'), asst(`[x](${path.join(HOME, 'x.md')})`)]));
    const t = await e.shares.make(ID), t2 = await e.shares.make(ID);   // 内容里有本机文件：不复用，两个不同的 token
    assert.notEqual(t, t2);
    const nx = sha(Buffer.from('x')) + '.md';
    await e.shares.drop(t2);
    // 过期的：把登记改老，不等 sweep
    const t3 = await (async () => { e.sessions.set(ID, view('claude', [userA('y')])); return e.shares.make(ID); })();
    e.data.shares[t3].at = Date.now() - 8 * 864e5;
    // 没真正走过的路径做对照：都不是「某个存在过的 token」
    const ghost = crypto.randomBytes(16).toString('base64url');
    const paths = [
      `/s/${ghost}/`, `/s/${ghost}/index.html`, `/s/${t2}/`, `/s/${t2}/index.html`, `/s/${t3}/`,
      `/s/${t}/../${t}/index.html`, `/s/${t}/../../etc/passwd`, `/s/${t}/..%2f${t}%2findex.html`, `/s/${t}/%2e%2e/${t}/index.html`, `/s/${t}/names.json`,
      `/s/${t}/${nx}/x`, `/s/${t}/index.html/`, `/s/${t}/INDEX.HTML`, `/s/${t}/${nx.toUpperCase()}`, `/s/${t}/${'0'.repeat(40)}.md`,
      `/s/${t}/.new-${t}`, `/s/${t}//index.html`, `/s/${t}/%00`, '/s/', '/s//', '/s/a', `/s/${t}x/`, `/s/${t.slice(1)}/`,
      `/s/${t}/..`, `/s/${t}/%2e%2e`, `/s/${t}\\index.html`,
      `/s/${t}/${nx}%00.png`, `/s/__proto__/`, `/s/constructor/`,
    ];
    const first = await req(e, paths[0]);
    assert.equal(first.status, 404);
    assert.equal(first.text, 'not found');
    for (const p of paths) {
      const r = await req(e, p);
      // 301 / 200 不应出现；只有 404，且连响应头都一样（探不出哪个 token 存在过）
      assert.equal(r.status, 404, p);
      assert.equal(r.text, first.text, p);
      assert.deepEqual(without(r.headers), without(first.headers), p);
      const h = await req(e, p, { method: 'HEAD' });
      assert.equal(h.status, 404, 'HEAD ' + p);
    }
    // 对照：活的 token 正常
    assert.equal((await req(e, `/s/${t}/`)).status, 200);
    assert.equal((await req(e, `/s/${t}/${nx}`)).status, 200);
    // 404 的头里没有 token（img-src 不放 me）
    assert.ok(!String(first.headers['content-security-policy']).includes('/s/'));
  } finally { await close(e); }
});

test('撤销：登记和目录都没了，链接立刻 404；撤销不存在的返回 false', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('claude', [userA('x')]));
    const t = await e.shares.make(ID);
    assert.equal((await req(e, `/s/${t}/`)).status, 200);
    assert.equal(await e.shares.drop(t), true);
    assert.equal((await req(e, `/s/${t}/`)).status, 404);
    assert.ok(!fs.existsSync(tokDir(e, t)));
    assert.ok(!(t in e.data.shares));
    assert.deepEqual(e.shares.list(ID), []);
    assert.equal(e.shares.get(t), null);
    assert.equal(await e.shares.drop(t), false);
    assert.equal(await e.shares.drop('bad'), false);
    assert.equal(await e.shares.drop('__proto__'), false);
    assert.equal(await e.shares.drop('../' + t), false);
    assert.deepEqual(fs.readdirSync(path.join(e.dir, 'share')), [], '没有 .del- 之类的残留');
  } finally { await close(e); }
});

test('过期：到期的取不到、列表里没有，访问时顺手删；shareDays 可配', async () => {
  const e = await setup({ shareDays: 2 });
  try {
    e.sessions.set(ID, view('claude', [userA('x')]));
    const t = await e.shares.make(ID);
    assert.equal(e.shares.list(ID)[0].exp - e.data.shares[t].at, 2 * 864e5);
    e.data.shares[t].at = Date.now() - 2 * 864e5 - 1000;
    assert.deepEqual(e.shares.list(ID), []);
    assert.equal(e.shares.get(t), null);
    assert.equal((await req(e, `/s/${t}/`)).status, 404);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(!(t in e.data.shares) && !fs.existsSync(tokDir(e, t)), '访问到期链接时顺手删掉');
  } finally { await close(e); }
  // shareDays 写得不对：退回 7 天
  for (const bad of [0, -1, NaN]) {
    const e2 = await setup({ shareDays: bad });
    try {
      e2.sessions.set(ID, view('claude', [userA('x')]));
      const t = await e2.shares.make(ID);
      assert.equal(e2.shares.get(t)!.exp - e2.shares.get(t)!.at, 7 * 864e5, String(bad));
    } finally { await close(e2); }
  }
});

test('符号链接：快照目录里的符号链接一律不跟', async () => {
  const e = await setup();
  try {
    const secret = put(OUTSIDE, 'secret.txt', 'TOP SECRET');
    put(HOME, 'x.png', PNG);
    e.sessions.set(ID, view('claude', [userA('x'), asst(`![](${path.join(HOME, 'x.png')})`)]));
    const t = await e.shares.make(ID), d = tokDir(e, t), nPng = sha(PNG) + '.png';
    assert.equal((await req(e, `/s/${t}/${nPng}`)).status, 200);
    // 图片文件被换成指向外面的符号链接
    fs.rmSync(path.join(d, nPng)); fs.symlinkSync(secret, path.join(d, nPng));
    assert.equal((await req(e, `/s/${t}/${nPng}`)).status, 404);
    // index.html 被换成符号链接
    fs.renameSync(path.join(d, 'index.html'), path.join(d, 'index.bak')); fs.symlinkSync(secret, path.join(d, 'index.html'));
    const r = await req(e, `/s/${t}/`);
    assert.equal(r.status, 404);
    assert.ok(!r.text.includes('TOP SECRET'));
    // 整个快照目录被换成符号链接
    const other = path.join(root, 'otherdir'); fs.mkdirSync(other, { recursive: true }); put(other, 'index.html', 'OTHER');
    fs.rmSync(d, { recursive: true }); fs.symlinkSync(other, d);
    const r2 = await req(e, `/s/${t}/`);
    assert.equal(r2.status, 404);
    assert.ok(!r2.text.includes('OTHER'));
    fs.unlinkSync(d);
  } finally { await close(e); }
});

test('sweep：只删过期的和没登记且放了 10 分钟以上的目录', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('claude', [userA('a')]));
    const live = await e.shares.make(ID);
    e.sessions.set(ID, view('claude', [userA('b')]));
    const expired = await e.shares.make(ID);
    e.data.shares[expired].at = Date.now() - 30 * 864e5;
    const share = path.join(e.dir, 'share');
    const mk = (name: string, ageMin: number) => {
      const d = path.join(share, name); fs.mkdirSync(d); put(d, 'index.html', 'x');
      const t = new Date(Date.now() - ageMin * 60e3); fs.utimesSync(d, t, t); return d;
    };
    const oldOrphan = mk(crypto.randomBytes(16).toString('base64url'), 11), youngOrphan = mk(crypto.randomBytes(16).toString('base64url'), 2);
    const odd = mk('notes', 600), dot = mk('.keep', 600);   // 不是 token 的名字不碰
    fs.writeFileSync(path.join(share, 'stray.txt'), 'x');
    await e.shares.sweep();
    assert.ok(fs.existsSync(tokDir(e, live)) && live in e.data.shares);
    assert.ok(!fs.existsSync(tokDir(e, expired)) && !(expired in e.data.shares));
    assert.ok(!fs.existsSync(oldOrphan) && fs.existsSync(youngOrphan));
    assert.ok(fs.existsSync(odd) && fs.existsSync(dot) && fs.existsSync(path.join(share, 'stray.txt')));
    assert.equal((await req(e, `/s/${live}/`)).status, 200);
    // 启动时清掉上次做到一半的 .new- / .del-
    const left = [mk('.new-abc', 0), mk('.del-abc', 0)];
    createShares({ ...({} as ShareDeps), config: { dataDir: e.dir, shareDays: 7 }, state: { data: e.data, save() {}, async flush() {} }, hostOk: () => true,
      read: async () => view('claude', []), resolveFile: async () => null, media: { imageFile: async () => null, thumbFile: async () => null } });
    assert.ok(left.every((d) => !fs.existsSync(d)));
    assert.ok(fs.existsSync(dot) && fs.existsSync(tokDir(e, live)));
  } finally { await close(e); }
});

test('同一个会话没变就还给上次的链接；变了、快到期、嵌过本机文件的不复用', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('claude', [userA('x'), asst('y')]));
    const t1 = await e.shares.make(ID, 'UTC');
    assert.equal(await e.shares.make(ID, 'UTC'), t1);
    assert.equal(Object.keys(e.data.shares).length, 1);
    assert.notEqual(await e.shares.make(ID, 'Asia/Shanghai'), t1, '时区不同页面里的时间不同');
    e.sessions.set(ID, view('claude', [userA('x'), asst('y2')]));
    const t2 = await e.shares.make(ID, 'UTC');
    assert.notEqual(t2, t1);
    e.sessions.set(ID, view('claude', [userA('x'), asst('y2')], { title: '改名了' }));
    assert.notEqual(await e.shares.make(ID, 'UTC'), t2, '标题变了');
    e.sessions.set(ID, view('codex', [userA('x'), asst('y2')], { title: '改名了' }));
    const t3 = await e.shares.make(ID, 'UTC');
    // 不到一天了：不再复用
    e.data.shares[t3].at = Date.now() - 6.5 * 864e5;
    assert.notEqual(await e.shares.make(ID, 'UTC'), t3);
    // 嵌了本机文件
    put(HOME, 'again.png', PNG);
    e.sessions.set(ID, view('claude', [userA('x'), asst(`![](${path.join(HOME, 'again.png')})`)]));
    const t4 = await e.shares.make(ID, 'UTC');
    assert.notEqual(await e.shares.make(ID, 'UTC'), t4);
    // 别的会话不会拿到这个会话的链接
    const ID2 = '22222222-2222-4222-8222-222222222222';
    e.sessions.set(ID2, view('claude', [userA('x'), asst('y')]));
    e.sessions.set(ID, view('claude', [userA('x'), asst('y')]));
    assert.notEqual(await e.shares.make(ID2, 'UTC'), t1);
  } finally { await close(e); }
});

test('建不出来：空会话报 400，读失败不留半成品', async () => {
  const e = await setup();
  try {
    e.sessions.set(ID, view('claude', []));
    await assert.rejects(e.shares.make(ID), (err: Error & { code?: number }) => err.code === 400 && /还没有内容/.test(err.message));
    await assert.rejects(e.shares.make('33333333-3333-4333-8333-333333333333'), /no such session/);
    assert.deepEqual(fs.readdirSync(path.join(e.dir, 'share')), []);
    assert.deepEqual(e.data.shares, {});
    // 拷文件中途失败（图片库抛错）也要清理临时目录
    const bad = '9'.repeat(40);
    e.sessions.set(ID, view('claude', [{ r: 'u', t: 'x', im: [{ s: bad, w: 1, h: 1 }] }]));
    e.imgs.set(bad, { path: path.join(root, 'missing', 'a.png'), boom: true });
    await assert.rejects(e.shares.make(ID), /image store down/);
    assert.deepEqual(fs.readdirSync(path.join(e.dir, 'share')), []);
  } finally { await close(e); }
});

test('分页读：一段段往前读到头，顺序对；正在写的回复也带上；压缩折痕', async () => {
  const e = await setup({ pageSize: 4 });
  try {
    const items: Item[] = [];
    for (let i = 0; i < 10; i++) items.push(userA('问' + i), asst('答' + i));
    items.splice(10, 0, { r: 'x' });
    e.sessions.set(ID, view('claude', items, { running: true, live: '写到一半' }));
    const t = await e.shares.make(ID, 'UTC');
    const page = pageOf(e, t);
    const order = [...page.matchAll(/问(\d+)|答(\d+)|写到一半/g)].map((m) => m[0]);
    assert.deepEqual(order, [...Array(10).keys()].flatMap((i) => ['问' + i, '答' + i]).flatMap((x, i) => (i === 10 ? [x] : [x])).concat('写到一半'));
    assert.ok(e.reads.length >= 5 && e.reads[0] === -1, '第一次读最新的，之后带着偏移往前');
    // 最后一次压缩之前的收进折痕（隐藏的勾选框 + label，没有脚本）
    assert.ok(page.includes('<input type="checkbox" id="fo" class="fo" hidden><div class="folded">'));
    assert.ok(page.includes('<label for="fo" class="x fold"><span>上下文已压缩</span>'));
    assert.ok(page.indexOf('问0') < page.indexOf('class="folded"') + 2000 && page.indexOf('class="folded"') < page.indexOf('问0'));
    assert.ok(page.indexOf('</label>') < page.indexOf('问5'), '折痕之后的才在外面');
    assert.ok(!page.includes('更早的消息没有放进来'));
  } finally { await close(e); }
});

test('owns：只认 /s/ 开头', async () => {
  const e = await setup();
  try {
    assert.equal(e.shares.owns('/s/abc/'), true);
    assert.equal(e.shares.owns('/s/'), true);
    assert.equal(e.shares.owns('/s'), false);
    assert.equal(e.shares.owns('/api/share'), false);
    assert.equal(e.shares.owns('/share/x'), false);
    assert.equal(e.shares.owns('/'), false);
  } finally { await close(e); }
});
