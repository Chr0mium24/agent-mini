// 分享快照的页面渲染：纯函数，不碰磁盘（拷文件、写目录在 share.ts）。
// 照搬聊天页的排版（public/js/markdown.js 同一份），差别只在本机文件：
//   图片拷进快照；音视频 / 网页预览只留名字；文档、图片链接做成点开的覆盖层；网上的东西给链接（CSP 不让加载）。
// 渲染分两步：先出带占位符的 HTML 并登记用到了哪些本机文件，share.ts 把文件拷好以后再 fillBody 换成真正的标签。
// 占位符是 \u0001 开头的控制字符：正文里的控制字符在进来之前已经删掉，伪造不了。
import path from 'node:path';
import { createMarkdown, esc, RE } from '../public/js/markdown.js';
import type { ImageRef, Item } from './adapters/types.ts';
import { PAGE_CSS, REL, clean, localPath, mph, renderDoc, themeAttr } from './doc.ts';

// 回复里的 [名字](/本机路径)：只带文档、图、音视频这几类（代码、json 这类可能夹着配置的不带，留名字）
export const SHARE_FILE = /\.(md|txt|csv|pdf|html?|png|jpe?g|gif|webp|avif|svg|bmp|ico|mp3|m4a|aac|wav|ogg|oga|opus|flac|mp4|m4v|mov|webm)$/i;

const sh = (s: unknown): string => esc(clean(s));

// ---- 时间：按分享人手机的时区写 ----
// 网页带来 tz（如 Asia/Shanghai）：服务器的时区可能和手机不一样，聊天页里看到的是手机时间。tz 是请求体里的字符串，来路不明：
// 先过一遍字符集，再让 Intl 认一下；不认就退回服务器时区，不报错
const TZ_OK = /^[A-Za-z0-9_+\-/]{1,64}$/;
export function validTz(tz: unknown): string | undefined {
  if (typeof tz !== 'string' || !TZ_OK.test(tz)) return undefined;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return tz; } catch { return undefined; }
}
export interface Clock { hm(ms: number): string; ymd(ms: number): string }
export function makeClock(tz: unknown): Clock {
  const f = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: validTz(tz),
  });
  const parts = (ms: number) => { const r: Record<string, string> = {}; for (const p of f.formatToParts(new Date(ms))) r[p.type] = p.value; return r; };
  return {
    hm: (ms) => { const p = parts(ms); return p.hour + ':' + p.minute; },
    ymd: (ms) => { const p = parts(ms); return p.year + '-' + p.month + '-' + p.day; },
  };
}

// ---- 一次渲染的上下文 ----
export interface ImgRef { p: string; alt: string; name: string }   // 回复里嵌的本机图：绝对路径、alt、显示名
export interface Ctx {
  at: number;
  clk: Clock;
  imgs: ImgRef[];     // 占位符 \u0001i<下标>\u0001
  files: string[];    // 链接的本机文件（绝对路径）；占位符 \u0001a / z / c<下标>\u0001
  uimg: Map<string, { full: string; thumb: string } | null>;   // 自己发的图（sha1）→ 拷进快照以后的文件名；没有 = null
}
export const newCtx = (at: number, tz: unknown): Ctx => ({ at, clk: makeClock(tz), imgs: [], files: [], uimg: new Map() });

