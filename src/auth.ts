// 登录、设备 cookie、Host / Origin / IP 检查。
// 所有监听、所有入口都要 cookie，本机也不例外：隧道和反代的请求看起来都来自 127.0.0.1，放行本机就等于放行外面。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config } from './contracts.ts';
import { writeFileAtomicSync } from './state.ts';

export interface Auth {
  token: string;
  /** 这次启动才生成的口令（第一次启动）：main 只在这时把登录链接打到日志里 */
  created: boolean;
  /** Host 头放不放行：IP、localhost、单个词的主机名、*.ts.net，加 publicUrls 里写过的域名 */
  hostOk(host: string): boolean;
  clientIP(req: IncomingMessage): string;
  /** 这个请求在浏览器看来是不是 https：直连 TLS，或者本机反代带了 X-Forwarded-Proto: https */
  isSecure(req: IncomingMessage): boolean;
  /** IP 白名单 → Host → 写操作的 Origin。不通过就已经回了 403 */
  gate(req: IncomingMessage, res: ServerResponse, write: boolean): boolean;
  authed(req: IncomingMessage): boolean;
  login(k: unknown, req: IncomingMessage): { cookie: string } | { err: string };
  loginUrl(base: string): string;
  loginPage(res: ServerResponse, msg?: string, code?: number): void;
}

interface Device { ua: string; at: string; seen: number }
interface AuthData { token: string; devs: Record<string, Device> }

const COOKIE_AGE = 400 * 86400;
const FAIL_WINDOW = 600e3;
const FAIL_MAX = 10;
const DEV_KEY = /^[0-9a-f]{64}$/;
const HOST_OK = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]|localhost|[a-z0-9-]+|[a-z0-9.-]+\.ts\.net)(:\d+)?$/i;

const sha = (x: string) => crypto.createHash('sha256').update(x).digest();
const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1';
const peerIP = (req: IncomingMessage) => (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
const lastOf = (h: string | string[] | undefined) => String(Array.isArray(h) ? h[h.length - 1] : h ?? '').split(',').pop()!.trim();
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function parseAuth(text: string): AuthData | null {
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const o = raw as { token?: unknown; devs?: unknown };
    const devs: Record<string, Device> = {};
    if (typeof o.devs === 'object' && o.devs !== null) {
      for (const [k, v] of Object.entries(o.devs)) {
        if (!DEV_KEY.test(k) || typeof v !== 'object' || v === null) continue;
        const d = v as Partial<Device>;
        devs[k] = { ua: String(d.ua ?? ''), at: String(d.at ?? ''), seen: Number(d.seen) || 0 };
      }
    }
    return { token: typeof o.token === 'string' ? o.token : '', devs };
  } catch { return null; }
}

