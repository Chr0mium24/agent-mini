// 本机文件：回复里单独一行 ![](/绝对路径) → 图 / 音频 / 视频 / 网页预览 / 文件卡片；Markdown 排版的钩子也在这里
// 文件走另一个端口（另一个源），预览的网页碰不到聊天接口
import { BOOT, EASE, RM, S } from './state.js';
import { $$, anim, esc } from './util.js';
import { RE, createMarkdown } from './markdown.js';

// 服务器给了完整地址（有反代 / 隧道时）就用它，不然 = 当前主机名 + 文件端口
export const FBASE = String(BOOT.files || `${location.protocol}//${location.hostname}:${BOOT.filePort}`).replace(/\/$/, '');
export function fileURL(p) {
  if (/^https?:\/\//i.test(p)) return p;
  p = p.replace(/^file:\/\//, '');
  if (p === '~' || p.startsWith('~/')) p = '/~' + p.slice(1);
  if (!p.startsWith('/')) return null;
  const m = p.match(/^([^?#]*)(.*)$/);
  return FBASE + '/f' + m[1].split('/').map(encodeURIComponent).join('/') + m[2];
}

// 流式回复时只放占位：每 60ms 重绘一次，真放进去会一直重载
export const MD = { live: false };
const docIn = (url, name) => `<iframe src="${esc(url)}?view=${esc(S.bk)}" title="${esc(name)}" loading="lazy"></iframe>` +
  `<a class="hvo" href="${esc(url)}?dl" aria-label="下载"><svg width="16" height="16"><use href="#i-save"/></svg></a><button class="hvx" aria-label="关闭"><svg width="14" height="14"><use href="#i-x"/></svg></button>`;
// 句子里的 md 链接、自己发的 md 附件：点了临时铺一层，收起就扔
export function openDoc(url) {
  const el = document.createElement('div'); el.className = 'hv fs tmp';
  el.innerHTML = docIn(url, decodeURIComponent(url.split('/').pop()));
  el.addEventListener('click', (e) => { if (e.target.closest('.hvx')) hvClose(el); });
  document.body.appendChild(el);
  anim(el, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
}
// o：markdown.js 的 mediaOf() 结果 + url（本机文件换成文件端口上的地址）
function mediaHTML(o) {
  const u = esc(o.url);
  if (MD.live) return `<div class="mph">${esc(o.name)}</div>`;
  if (o.kind === 'doc') return `<div class="hvw doc"><div class="hv" data-u="${u}">${docIn(o.url, o.name)}</div></div>`;
  if (o.kind === 'img') return `<img class="mimg" src="${u}" alt="${esc(o.alt)}" loading="lazy" decoding="async">`;
  if (o.kind === 'aud') return `<audio class="maud" controls preload="metadata" src="${u}"></audio>`;
  if (o.kind === 'vid') return `<video class="mvid" controls playsinline preload="metadata" src="${u}${o.url.includes('#') ? '' : '#t=0.001'}"></video>`;
  return `<div class="hvw"><div class="hv" data-u="${u}"><iframe src="${u}" title="${esc(o.name)}" loading="lazy" allow="autoplay; fullscreen; accelerometer; gyroscope; clipboard-write; microphone; camera"></iframe>` +
    `<a class="hvo" href="${u}" target="_blank" rel="noopener" aria-label="新标签打开"><svg width="15" height="15"><use href="#i-ext"/></svg></a>` +
    `<button class="hvx" aria-label="关闭"><svg width="14" height="14"><use href="#i-x"/></svg></button></div></div>`;
}
// 网页预览：平时是不能点的缩略窗（免得手指滑聊天时卡进去），点一下铺满全屏才能操作；× 收回
export function hvOpen(card) {
  if (card.classList.contains('fs')) return;
  const r = card.getBoundingClientRect();
  S.fsU = card.dataset.u; card.classList.add('fs');
  anim(card, [{ clipPath: `inset(${r.top}px ${innerWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px round 12px)` }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: 320, easing: EASE });
}
export function hvClose(card, now) {
  if (card && card.classList.contains('tmp')) {
    if (now || RM) return card.remove();
    const rm = () => card.remove(); card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }).finished.then(rm, rm); return;
  }
  S.fsU = null; if (!card) return;
  const done = () => { card.classList.remove('fs'); card.getAnimations().forEach((a) => a.cancel()); };
  if (now || RM || !card.isConnected) return done();
  const r = card.parentElement.getBoundingClientRect();
  card.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: `inset(${r.top}px ${innerWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px round 12px)` }], { duration: 280, easing: EASE, fill: 'forwards' })
    .finished.then(done, done);
}
export const closeTmpDocs = () => $$('.hv.tmp').forEach((e) => e.remove());

// ---------- Markdown：排版在 markdown.js（页面和服务器共用），这里只说本机文件怎么给 ----------
export const md = createMarkdown({
  // 句子里的链接：网上的地址原样；本机路径换成文件端口上的地址，认不得的（相对路径）只留文字
  link(t, href) {
    const u = /^https?:\/\//i.test(href) ? href : fileURL(href);
    return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>` : t;
  },
  media(line, info) {
    const url = fileURL(info.kind === 'doc' ? info.bare : info.src);
    return url ? mediaHTML({ ...info, url }) : null;
  },
  code: (t) => '<div class="cb"><pre><code>' + t + '</code></pre><button class="cp" aria-label="复制"><svg width="15" height="15"><use href="#i-copy"/></svg></button></div>',
});
export { RE };