function chatMarkdown(ctx: Ctx) {
  return createMarkdown({
    link: (t, href) => {
      if (/^https?:\/\//i.test(href)) return `<a href="${esc(href)}" ${REL}>${t}</a>`;
      const f = localPath(href);
      if (!f.startsWith('/') || !SHARE_FILE.test(f)) return t;   // 不认的类型 / 相对路径：只留文字
      const i = ctx.files.push(f) - 1;
      return `\u0001a${i}\u0001${t}\u0001z${i}\u0001`;   // 先占位，文件拷好再换成链接（拷不了就只留文字）
    },
    media: (line, o) => {
      if (o.web) return `<div class="mph"><a href="${esc(o.src)}" ${REL}>${esc(o.name)}</a></div>`;
      if (o.kind === 'doc') return `\u0001c${ctx.files.push(localPath(o.src)) - 1}\u0001`;
      if (o.kind === 'img') return `\u0001i${ctx.imgs.push({ p: localPath(o.src), alt: o.alt, name: o.name }) - 1}\u0001`;
      return mph(o.name);
    },
  });
}

// ---- 我说的 ----
type UserItem = Extract<Item, { r: 'u' }>;
function userHtml(x: UserItem, ctx: Ctx): string {
  const im = (x.im ?? []).map((m) => ({ m, f: ctx.uimg.get(m.s) })).filter((e): e is { m: ImageRef; f: { full: string; thumb: string } } => !!e.f);
  const ut = x.ts ? `<span class="ut">${ctx.clk.hm(x.ts)}</span>` : '';
  // 末尾一行行的「📎 /路径」= 附件：只留文件名
  const L = clean(x.t).split('\n'), att: string[] = [];
  while (L.length && RE.att.test(L[L.length - 1])) att.unshift(L.pop()!.replace(RE.att, '$1'));
  if (att.length) while (L.length && !L[L.length - 1].trim()) L.pop();
  const body = att.length ? L.join('\n') : clean(x.t);
  const chip = (p: string) => `<span class="fl"><svg width="14" height="14"><use href="#i-clip"/></svg><span>${esc(p.split('/').pop())}</span></span>`;
  const fh = att.length ? `<div class="fls${body.trim() ? '' : ' only'}">${att.map(chip).join('')}</div>` : '';
  let h = '';
  if (im.length) {
    const multi = im.length > 1;
    h += `<div class="bim${multi ? ' multi' : ''}${x.t ? '' : ' solo'}">` + im.map(({ m, f }) => {
      let sz = '';
      if (!multi && m.w > 0 && m.h > 0) {
        const r = Math.min(1, 220 / m.w, 240 / m.h);
        sz = ` style="width:${Math.round(m.w * r)}px;height:${Math.round(m.h * r)}px"`;
      }
      return `<a href="${f.full}"><img src="${f.thumb}"${sz} alt="" loading="lazy" decoding="async"></a>`;
    }).join('') + (x.t ? '' : ut) + '</div>';
  }
  if (x.t) {
    const q = body.match(/^((?:>[^\n]*\n)+)\n*/);   // 开头的 > 行 = 引用
    h += q && q[0].length < body.length
      ? `<div class="u">${ut}<div class="uq">${esc(q[1].replace(/^> ?/gm, '').trim())}</div>${esc(body.slice(q[0].length))}${fh}</div>`
      : `<div class="u">${ut}${esc(body)}${fh}</div>`;
  }
  return h;
}

// ---- 整段会话 ----
const COMPACTED = '上下文已压缩';
export function renderBody(items: Item[], cut: boolean, ctx: Ctx): string {
  const mdr = chatMarkdown(ctx);
  // 跨天插一行日期（快照是死的，「今天 / 昨天」会过期，一律写日期；第一条也写）
  const days = new Map<number, string>(), yr = ctx.clk.ymd(ctx.at).slice(0, 5);
  let last: string | null = null;
  items.forEach((x, i) => {
    if (x.r !== 'u' || !x.ts) return;
    const d = ctx.clk.ymd(x.ts);   // 同一年写 12-11，跨年写 2025-12-11（和聊天页一样）
    if (d !== last) days.set(i, `<div class="tm">${d.startsWith(yr) ? d.slice(5) : d}</div>`);
    last = d;
  });
  const one = (x: Item): string => {
    if (x.r === 'u') return userHtml(x, ctx);
    if (x.r === 'a') return `<div class="a">${mdr.render(x.t || '')}</div>`;
    if (x.r === 'e') return `<div class="e">${sh(x.t)}</div>`;
    return `<div class="x"><span>${COMPACTED}</span></div>`;
  };
  const seg = (a: number, b: number) => { let s = ''; for (let i = a; i < b; i++) s += (days.get(i) ?? '') + one(items[i]); return s; };
  const early = cut ? '<div class="tm">更早的消息没有放进来</div>' : '';
  let k = -1;
  for (let i = items.length - 1; i >= 0; i--) if (items[i].r === 'x') { k = i; break; }
  if (k < 0) return early + seg(0, items.length);
  let j = k;
  const prev = items[k - 1];
  if (k > 0 && prev.r === 'u' && /^\/compact\b/.test(prev.t || '')) j = k - 1;
  const old = early + seg(0, j), line = `<span>${COMPACTED}</span>`;
  // 和聊天页一样：最后一次压缩之前的收在折痕里，点折痕展开。没有脚本，用一个藏起来的勾选框 + label（不在表单里，不发任何请求）
  const chevron = '<svg class="cv" width="14" height="14"><use href="#i-d"/></svg>';
  const fold = old
    ? `<input type="checkbox" id="fo" class="fo" hidden><div class="folded">${old}</div><label for="fo" class="x fold">${line}${chevron}</label>`
    : `<div class="x">${line}</div>`;
  return fold + seg(j, k) + seg(k + 1, items.length);
}

// ---- 点开的文件：覆盖层 ----
// 点开链接的 md / txt / csv / 图：就在分享页里盖一层看，不跳走。没有脚本，靠 :target（#f-…）开合，手机返回键也能收起。
// 文件里再链接的本机文件、嵌的本机图不跟着带出去，只留名字
export interface View { pv: string; sec: string }
export function viewOf(n: string, name: string, doc: { text: string; ext: string } | null): View {
  let h: string, pv = '';
  if (doc) {
    h = renderDoc(doc.text, doc.ext);
    pv = renderDoc(doc.text.split('\n').slice(0, 30).join('\n').slice(0, 1500), doc.ext).replace(/<\/?a\b[^>]*>/g, '');   // 卡片里露出的开头；外面已经是链接，里面的去掉
  } else h = `<img src="${n}" alt="" loading="lazy" decoding="async">`;
  const btn = (href: string, label: string, icon: string) =>
    `<a class="fb" href="${href}" aria-label="${label}"><svg width="20" height="20"><use href="#${icon}"/></svg></a>`;
  const sec = `<section class="fv" id="f-${n.slice(0, 40)}"><div class="bar">${btn('#_', '关闭', 'i-x')}<h2 class="ttl">${sh(name)}</h2>` +
    `${btn(n + '?dl', '下载', 'i-dl')}</div><div class="fc a">${h}</div></section>`;
  return { pv, sec };
}

// ---- 把占位符换成真的标签 ----
/** share.ts 拷文件的结果：本机路径 → 快照里的文件名（拷不了 = null）。名字都是 sha1 + 白名单后缀，可以直接放进属性 */
export interface Copied {
  imgs: Map<string, string | null>;
  files: Map<string, string | null>;
  views: Map<string, View | null>;
}
export function fillBody(body: string, ctx: Ctx, c: Copied): string {
  return body.replace(/\u0001([azci])(\d+)\u0001/g, (m, kind: string, i: string) => {
    if (kind === 'i') {
      const o = ctx.imgs[+i], f = o && c.imgs.get(o.p);
      return f ? `<a class="mi" href="${f}"><img class="mimg" src="${f}" alt="${esc(o.alt)}" loading="lazy" decoding="async"></a>` : mph(o ? o.name : '');
    }
    const p = ctx.files[+i], n = p ? c.files.get(p) ?? null : null, v = n ? c.views.get(n) ?? null : null;
    if (kind === 'a') return n ? `<a href="${v ? '#f-' + n.slice(0, 40) : n}">` : '';
    if (kind === 'z') return n ? '</a>' : '';
    const nm = esc(path.basename(p ?? ''));
    if (v && n) return `<a class="dc" href="#f-${n.slice(0, 40)}"><span class="dh">${nm}</span><span class="dp">${v.pv}</span></a>`;
    return `<div class="mph">${n ? `<a href="${n}">${nm}</a>` : nm}</div>`;
  });
}

// ---- 整张页 ----
// 地址栏颜色按后端；不在表里的用默认（和 share.css 里的配色一一对应）
const THEME_COLOR: Record<string, [light: string, dark: string]> = {
  codex: ['#f7f8fa', '#131519'],
  pi: ['#f8f8f7', '#161616'],
};
const DEFAULT_COLOR: [string, string] = ['#faf9f5', '#1f1e1c'];
// 页面里用到的四个图标（<use href="#i-…"> 引用）：路径、线宽
const ICONS: Record<string, [d: string, width: number]> = {
  'i-x': ['M6 6l12 12M18 6L6 18', 2],
  'i-dl': ['M12 4v11M7.5 10.8L12 15.2l4.5-4.4M5 20h14', 1.8],
  'i-d': ['M6 9l6 6 6-6', 2],
  'i-clip': ['M19.5 11.5l-7.4 7.4a4.6 4.6 0 0 1-6.5-6.5l7.6-7.6a3.1 3.1 0 0 1 4.4 4.4l-7.5 7.5a1.55 1.55 0 0 1-2.2-2.2l6.9-6.9', 1.8],
};
const SYMBOLS = Object.entries(ICONS).map(([id, [d, w]]) => {
  const stroke = `fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;
  return `<symbol id="${id}" viewBox="0 0 24 24"><path d="${d}" ${stroke}/></symbol>`;
}).join('');

export function renderPage(o: { title: string; body: string; backend: string; at: number; clk: Clock }): string {
  const t = sh(o.title) || '会话', [lc, dc] = THEME_COLOR[o.backend] ?? DEFAULT_COLOR;
  return `<!DOCTYPE html>
<html lang="zh"${themeAttr(o.backend)}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<meta name="theme-color" content="${lc}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${dc}" media="(prefers-color-scheme: dark)">
<title>${t}</title>
<style>
${PAGE_CSS}
</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">${SYMBOLS}</svg>
<header class="bar"><h1 class="ttl">${t}</h1><time datetime="${new Date(o.at).toISOString()}">${o.clk.ymd(o.at)} ${o.clk.hm(o.at)}</time></header>
<main id="msgs">
${o.body}
</main>
</body>
</html>
`;
}
