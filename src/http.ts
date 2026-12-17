// 主端口的路由、静态文件和版本号。每条路由一个小函数，下面 routes 表把「方法 + 路径」接到它们上。
// 入口有两个：main（聊天页和接口）、files（文件端口）。两边都先过 gate（IP / Host / Origin），再验登录 cookie。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Auth } from './auth.ts';
import type { Config, Files, Media, PanelSave, Panels, Sessions, Shares, State } from './contracts.ts';
import { mimeOf } from './files.ts';
import { FRAME_CSP } from './panels/frame.ts';
import { IMG_MIME, SHA1 } from './media.ts';
import { UUID } from './runs.ts';
import type { Runs } from './runs.ts';
import { backendInfos } from './sessions.ts';

const gzip = promisify(zlib.gzip);
const home = os.homedir();

// ---------- 响应 ----------
const acceptsGzip = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
const COMPRESSIBLE = /^(text\/|application\/(json|javascript|wasm|manifest\+json)|image\/svg)/;

async function sendBody(
  req: IncomingMessage, res: ServerResponse, code: number, body: string | Buffer, type: string, extra: Record<string, string | number> = {},
): Promise<void> {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h: Record<string, string | number> = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...extra };
  if (buf.length > 1024 && acceptsGzip(req) && COMPRESSIBLE.test(type)) { buf = await gzip(buf); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  h['Content-Length'] = buf.length;
  res.writeHead(code, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
const json = (req: IncomingMessage, res: ServerResponse, obj: unknown, code = 200) =>
  sendBody(req, res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
const plain = (res: ServerResponse, code: number, text: string, extra: Record<string, string> = {}) => {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(text);
};
const httpErr = (code: number, msg: string) => Object.assign(new Error(msg), { code });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// 超限就回 413，但请求体照常读完丢掉：直接掐连接的话，对面还在发数据，只会看到「连接被重置」而不是这条错误
function readBody(req: IncomingMessage, max: number, tooBig: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > max) { req.resume(); return reject(httpErr(413, tooBig)); }
    const chunks: Buffer[] = [];
    let n = 0, over = false;
    req.on('data', (c: Buffer) => {
      if (over) return;
      n += c.length;
      if (n > max) { over = true; chunks.length = 0; reject(httpErr(413, tooBig)); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
/** 只收 JSON：别的网站只能发 text/plain 之类的「简单请求」，JSON 会先被浏览器预检拦下 */
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw httpErr(415, '需要 JSON');
  try { const v: unknown = JSON.parse((await readBody(req, 1e6, 'too big')).toString('utf8')); return isObj(v) ? v : {}; }
  catch (e) { if ((e as { code?: number }).code === 413) throw e; return {}; }
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');

// ---------- 静态文件：public/ 整个目录，版本号 = 所有文件内容的哈希 ----------
interface Asset { rel: string; abs: string; size: number; mtimeMs: number }
export interface Static {
  /** 重新看一遍目录，返回版本号（内容没变就不重算哈希） */
  build(): Promise<string>;
  /** 最近一次算出来的版本号，不碰磁盘 */
  current(): string;
  lookup(rel: string): Promise<Asset | null>;
  raw(a: Asset): Promise<Buffer>;
  gz(a: Asset): Promise<Buffer>;
}
export function createStatic(dir: string): Static {
  let assets = new Map<string, Asset>();
  let build = '', sig = '', walkedAt = 0;
  let refreshing: Promise<void> | null = null;
  // 读过的内容和压过的结果缓存起来，key 带上 mtime + 大小：文件一改就自然失效，不用等版本号
  const bodies = new Map<string, { key: string; raw?: Buffer; gz?: Buffer }>();

  async function walk(sub: string, out: Asset[]): Promise<void> {
    let ents;
    try { ents = await fsp.readdir(path.join(dir, sub), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.')) continue;
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(rel, out);
      else if (e.isFile()) {   // 符号链接不算：目录里放个链接指到别处，也不会被当成静态文件给出去
        const abs = path.join(dir, rel);
        const st = await fsp.stat(abs).catch(() => null);
        if (st) out.push({ rel, abs, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  async function doRefresh(): Promise<void> {
    const list: Asset[] = [];
    await walk('', list);
    list.sort((a, b) => (a.rel < b.rel ? -1 : 1));
    assets = new Map(list.map((a) => [a.rel, a]));
    walkedAt = Date.now();
    // 每次请求都重算哈希太慢：文件列表 + mtime + 大小一样就认为没变
    const s = list.map((a) => `${a.rel}\0${a.size}\0${a.mtimeMs}`).join('\n');
    if (s === sig && build) return;
    const h = crypto.createHash('sha1');
    for (const a of list) { h.update(a.rel + '\0'); h.update(await fsp.readFile(a.abs).catch(() => Buffer.alloc(0))); h.update('\0'); }
    build = h.digest('hex').slice(0, 10);
    sig = s;
  }
  const refresh = () => (refreshing ??= doRefresh().finally(() => { refreshing = null; }));

  async function lookup(rel: string): Promise<Asset | null> {
    if (!build) await refresh();
    let a = assets.get(rel);
    // 目录里刚加的文件：表里没有时重新看一遍（最多每 0.3 秒一次，免得乱填路径的请求把磁盘翻个遍）
    if (!a && Date.now() - walkedAt > 300) { await refresh(); a = assets.get(rel); }
    if (!a) return null;
    const st = await fsp.stat(a.abs).catch(() => null);
    if (!st || st.size !== a.size || st.mtimeMs !== a.mtimeMs) { await refresh(); return assets.get(rel) ?? null; }   // 开发时改了文件，刷新就生效
    return a;
  }
  const entry = (a: Asset) => {
    const key = `${a.mtimeMs}:${a.size}`;
    let e = bodies.get(a.rel);
    if (!e || e.key !== key) bodies.set(a.rel, e = { key });
    return e;
  };
  return {
    async build() { await refresh(); return build; },
    current: () => build,
    lookup,
    async raw(a) { const e = entry(a); return (e.raw ??= await fsp.readFile(a.abs)); },
    async gz(a) { const e = entry(a); return (e.gz ??= await gzip(e.raw ?? (e.raw = await fsp.readFile(a.abs)))); },
  };
}

// 图标和 manifest：PWA 取它们时不带 cookie，所以不用登录
const ICON = /^(?:[\w-]+\/)*icon[\w.-]*\.(?:png|svg|ico)$/;
const ROOT_ICON = /^\/(icon[\w.-]*\.(?:png|svg|ico))$/;

// 主页面的安全头。nonce 每次请求新生成，写进 index.html 里的 __NONCE__
const csp = (nonce: string) => [
  "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`, "style-src 'self' 'unsafe-inline'", 'img-src * data: blob:',
  'media-src * data: blob:', 'frame-src *', "connect-src 'self' data: blob:", "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'",
  "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

export interface HttpDeps {
  config: Config;
  auth: Auth;
  state: State;
  sessions: Sessions;
  runs: Runs;
  media: Media;
  files: Files;
  shares: Shares;
  panels: Panels;
  publicDir: string;
}
export interface Http {
  /** 主端口 */
  main(req: IncomingMessage, res: ServerResponse): void;
  /** 文件端口 */
  files(req: IncomingMessage, res: ServerResponse): void;
  static: Static;
}

interface Ctx { req: IncomingMessage; res: ServerResponse; u: URL }
type Handler = (c: Ctx) => Promise<void> | void;

export function createHttp(deps: HttpDeps): Http {
  const { config, auth, sessions, runs, media, files, shares, panels } = deps;
  const st = createStatic(deps.publicDir);
  const NATIVE_IMG = new Set(Object.values(IMG_MIME));

  // ---------- 登录 ----------
  // 两个入口共用：文件端口也可能在另一个域名上，cookie 不跟着走，要能在那边登录一次
  function loginKey(c: Ctx): void {
    const r = auth.login(c.u.searchParams.get('k'), c.req);
    if ('err' in r) return auth.loginPage(c.res, r.err);
    c.res.writeHead(303, { 'Set-Cookie': r.cookie, Location: '/', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    c.res.end();
  }
  async function loginPost({ req, res }: Ctx): Promise<void> {
    const r = auth.login((await readJson(req)).k, req);
    if ('err' in r) return void await json(req, res, { error: r.err }, 403);
    res.setHeader('Set-Cookie', r.cookie);
    await json(req, res, { ok: true });
  }

  // ---------- 页面和静态文件 ----------
  const filePortOf = (req: IncomingMessage) => (config.listen.find((l) => l.port === req.socket.localPort) ?? config.listen[0]!).filePort;
  // 走反代 / 隧道时文件服务在另一个地址：请求的 Host 对得上某个 publicUrls 就用它写的 files
  const filesUrlOf = (req: IncomingMessage) => {
    const host = String(req.headers.host || '').toLowerCase();
    return config.publicUrls.find((p) => new URL(p.url).host.toLowerCase() === host)?.files ?? null;
  };

  async function index({ req, res, u }: Ctx): Promise<void> {
    if (u.searchParams.has('k')) return loginKey({ req, res, u });
    if (!auth.authed(req)) return auth.loginPage(res);
    const a = await st.lookup('index.html');
    if (!a) throw httpErr(500, 'public/index.html 不见了');
    const [tpl, build, backends] = await Promise.all([st.raw(a), st.build(), backendInfos(sessions.adapters)]);
    const nonce = crypto.randomBytes(16).toString('base64');
    const boot = JSON.stringify({ build, name: config.name, files: filesUrlOf(req), filePort: filePortOf(req), backends }).replace(/</g, '\\u003c');
    const vals: Record<string, string> = { __BOOT__: boot, __BUILD__: build, __NONCE__: nonce };
    // 一次替换到底：换进去的内容（模型名之类）里就算带着 __BUILD__ 也不会被再换一遍
    const html = tpl.toString('utf8').replace(/__(?:BOOT|BUILD|NONCE)__/g, (m) => vals[m]!);
    // 页面不进缓存（安卓切回来会从缓存恢复旧页面）；带上版本号，部署后打开着的页面自己发现、自己刷新
    await sendBody(req, res, 200, html, 'text/html; charset=utf-8', {
      'Cache-Control': 'no-store', 'Content-Security-Policy': csp(nonce), 'Referrer-Policy': 'no-referrer',
    });
  }

  async function manifest({ req, res }: Ctx): Promise<void> {
    let m: Record<string, unknown> = { id: '/', start_url: '/', scope: '/', display: 'standalone' };
    const a = await st.lookup('manifest.json');
    if (a) { try { const v: unknown = JSON.parse((await st.raw(a)).toString('utf8')); if (isObj(v)) m = v; } catch { /* 坏了就用默认的 */ } }
    // 多台电脑各跑一份时，name 当 PWA 名字，手机桌面上分得清
    m.name = m.short_name = config.name;
    await sendBody(req, res, 200, JSON.stringify(m), 'application/manifest+json');
  }

  /** buildSeg = URL 里的版本号；null = 不带版本号的地址（图标），不做长期缓存 */
  async function asset(req: IncomingMessage, res: ServerResponse, rel: string, buildSeg: string | null): Promise<void> {
    if (rel === 'index.html' && buildSeg !== null) return plain(res, 404, 'not found');   // 它是模板，只从 / 取
    const a = await st.lookup(rel);
    if (!a) return plain(res, 404, 'not found');
    // 版本号对得上才长期缓存；对不上（页面是旧的）也给当前文件，但不缓存
    const fresh = buildSeg !== null && buildSeg === st.current();
    const type = mimeOf(rel) ?? (path.extname(rel) ? 'application/octet-stream' : 'text/plain; charset=utf-8');
    const etag = `W/"${a.size.toString(16)}-${a.mtimeMs.toString(16)}"`;
    const h: Record<string, string | number> = {
      'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Cache-Control': fresh ? 'private, max-age=31536000, immutable' : 'no-cache', ...(fresh ? {} : { ETag: etag }),
    };
    if (!fresh && req.headers['if-none-match'] === etag) { res.writeHead(304, h); return void res.end(); }
    const zip = a.size > 1024 && acceptsGzip(req) && COMPRESSIBLE.test(type);
    const buf = zip ? await st.gz(a) : await st.raw(a);
    if (zip) { h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
    h['Content-Length'] = buf.length;
    res.writeHead(200, h);
    res.end(req.method === 'HEAD' ? undefined : buf);
  }
  /** /a/<版本号>/<路径> 和根上的图标 */
  async function staticRoute(c: Ctx): Promise<boolean> {
    const { req, res, u } = c;
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const m = /^\/a\/([\w-]{1,40})\/(.+)$/.exec(u.pathname);
    const icon = ROOT_ICON.exec(u.pathname);
    if (!m && !icon) return false;
    let rel: string;
    try { rel = decodeURIComponent(m ? m[2]! : icon![1]!); } catch { plain(res, 400, 'bad path'); return true; }
    if (!ICON.test(rel) && !auth.authed(req)) { plain(res, 401, 'login required'); return true; }
    await asset(req, res, rel, m ? m[1]! : null);
    return true;
  }

  // ---------- 读 ----------
  async function listDirs(p: string | null) {
    // 新会话「自定义」用：某个文件夹下面有哪些子文件夹（点开头的和 .app 不列）。4 秒没回多半是 macOS 在电脑上弹了权限框
    const want = String(p || '~').replace(/^~(?=\/|$)/, home);
    const d = path.isAbsolute(want) ? path.resolve(want) : home;
    const read = (async () => {
      const out: string[] = [];
      for (const e of await fsp.readdir(d, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name.endsWith('.app')) continue;
        if (e.isDirectory() || (e.isSymbolicLink() && await fsp.stat(path.join(d, e.name)).then((s) => s.isDirectory(), () => false))) out.push(e.name);
      }
      return out.sort((a, b) => a.localeCompare(b, 'zh', { numeric: true, sensitivity: 'base' }));
    })();
    read.catch(() => {});
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { t = setTimeout(() => no(Object.assign(new Error(), { code: 'LATE' })), 4000); });
    try { return { p: d, up: d === '/' ? null : path.dirname(d), dirs: await Promise.race([read, late]) }; }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return { error: code === 'ENOENT' || code === 'ENOTDIR' ? '这个文件夹不在了' : code === 'LATE' ? '没反应，看看电脑上是不是弹了权限框' : '没有权限打开' };
    } finally { clearTimeout(t); }
  }
  const sessionList: Handler = async ({ req, res }) => void await json(req, res, await sessions.list());
  const dirs: Handler = async ({ req, res, u }) => void await json(req, res, await listDirs(u.searchParams.get('p')));
  const session: Handler = async ({ req, res, u }) => {
    const id = u.searchParams.get('id') || '';
    if (!UUID.test(id)) return void await json(req, res, { error: 'bad id' }, 400);
    const end = Number(u.searchParams.get('end'));
    await json(req, res, await sessions.read(id, u.searchParams.get('end') && Number.isInteger(end) && end >= 0 ? end : undefined));
  };
  const stream: Handler = ({ req, res, u }) => runs.subscribe(req, res, u.searchParams.get('id'));
  const quota: Handler = async ({ req, res, u }) => void await json(req, res, { quota: await runs.quota(u.searchParams.get('b')) });

  const fimg: Handler = async ({ req, res, u }) => {
    const p = String(u.searchParams.get('p') || '').replace(/^\/~(?=\/|$)/, home);
    const rp = p.startsWith('/') ? await files.resolve(p) : null;
    const s = rp && await fsp.stat(rp).catch(() => null);
    const type = rp && s && s.isFile() && s.size < 50e6 ? mimeOf(rp) : undefined;
    if (!rp || !s || !type || !type.startsWith('image/')) return plain(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': type, 'Content-Length': s.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
    });
    pipeline(fs.createReadStream(rp), res, () => {});
  };
  const img: Handler = async ({ req, res, u }) => {
    const s = u.searchParams.get('s') || '';
    if (!SHA1.test(s)) return void await json(req, res, { error: 'bad id' }, 400);
    const f = u.searchParams.get('t') ? await media.thumbFile(s) : await media.imageFile(s);
    const size = f ? await fsp.stat(f.path).then((x) => x.size, () => -1) : -1;
    if (!f || size < 0) return plain(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': f.mime, 'Content-Length': size, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return void res.end();
    pipeline(fs.createReadStream(f.path), res, () => {});
  };

  // ---------- 写 ----------
  const upload: Handler = async ({ req, res }) => {
    const type = String(req.headers['content-type'] || '').split(';')[0]!.trim().toLowerCase();
    const native = NATIVE_IMG.has(type);
    if (!native && !/^image\/[\w.+-]+$/.test(type)) return void await json(req, res, { error: '不支持的图片格式' }, 400);
    const buf = await readBody(req, native ? 15e6 : 40e6, '图片太大');
    if (native) return void await json(req, res, await media.putImage(buf, type));
    let jpg: Buffer;
    try { jpg = await media.toJpeg(buf); } catch { return void await json(req, res, { error: '这种图片格式转不了' }, 400); }
    await json(req, res, { ...(await media.putImage(jpg, 'image/jpeg')), conv: true });
  };
  // 别的文件：自定义头 X-Name 让跨站请求先过预检（会被拦），Origin 检查在 gate 里
  const file: Handler = async ({ req, res }) => {
    if (!/^application\/octet-stream\b/i.test(req.headers['content-type'] || '') || !req.headers['x-name']) {
      return void await json(req, res, { error: 'bad request' }, 400);
    }
    let name = 'file';
    try { name = decodeURIComponent(String(req.headers['x-name'])); } catch { /* 名字没编码对：用 file */ }
    await json(req, res, await media.putFile(req, name));
  };
  const send: Handler = async ({ req, res }) => void await json(req, res, await runs.send(await readJson(req)));
  const stop: Handler = async ({ req, res }) => void await json(req, res, { ok: runs.stop(str((await readJson(req)).id)) });
  const now: Handler = async ({ req, res }) => void await json(req, res, { ok: runs.now(str((await readJson(req)).id)) });
  // 取消一条排队的消息；已经发出去了（队列挪进下一轮）就返回 ok:false
  const unqueue: Handler = async ({ req, res }) => {
    const b = await readJson(req);
    await json(req, res, { ok: runs.unqueue(str(b.id), str(b.qid)) });
  };

  // ---------- 分享 ----------
  // 链接用 publicUrls 第一个地址（外人才打得开）；没配就用这次请求的地址
  function shareBase(req: IncomingMessage): string {
    if (config.publicUrls[0]) return config.publicUrls[0].url;
    const host = String(req.headers.host || '');
    const tls = auth.isSecure(req) || /\.ts\.net(:\d+)?$/i.test(host);
    return `${tls ? 'https' : 'http'}://${host}`;
  }
  const shareUrl = (req: IncomingMessage, t: string) => `${shareBase(req)}/s/${t}/`;
  const shareList: Handler = async ({ req, res, u }) => {
    const id = u.searchParams.get('id') || '';
    if (!UUID.test(id)) return void await json(req, res, { error: 'bad id' }, 400);
    await json(req, res, { items: shares.list(id).map((x) => ({ ...x, url: shareUrl(req, x.t) })) });
  };
  const share: Handler = async ({ req, res }) => {
    const b = await readJson(req);
    if (!UUID.test(str(b.id))) return void await json(req, res, { error: 'bad id' }, 400);
    const t = await shares.make(str(b.id), b.tz);   // tz：手机的时区，快照里的时间按它写
    const rec = shares.get(t);
    if (!rec) throw httpErr(500, '分享没建出来');
    await json(req, res, { t, at: rec.at, exp: rec.exp, url: shareUrl(req, t) });
  };
  const unshare: Handler = async ({ req, res }) => void await json(req, res, { ok: await shares.drop(str((await readJson(req)).t)) });

  // ---------- 面板 ----------
  // 只有 caps.panels 的后端有面板；会话不存在或后端不支持，读接口回「没有」，写接口回 404
  async function panelBackend(id: string): Promise<string | null> {
    if (!UUID.test(id)) throw httpErr(400, 'bad id');
    const a = await sessions.adapterOf(id);
    return a && a.caps.panels ? a.id : null;
  }
  const panelList: Handler = async ({ req, res, u }) => {
    const id = u.searchParams.get('id') || '', b = await panelBackend(id);
    await json(req, res, b ? await panels.snapshot(b, id) : { panels: [], cur: '' });
  };
  /** 页面发来的存盘：只收动过的字段（形状见 contracts.ts 的 PanelSave） */
  const panelSaveOf = (b: Record<string, unknown>): PanelSave => ({
    from: str(b.from), cur: str(b.cur) || undefined, panels: isObj(b.panels) ? (b.panels as PanelSave['panels']) : {},
  });
  const panelState: Handler = async ({ req, res }) => {
    const b = await readJson(req), id = str(b.id), bk = await panelBackend(id);
    if (!bk) return void await json(req, res, { error: 'no panels' }, 404);
    await panels.save(bk, id, panelSaveOf(b));
    await json(req, res, { ok: true });
  };
  // 提交：存最后的选择、标记已提交、存档，再把结果当一条消息发给这个会话（正在跑就排队）。发不出去就撤回「已提交」
  const panelSubmit: Handler = async ({ req, res }) => {
    const b = await readJson(req), id = str(b.id), pid = str(b.panel), bk = await panelBackend(id);
    if (!bk) return void await json(req, res, { error: 'no panels' }, 404);
    const r = await panels.submit(bk, id, pid, panelSaveOf(b));
    const cid = /^[\w-]{4,40}$/.test(str(b.cid)) ? str(b.cid) : 'p' + crypto.randomBytes(6).toString('hex');
    const msg = { id, text: r.text, cid, b: bk, model: b.model, effort: b.effort, ultra: b.ultra };
    try {
      let sent;
      try { sent = await runs.send({ ...msg, queue: runs.table.has(id) }); }
      catch (e) { if ((e as { code?: number }).code !== 409) throw e; sent = await runs.send({ ...msg, queue: true }); }   // 刚好有一轮起来了
      await json(req, res, { ...sent, ok: true, text: r.text, name: r.name, cid });
    } catch (e) { await panels.unsubmit(bk, id, pid); throw e; }
  };
  const panelClose: Handler = async ({ req, res }) => {
    const b = await readJson(req), id = str(b.id), bk = await panelBackend(id);
    await json(req, res, { ok: bk ? await panels.closePanel(bk, id, str(b.panel)) : false });
  };
  // HTML 面板的页面：装进 <iframe sandbox="allow-scripts">。头里自带 sandbox 和严格的 CSP（见 panels/frame.ts）；浏览器说它不是在 iframe 里打开的就不给
  const panelFrame: Handler = async ({ req, res, u }) => {
    const dest = req.headers['sec-fetch-dest'];
    if (dest && dest !== 'iframe') return plain(res, 403, 'forbidden');
    const id = u.searchParams.get('id') || '', bk = await panelBackend(id);
    const [css, kit, js] = await Promise.all(['css/panel-frame.css', 'css/panel-kit.css', 'js/panel/inframe.js'].map(async (rel) => {
      const a = await st.lookup(rel);
      return a ? (await st.raw(a)).toString('utf8') : '';
    }));
    const doc = bk ? await panels.frame(bk, id, u.searchParams.get('p') || '', { css: css + '\n' + kit, js: js! }) : null;
    if (doc === null) return plain(res, 404, 'not found');
    await sendBody(req, res, 200, doc, 'text/html; charset=utf-8', {
      'Cache-Control': 'no-store', 'Content-Security-Policy': FRAME_CSP, 'Referrer-Policy': 'no-referrer',
    });
  };
  // 面板里的图片：和 /api/fimg 一样只给图片，但另外要求落在这个会话的工作目录里
  const panelFile: Handler = async ({ req, res, u }) => {
    const id = u.searchParams.get('id') || '', bk = await panelBackend(id);
    const f = bk ? await panels.file(bk, id, u.searchParams.get('p') || '') : { error: 'no panels' };
    if ('error' in f) return plain(res, 404, 'not found');
    res.writeHead(200, {
      'Content-Type': f.mime, 'Content-Length': f.size, 'Cache-Control': 'private, max-age=20', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
    });
    if (req.method === 'HEAD') return void res.end();
    pipeline(fs.createReadStream(f.path), res, () => {});
  };

  const build: Handler = async ({ req, res }) => void await json(req, res, { b: await st.build() });

  // 方法 + 路径 → 处理函数。open = 不用登录（页面自己在里面判断）
  const routes: Record<string, { run: Handler; open?: boolean }> = {
    'GET /': { run: index, open: true },
    'GET /login': { run: ({ res }) => auth.loginPage(res, '', 200), open: true },
    'POST /login': { run: loginPost, open: true },
    'GET /manifest.json': { run: manifest, open: true },
    'GET /api/build': { run: build },
    'GET /api/sessions': { run: sessionList },
    'GET /api/dirs': { run: dirs },
    'GET /api/session': { run: session },
    'GET /api/stream': { run: stream },
    'GET /api/quota': { run: quota },
    'GET /api/fimg': { run: fimg },
    'GET /api/img': { run: img },
    'GET /api/shares': { run: shareList },
    'GET /api/panel': { run: panelList },
    'GET /api/panel/frame': { run: panelFrame },
    'GET /api/panel/file': { run: panelFile },
    'POST /api/panel/state': { run: panelState },
    'POST /api/panel/submit': { run: panelSubmit },
    'POST /api/panel/close': { run: panelClose },
    'POST /api/upload': { run: upload },
    'POST /api/file': { run: file },
    'POST /api/send': { run: send },
    'POST /api/stop': { run: stop },
    'POST /api/now': { run: now },
    'POST /api/unqueue': { run: unqueue },
    'POST /api/share': { run: share },
    'POST /api/unshare': { run: unshare },
  };

  function fail(res: ServerResponse, req: IncomingMessage, e: unknown): void {
    const err = e as { code?: unknown; message?: string };
    const code = typeof err.code === 'number' ? err.code : 500;
    if (code >= 500) console.error(e);
    if (res.headersSent) return void res.destroy();
    void json(req, res, { error: String(err.message || e) }, code).catch(() => res.destroy());
  }

  async function mainEntry(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let u: URL;
    try { u = new URL('http://x' + String(req.url || '/')); } catch { return plain(res, 400, 'bad request'); }
    // 只读分享页 /s/<token>/…：谁都能看，不查登录也不查 IP 白名单（它自己只读 share/<token>/ 这一层）
    if (shares.owns(u.pathname)) return shares.handle(req, res);
    if (!auth.gate(req, res, true)) return;
    const c: Ctx = { req, res, u };
    if (await staticRoute(c)) return;
    const r = routes[`${req.method === 'HEAD' ? 'GET' : req.method} ${u.pathname}`];
    if (!r) return plain(res, auth.authed(req) ? 404 : 401, auth.authed(req) ? 'not found' : 'login required');
    if (!r.open && !auth.authed(req)) return plain(res, 401, 'login required');
    await r.run(c);
  }
  async function filesEntry(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let u: URL;
    try { u = new URL('http://x' + String(req.url || '/')); } catch { return plain(res, 400, 'bad request'); }
    if (!auth.gate(req, res, true)) return;
    if (req.method === 'GET' && u.pathname === '/' && u.searchParams.has('k')) return loginKey({ req, res, u });
    if (req.method === 'POST' && u.pathname === '/login') return loginPost({ req, res, u });
    if (!auth.authed(req)) {
      if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/login')) return auth.loginPage(res);
      return plain(res, 401, 'login required');
    }
    await files.handle(req, res);
  }
  const guard = (fn: (req: IncomingMessage, res: ServerResponse) => Promise<void>) => (req: IncomingMessage, res: ServerResponse) => {
    res.on('error', () => {});   // 写到一半对面走了：不让它变成进程级的未处理错误
    req.on('error', () => {});
    fn(req, res).catch((e) => fail(res, req, e));
  };
  return { main: guard(mainEntry), files: guard(filesEntry), static: st };
}
