// 只读分享快照：把一个会话「此刻」的样子冻结成一张静态页：share/<token>/index.html + 用到的图片和文件（只有这一层，没有子目录）。
// 之后接着聊，快照不变；凭链接 /s/<token>/ 谁都能看（不用登录），但页面上没有输入框、没有脚本，看的人只能看、不能接着聊。
// 哪个 token 属于哪个会话记在 state.shares（{token: {id, at, n}}）；删掉 = 链接立刻 404（目录一并删）。
// 分享页和聊天页同源，所以必须完全惰性：服务器预渲染成纯 HTML+CSS（src/share-page.ts）；
// 响应头 CSP 不给脚本 + sandbox（不透明源，碰不到 cookie 和接口）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FileHandle } from 'node:fs/promises';
import { RE } from '../public/js/markdown.js';
import type { Item } from './adapters/types.ts';
import type { ShareDeps, ShareRecord, Shares } from './contracts.ts';
import { fillBody, newCtx, renderBody, renderPage, validTz, viewOf, SHARE_FILE } from './share-page.ts';
import type { Copied, View } from './share-page.ts';

// 16 字节随机（128 位）的 base64url
const SHARE_TOK = /^[A-Za-z0-9_-]{22}$/;
const SHA1 = /^[0-9a-f]{40}$/;
// 快照目录里能被取走的名字：index.html、自己发的图（原图 / 缩略图）、回复里链接的文档图音视频。别的名字（含 names.json）一律 404
const IMG_EXTS = 'png|jpe?g|gif|webp|avif|svg|bmp|ico';
const FILE_EXTS = 'md|txt|csv|pdf|html?|mp3|m4a|aac|wav|ogg|oga|opus|flac|mp4|m4v|mov|webm';
const SHARE_NAME = new RegExp(`^(index\\.html|[0-9a-f]{40}(\\.t)?\\.(${IMG_EXTS})|[0-9a-f]{40}\\.(${FILE_EXTS}))$`);
const USER_IMG_EXT = /^\.(png|jpe?g|gif|webp|avif|bmp)$/;
const SHARE_INLINE = /\.(md|txt|csv|pdf|png|jpe?g|gif|webp|avif|svg|bmp|ico)$/;   // 这些直接打开，其余（网页、音视频）下载
// 快照里只会有上面那些类型，用不着整张 MIME 表
const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', md: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', pdf: 'application/pdf',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const MAX_IMG = 25e6, MAX_FILE = 50e6, MAX_VIEW = 1e6;
const sha1 = (b: crypto.BinaryLike) => crypto.createHash('sha1').update(b).digest('hex');

// 只拷真的图片：后缀是 .png、里面其实是文字（笔记、密钥）的文件，聊天页里只是一张裂图，主人看不出来，拷出去却谁都能下载原文
function isImageBytes(b: Buffer, ext: string): boolean {
  const at = (o: number, s: string) => b.length >= o + s.length && b.toString('latin1', o, o + s.length) === s;
  switch (ext) {
    case '.png': return at(0, '\x89PNG\r\n\x1a\n');
    case '.jpg': case '.jpeg': return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case '.gif': return at(0, 'GIF87a') || at(0, 'GIF89a');
    case '.webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case '.avif': return at(4, 'ftyp') && /^avi[fs]$/.test(b.toString('latin1', 8, 12));
    case '.bmp': return at(0, 'BM');
    case '.ico': return at(0, '\0\0\x01\0');
    case '.svg': return isSvgHead(b.toString('utf8', 0, 4096));
    default: return false;
  }
}
// 跳过 <?xml?>、注释、<!DOCTYPE> 之后是不是 <svg。手写循环：
// 原来那条带嵌套量词的正则，遇到几百段「<!-- -->」又不是 svg 的文件会指数级回溯，整个服务卡死
function isSvgHead(head: string): boolean {
  let i = 0;
  for (;;) {
    while (i < head.length && /\s/.test(head[i])) i++;
    const end = head.startsWith('<?xml', i) ? '?>' : head.startsWith('<!--', i) ? '-->' : head.slice(i, i + 9).toLowerCase() === '<!doctype' ? '>' : null;
    if (!end) break;
    const e = head.indexOf(end, i + 2);
    if (e < 0) return false;
    i = e + end.length;
  }
  return /^<svg[\s>]/i.test(head.slice(i, i + 5));
}