export function createAuth(deps: { config: Pick<Config, 'dataDir' | 'cookie' | 'publicUrls' | 'allowIPs' | 'name'> }): Auth {
  const { config } = deps;
  const file = path.join(config.dataDir, 'auth.json');
  const cookieName = config.cookie;
  // 全局匹配、结尾用前瞻不吃分号：同名 cookie 可能有好几个，要挨个试（见 authed）
  const cookieRe = new RegExp(`(?:^|;\\s*)${cookieName}=([A-Za-z0-9_-]{20,64})(?=;|$)`, 'g');

  // ---- auth.json：只存口令和「每台设备 cookie 的 sha256」，cookie 本身不落盘 ----
  let auth: AuthData = { token: '', devs: {} };
  let sig = '';   // 上次读 / 写时文件的 mtime + 大小 + inode：没变就不用再读
  const statSig = () => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { return ''; } };
  const save = () => { writeFileAtomicSync(file, JSON.stringify(auth, null, 1)); sig = statSig(); };

  let text: string | null = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* 第一次启动 */ }
  if (text !== null) {
    const p = parseAuth(text);
    if (p) auth = p;
    else {
      // 口令文件坏了：挪开留着，换新口令（所有设备要重新登录）
      const bad = `${file}.bad-${Date.now()}`;
      console.warn(`auth.json 读不了，已改名为 ${path.basename(bad)}，换了新口令，所有设备要重新登录`);
      try { fs.renameSync(file, bad); } catch { /* 挪不动就让下面直接盖掉 */ }
    }
  }
  let created = false;
  if (!auth.token) { auth.token = crypto.randomBytes(18).toString('base64url'); save(); created = true; }   // 144 位
  else sig = statSig();

  // 在电脑上手动删掉 auth.json 里的某台设备，要立刻生效：每个请求看一眼 mtime，变了才重新读。
  // 文件整个没了（编辑器换文件的空档）或读坏了就保留内存里的，不趁机放行也不踢人
  let warnedSig = '';
  function reload(): void {
    const now = statSig();
    if (!now || now === sig) return;
    let t: string;
    try { t = fs.readFileSync(file, 'utf8'); } catch { return; }
    const p = parseAuth(t);
    if (p && p.token) { auth = p; sig = now; }
    else if (warnedSig !== now) { warnedSig = now; console.warn('auth.json 现在读不了，先沿用内存里的'); }
  }

  // ---- Host / IP / Origin ----
  const hostnameOf = (h: string) => h.replace(/:\d+$/, '').toLowerCase();
  const publicHosts = new Set<string>();
  const publicOrigins = new Set<string>();   // 只有主站地址：文件端口那个源里是别人写的网页，不算「自己」
  for (const p of config.publicUrls) {
    publicHosts.add(new URL(p.url).hostname.toLowerCase());
    publicOrigins.add(new URL(p.url).host.toLowerCase());
    if (p.files) publicHosts.add(new URL(p.files).hostname.toLowerCase());
  }
  const hostOk = (host: string) => HOST_OK.test(host) || publicHosts.has(hostnameOf(host));

  // 反代 / 隧道（tailscale serve、cloudflared、nginx）从本机连进来：真正的来源在 X-Forwarded-*。
  // 只信来自 loopback 的这两个头；别的地址连进来带的一律当伪造
  function clientIP(req: IncomingMessage): string {
    const ip = peerIP(req);
    const xff = req.headers['x-forwarded-for'];
    return isLoopback(ip) && xff ? lastOf(xff) : ip;
  }
  function isSecure(req: IncomingMessage): boolean {
    if ((req.socket as { encrypted?: boolean }).encrypted) return true;
    return isLoopback(peerIP(req)) && lastOf(req.headers['x-forwarded-proto']).toLowerCase() === 'https';
  }
  function gate(req: IncomingMessage, res: ServerResponse, write: boolean): boolean {
    const ip = clientIP(req), host = String(req.headers.host || '');
    let why = '';
    if (config.allowIPs.length && !config.allowIPs.includes(ip)) why = 'ip';
    else if (!hostOk(host)) why = 'host';
    else if (write && req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
      let o = ''; try { o = new URL(req.headers.origin).host.toLowerCase(); } catch { /* Origin: null 之类 */ }
      if (o !== host.toLowerCase() && !publicOrigins.has(o)) why = 'origin';
    }
    if (!why) return true;
    if (why !== 'ip') console.warn(`blocked ${why}: ${req.method} host=${host} origin=${req.headers.origin ?? ''} ip=${ip}`);
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('forbidden');
    return false;
  }

  // ---- 登录 ----
  // cookie 不分端口也不分路径：文件端口上的网页（别人写的）能用 document.cookie 种一个同名、Path 更长的假 cookie，
  // 浏览器会把它排在真的前面发过来。只看第一个就会让整个界面 401 一直到用户手动清 cookie，所以每个同名的都试一遍，有一个对就行
  function authed(req: IncomingMessage): boolean {
    const cands = [...(req.headers.cookie || '').matchAll(cookieRe)];
    if (!cands.length) return false;
    reload();
    for (const m of cands) {
      const d = auth.devs[sha(m[1]!).toString('hex')];
      if (!d) continue;
      if (Date.now() - d.seen > 3600e3) { d.seen = Date.now(); try { save(); } catch (e) { console.warn('auth.json 写不进去：', (e as Error).message); } }
      return true;
    }
    return false;
  }
  // 错口令：每个来源 IP 10 分钟最多 10 次。口令 144 位随机，限速只是兜底，不是主要防线。
  // 以前是全局一个计数：没有口令的人每 10 分钟随便发 10 个错的，主人换新设备登录就永远被拦（连对的口令也拒）。
  // 来源按 clientIP：本机反代 / 隧道带 X-Forwarded-For 时是真实来源；反代不带这个头就都算本机，和以前的全局计数一样。
  // 表只留最近的 1000 个来源（伪造 X-Forwarded-For 能凑出无数个来源，不能让它无限涨）。
  // 只管「换 cookie」这一步；已经登录的设备走 authed()，不受影响
  const fails = new Map<string, number[]>();
  const FAIL_KEYS = 1000;
  function login(k: unknown, req: IncomingMessage): { cookie: string } | { err: string } {
    const now = Date.now(), ip = clientIP(req).slice(0, 64);   // 截断：X-Forwarded-For 里的东西是别人写的，别让一个键就占掉一整个请求头
    const mine = (fails.get(ip) ?? []).filter((t) => now - t < FAIL_WINDOW);
    if (mine.length >= FAIL_MAX) return { err: '试错太多次，10 分钟后再来' };
    if (typeof k === 'string' && k && crypto.timingSafeEqual(sha(k.replace(/\s+/g, '')), sha(auth.token))) {
      reload();   // 先看看文件有没有被手改过，免得这次写盘把手动删掉的设备又写回去
      const c = crypto.randomBytes(24).toString('base64url');
      auth.devs[sha(c).toString('hex')] = { ua: String(req.headers['user-agent'] || '').slice(0, 160), at: new Date().toISOString(), seen: now };
      save();
      console.log('login ok');
      const attrs = ['Path=/', `Max-Age=${COOKIE_AGE}`, 'HttpOnly', 'SameSite=Lax'];
      if (isSecure(req)) attrs.push('Secure');
      return { cookie: `${cookieName}=${c}; ${attrs.join('; ')}` };
    }
    mine.push(now);
    fails.delete(ip);   // 删了再放：Map 按插入顺序，最久没动静的排最前，满了先踢它
    fails.set(ip, mine);
    if (fails.size > FAIL_KEYS) fails.delete(fails.keys().next().value!);
    console.warn('login fail');
    return { err: '口令不对' };
  }

  // 登录页是自包含的（没登录时取不到 /a/ 下的任何东西），内联脚本靠 nonce 放行
  const LOGIN = (name: string, msg: string, nonce: string) => `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)}</title><style>:root{color-scheme:light dark;--bg:#faf9f5;--fg:#29261b;--line:#d8d4c8;--acc:#d97757}
@media (prefers-color-scheme:dark){:root{--bg:#262624;--fg:#ece9e0;--line:#4a4741}}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px -apple-system,system-ui,sans-serif}
form{display:flex;gap:8px;width:min(320px,calc(100vw - 32px))}
input{flex:1;min-width:0;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:transparent;color:inherit}
button{font:inherit;padding:0 16px;border:0;border-radius:10px;background:var(--acc);color:#fff}
p{position:fixed;left:0;right:0;text-align:center;margin:0;font-size:13px;opacity:.7}
#m{top:calc(50% + 34px)}.h{bottom:24px}code{font:inherit;opacity:.9;border-bottom:1px dotted currentColor}</style></head>
<body><form id="f"><input id="k" type="password" autocomplete="current-password" placeholder="口令" autofocus><button>进入</button></form><p id="m">${esc(msg)}</p>
<p class="h">在电脑上跑 <code>npm run url</code> 拿登录链接</p>
<script nonce="${nonce}">f.onsubmit=async e=>{e.preventDefault();m.textContent='';
const r=await fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({k:k.value})});
if(r.ok)location.replace('/');else m.textContent=(await r.json().catch(()=>({}))).error||('出错 '+r.status)}</script></body></html>`;
  function loginPage(res: ServerResponse, msg = '', code = 401): void {
    const nonce = crypto.randomBytes(16).toString('base64');
    res.writeHead(code, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': [
        "default-src 'none'", `script-src 'nonce-${nonce}'`, "style-src 'unsafe-inline'", "connect-src 'self'",
        "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
      ].join('; '),
    });
    res.end(LOGIN(config.name, msg, nonce));
  }

  return {
    get token() { return auth.token; },
    created,
    hostOk, clientIP, isSecure, gate, authed, login,
    loginUrl: (base) => `${base.replace(/\/+$/, '')}/?k=${auth.token}`,
    loginPage,
  };
}
