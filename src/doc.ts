// 把 md / txt / csv 排成一张静态页：文件预览（文件端口的 /f/…?view）和分享页里「点开链接的文件」共用。
// 页面没有脚本、不加载外部资源；排版用 public/js/markdown.js（和聊天页是同一份）。
import fs from 'node:fs';
import os from 'node:os';
import { createMarkdown, esc } from '../public/js/markdown.js';
import type { DocOptions } from './contracts.ts';

// 样式在 share.css：一条规则一行，读进来去掉注释和换行就能内联
export const PAGE_CSS = fs.readFileSync(new URL('./share.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*/g, '');

/** 网上链接的 rel：不带 referrer、不给搜索引擎。没有 target：分享页的沙箱不许弹窗，文档页靠 <base target="_blank"> */
export const REL = 'rel="noopener noreferrer nofollow"';

// 正文里的控制字符：分享页拿 \u0001 当占位符，文件内容里的伪造不了（markdown.js 对 md 也是这么做的）
const CTRL = /[\0-\x08\x0b\x0c\x0e-\x1f]/g;
export const clean = (s: unknown): string => String(s ?? '').replace(CTRL, '');
/** 只留名字的占位框（本机文件不往外带时用） */
export const mph = (name: string): string => `<div class="mph">${esc(name)}</div>`;

/** 回复里写的本机路径 → 绝对路径：去掉 file://、?query、#hash，~ 换成 home。写的不是本机路径 → 原样返回（调用方再判断是不是以 / 开头） */
export function localPath(p: string): string {
  return p.replace(/^file:\/\//, '').replace(/[?#].*$/, '').replace(/^~(?=\/|$)/, os.homedir());
}

/**
 * 一份文件 → HTML 正文。md 按 Markdown 排，其余原样放进 <pre>。
 * 文件里再链接 / 嵌入的本机东西：链接只留文字；嵌的图有 imgUrl 就显示（文件预览页自己就是本机文件的出口），
 * 没有（分享页）就只留名字——别人的文件不跟着带出去；音视频、网页、别的文档卡片一律只留名字。
 */
export function renderDoc(text: string, ext: string, imgUrl?: (absPath: string) => string): string {
  if (ext !== 'md') return `<pre class="tx">${esc(clean(text))}</pre>`;
  return createMarkdown({
    heading: (n, t) => `<h4 class="h${n}">${t}</h4>`,   // 文档里 # 和 ## 要比聊天里的大
    media: (line, o) => {
      if (o.web) return `<div class="mph"><a href="${esc(o.src)}" ${REL}>${esc(o.name)}</a></div>`;
      if (o.kind === 'img' && imgUrl) return `<img src="${esc(imgUrl(localPath(o.src)))}" alt="" loading="lazy">`;
      return mph(o.name);
    },
  }).render(text);
}

const THEME_ID = /^[\w-]{1,32}$/;
/** <html> 上的后端配色属性；没有 / 写得不对 → 空（用默认配色）。CSS 里没有的后端 id 也是默认 */
export const themeAttr = (backend?: string): string => (backend && THEME_ID.test(backend) ? ` data-bk="${backend}"` : '');

/** 文件卡片 / 点开的文件：装在 iframe 里（右上角给 × 和下载留位置）的排好版的页面 */
export function docPage(o: DocOptions): string {
  const ext = o.ext.replace(/^\./, '').toLowerCase(), name = esc(clean(o.name));
  // 本机图走文件端口（/f/<路径>，和这张页面同源）；路径没经过 resolveFile 的把关就不会真给出去
  const body = renderDoc(o.text, ext, (p) => '/f' + p.split('/').map(encodeURIComponent).join('/'));
  return `<!DOCTYPE html><html lang="zh"${themeAttr(o.backend)}><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">' +
    `<base target="_blank"><title>${name}</title><style>${PAGE_CSS}.bar{padding-right:96px}</style></head>` +
    `<body><header class="bar"><h1 class="ttl">${name}</h1></header><main class="fc a">${body}</main></body></html>`;
}