export function createShares(deps: ShareDeps): Shares {
  const dir = path.join(deps.config.dataDir, 'share');
  fs.mkdirSync(dir, { recursive: true });
  const real = fs.realpathSync.native(dir);   // 和下面 fsp.realpath(fp) 比较：大小写要按磁盘上的来，否则数据目录大小写写得不一样时所有分享文件都 404
  // 上次做到一半（进程被杀）留下的临时目录 / 没删完的撤销：名字带点，本来就不会被当成 token，清掉省地方
  for (const n of fs.readdirSync(dir)) if (/^\.(new|del)-/.test(n)) fs.rmSync(path.join(dir, n), { recursive: true, force: true });

  const recs = (): Record<string, ShareRecord> => (deps.state.data.shares ??= {});
  const has = (t: string) => Object.hasOwn(recs(), t);
  // 过期：建好 shareDays 天（config.json，默认 7）后自动作废，和撤销走同一条路（登记 + 目录都删）。
  // 只按 at 算，不管会话还在不在：会话删了、面板里撤不掉的快照，到期也一样清掉
  const ttl = (Number(deps.config.shareDays) > 0 ? Number(deps.config.shareDays) : 7) * 864e5;
  const expOf = (v: ShareRecord | undefined) => (v && Number.isFinite(v.at) ? v.at + ttl : 0);
  const live = (v: ShareRecord | undefined) => Date.now() < expOf(v);

  // 分享页的响应头：不许脚本、不许表单 / 外链资源 / 被嵌，sandbox = 不透明源（就算混进了脚本也碰不到 cookie 和接口）。
  // img-src 只放这一个快照自己的目录 /s/<token>/，不放整个站（不用 'self'）：万一哪天转义漏了，混进 <img src="/api/…"> 或 CSS url(/api/…)，
  // 浏览器也不会替打开页面的人去请求本站接口——看分享页的人可能自己也登录着，别让他的浏览器替快照去请求接口。
  // 写明主机名也顺带避开 Safari 在 sandbox 下不认 'self' 的问题
  function headers(req: IncomingMessage, tok?: string): Record<string, string> {
    const h = String(req.headers.host || '');
    const me = tok && SHARE_TOK.test(tok) && /^[\w.:[\]-]+$/.test(h) && deps.hostOk(h) ? ` http://${h}/s/${tok}/ https://${h}/s/${tok}/` : '';
    const csp = [
      "default-src 'none'", `img-src${me} data:`, "style-src 'unsafe-inline'", "base-uri 'none'", "form-action 'none'",
      "frame-ancestors 'none'", 'sandbox allow-downloads',
    ].join('; ');
    return {
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'X-Frame-Options': 'DENY',
    };
  }

  // ---- 取内容 ----
  // 整个会话：和网页的「更早」一样一段段往前读（最多 48 MB / 3000 条，再早的不要，页面上说一句）
  async function readAll(id: string) {
    const s = await deps.read(id);
    let items: Item[] = s.items ?? [], start = s.start ?? 0, read = 0;
    while (start > 0 && items.length < 3000 && read < 48 * 1024 * 1024) {
      const e = await deps.read(id, start);
      if (!(e.start < start)) break;
      read += start - e.start; items = (e.items ?? []).concat(items); start = e.start;
    }
    if (s.running && s.live) items = items.concat([{ r: 'a', t: s.live }]);   // 正在写的回复：写到哪算哪
    return { s, items, cut: start > 0 };
  }

  // 回复里嵌的本机图片：和文件端口同一个范围（resolveFile），按内容 sha1 存一份
  async function copyImg(to: string, p: string): Promise<string | null> {
    if (!RE.img.test(p)) return null;
    const rp = await deps.resolveFile(p);
    if (!rp || !RE.img.test(rp)) return null;
    const fh = await fsp.open(rp, 'r');
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > MAX_IMG) return null;
      const buf = await fh.readFile(), ext = path.extname(rp).toLowerCase();
      if (!isImageBytes(buf, ext)) return null;
      const name = sha1(buf) + ext;
      await fsp.writeFile(path.join(to, name), buf);
      return name;
    } finally { await fh.close().catch(() => {}); }
  }
  // 回复里链接的本机文件：范围和图片一样（resolveFile），单个最多 50 MB
  async function copyFile(to: string, p: string): Promise<string | null> {
    if (RE.img.test(p)) return copyImg(to, p);
    const rp = await deps.resolveFile(p);
    if (!rp || !SHARE_FILE.test(rp) || RE.img.test(rp)) return null;
    const fh = await fsp.open(rp, 'r');
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > MAX_FILE) return null;
      const buf = await fh.readFile(), name = sha1(buf) + path.extname(rp).toLowerCase();
      await fsp.writeFile(path.join(to, name), buf);
      return name;
    } finally { await fh.close().catch(() => {}); }
  }
  async function viewFor(to: string, n: string, name: string): Promise<View | null> {
    if (RE.img.test(n)) return viewOf(n, name, null);
    if (!RE.doc.test(n)) return null;
    const f = path.join(to, n);
    if ((await fsp.stat(f)).size > MAX_VIEW) return null;
    return viewOf(n, name, { text: await fsp.readFile(f, 'utf8'), ext: path.extname(n).slice(1) });
  }

  // ---- 建 / 撤 / 查 ----
  async function make(id: string, tz?: unknown): Promise<string> {
    const { s, items, cut } = await readAll(id);
    if (!items.length) throw Object.assign(new Error('这个会话还没有内容'), { code: 400 });
    // 上次分享之后会话没变（标题、内容逐字一样）：还给上次那条链接，不再多攒一份一样的快照。
    // 只复用还剩一天以上的（快到期的链接再发出去，对方没看就失效了）；目录不在了的也不算。
    // 时区也算进去（页面里的时间按它写）；上一份里嵌过本机图片 / 文件的不复用（文件可能已经被改过，文字看不出来）
    const h = sha1(JSON.stringify([6, validTz(tz) ?? '', s.title || '', s.b, cut, items]));
    const roomy = (v: ShareRecord) => expOf(v) - Date.now() > Math.min(864e5, ttl / 2);
    const old = Object.entries(recs())
      .filter(([t, v]) => v && v.id === id && v.h === h && v.r === 0 && roomy(v) && fs.existsSync(path.join(dir, t, 'index.html')))
      .sort((a, b) => b[1].at - a[1].at)[0];
    if (old) return old[0];
    const tok = crypto.randomBytes(16).toString('base64url');
    const tmp = path.join(dir, '.new-' + tok);   // 先在临时目录里拼好再改名：做到一半失败不会留下半张页面
    await fsp.mkdir(dir, { recursive: true });   // share/ 被手动删掉也不出事
    await fsp.mkdir(tmp);
    const at = Date.now();
    let refN = 0;
    try {
      const ctx = newCtx(at, tz);
      // 自己发的图：原图 + 缩略图（大图才有）拷进来，点缩略图看原图
      for (const x of items) {
        if (x.r !== 'u') continue;
        for (const m of x.im ?? []) {
          if (ctx.uimg.has(m.s) || !SHA1.test(String(m.s))) continue;
          const src = await deps.media.imageFile(m.s), ext = src ? path.extname(src.path).toLowerCase() : '';
          if (!src || !USER_IMG_EXT.test(ext)) { ctx.uimg.set(m.s, null); continue; }
          const full = m.s + ext;
          // 图片文件在读的时候被删了：这张图在页面里就不出现，不让整个分享失败
          if (!(await fsp.copyFile(src.path, path.join(tmp, full)).then(() => true, () => false))) { ctx.uimg.set(m.s, null); continue; }
          const tp = await deps.media.thumbFile(m.s).catch(() => null);
          let thumb = full;
          if (tp && tp.path !== src.path && await fsp.copyFile(tp.path, path.join(tmp, m.s + '.t.jpg')).then(() => true, () => false)) thumb = m.s + '.t.jpg';
          ctx.uimg.set(m.s, { full, thumb });
        }
      }
      const body = renderBody(items, cut, ctx);
      refN = ctx.imgs.length + ctx.files.length;
      const copied: Copied = { imgs: new Map(), files: new Map(), views: new Map() };
      for (const o of ctx.imgs) if (!copied.imgs.has(o.p)) copied.imgs.set(o.p, await copyImg(tmp, o.p).catch(() => null));
      const names: Record<string, string> = {};   // 快照里的文件名 → 原文件名（下载时用）
      for (const p of ctx.files) {
        if (copied.files.has(p)) continue;
        const n = await copyFile(tmp, p).catch(() => null);
        copied.files.set(p, n);
        if (n) names[n] ||= path.basename(p);
      }
      for (const n of Object.keys(names)) copied.views.set(n, await viewFor(tmp, n, names[n]).catch(() => null));
      const views = [...copied.views.values()].filter((v): v is View => !!v).map((v) => v.sec).join('');
      if (copied.files.size) await fsp.writeFile(path.join(tmp, 'names.json'), JSON.stringify(names));
      const page = renderPage({ title: s.title || '', body: fillBody(body, ctx, copied) + views, backend: s.b, at, clk: ctx.clk });
      await fsp.writeFile(path.join(tmp, 'index.html'), page);
      await fsp.rename(tmp, path.join(dir, tok));
    } catch (e) { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); throw e; }
    recs()[tok] = { id, at, n: items.length, h, r: refN };
    deps.state.save();
    return tok;
  }

  async function drop(t: string): Promise<boolean> {
    if (!SHARE_TOK.test(t) || !has(t)) return false;
    delete recs()[t]; deps.state.save();   // 先删登记：这一刻起 /s/<t>/ 就是 404
    // 再把目录改名挪开（改名是原子的）：state.json 是隔一会儿才写盘的，就算这中间进程没了、重启后登记还在，目录也已经不在原处 → 照样 404
    const gone = path.join(dir, '.del-' + t);
    await fsp.rename(path.join(dir, t), gone).catch(() => {});
    await fsp.rm(gone, { recursive: true, force: true }).catch((e) => console.warn('unshare rm', e.message));
    return true;
  }

  function list(id: string) {
    return Object.entries(recs()).filter(([, v]) => v && v.id === id && live(v)).sort((a, b) => b[1].at - a[1].at)
      .map(([t, v]) => ({ t, at: v.at, exp: expOf(v), n: v.n }));
  }
  function get(t: string): { at: number; exp: number } | null {
    const v = SHARE_TOK.test(t) && has(t) ? recs()[t] : undefined;
    return v && live(v) ? { at: v.at, exp: expOf(v) } : null;
  }

  // 清掉过期的登记和目录；share/ 里没登记的 token 目录（建到一半进程没了、state.json 没来得及写）本来就打不开，
  // 放 10 分钟以上的也删（留 10 分钟是怕撞上正在建的那一个：它先改名成正式目录、下一步才登记）
  async function sweep(): Promise<void> {
    for (const [t, v] of Object.entries(recs())) if (!live(v)) await drop(t).catch((e) => console.warn('share expire', e.message));
    const names = await fsp.readdir(dir).catch(() => [] as string[]);
    for (const n of names) {
      if (!SHARE_TOK.test(n) || has(n)) continue;
      const st = await fsp.lstat(path.join(dir, n)).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 600e3) await fsp.rm(path.join(dir, n), { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---- GET/HEAD /s/<token>/[文件] ----
  // 不查登录。只认登记过的 token、只认 share/<token>/ 这一层里名字合规的文件，不跟符号链接；
  // 不存在 / 撤销了 / 名字不对 / 路径不对，一律同一个 404（连响应头都一样，探不出哪个 token 存在过）
  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const end = (code: number, extra: Record<string, string> = {}) => {
      res.writeHead(code, { ...headers(req), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
      res.end(code === 404 ? 'not found' : '');
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, { Allow: 'GET, HEAD' });
    // 自己切路径和查询：new URL(req.url, base) 遇到「//host/…」会把它当主机名
    const raw = req.url ?? '', cut = raw.search(/[?#]/);
    const pathname = cut < 0 ? raw : raw.slice(0, cut), query = cut < 0 ? '' : raw.slice(cut + 1).replace(/#.*$/, '');
    const m = /^\/s\/([^/]*)(?:(\/)([^/]*))?$/.exec(pathname);
    const tok = m?.[1] ?? '', name = m?.[3] || 'index.html';
    if (!m || !SHARE_TOK.test(tok) || !has(tok) || !SHARE_NAME.test(name)) return end(404);
    if (!live(recs()[tok])) { drop(tok).catch(() => {}); return end(404); }   // 到期了：这次就删，不等每小时那一遍
    if (!m[2]) return end(301, { Location: `/s/${tok}/` });   // 页面里的图片是相对路径，要带上结尾的 /
    const tdir = path.join(real, tok), fp = path.join(tdir, name);
    const ld = await fsp.lstat(tdir).catch(() => null);
    if (!ld || !ld.isDirectory()) return end(404);
    let fh: FileHandle;
    try { fh = await fsp.open(fp, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); } catch { return end(404); }
    try {
      const st = await fh.stat();
      if (!st.isFile() || (await fsp.realpath(fp).catch(() => '')) !== fp) return end(404);
      const html = name === 'index.html', lm = st.mtime.toUTCString();
      const h: Record<string, string | number> = {
        ...headers(req, tok), 'Content-Type': html ? 'text/html; charset=utf-8' : MIME[path.extname(name).slice(1)] || 'application/octet-stream',
        'Last-Modified': lm, 'Cache-Control': html ? 'no-store' : 'private, no-cache',   // 页面每次都问服务器：撤销了就立刻看不到
      };
      if (!html) {
        const nm = await fsp.readFile(path.join(tdir, 'names.json'), 'utf8').then((x) => (JSON.parse(x) as Record<string, string>)[name], () => null);
        const dl = new URLSearchParams(query).has('dl');
        if (nm || dl || !SHARE_INLINE.test(name)) {
          const fname = encodeURIComponent(nm || name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
          h['Content-Disposition'] = `${!dl && SHARE_INLINE.test(name) ? 'inline' : 'attachment'}; filename*=UTF-8''${fname}`;
        }
        if (name.endsWith('.pdf')) h['Content-Security-Policy'] = "frame-ancestors 'none'";   // 沙箱里 Chrome 的 PDF 查看器打不开
      }
      if (!html && req.headers['if-modified-since'] === lm) { res.writeHead(304, h); return void res.end(); }
      let buf = await fh.readFile();
      if (html && buf.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
        buf = zlib.gzipSync(buf); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding';
      }
      h['Content-Length'] = buf.length;
      res.writeHead(200, h);
      res.end(req.method === 'HEAD' ? undefined : buf);
    } finally { await fh.close().catch(() => {}); }
  }

  return {
    owns: (pathname) => pathname.startsWith('/s/'),
    async handle(req, res) {
      try { await serve(req, res); } catch (e) {
        console.error('share', e);
        if (res.headersSent) return void res.destroy();
        res.writeHead(404, { ...headers(req), 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end('not found');
      }
    },
    make, drop, list, get, sweep,
  };
}
