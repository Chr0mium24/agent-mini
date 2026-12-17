// 「正在干什么」：后端只给 StatusKey（think / write / shell …），中文文字和图标由这里决定。
// remote 不是后端给的：会话文件正被别的程序写着（电脑上正在跑），页面自己标。
import { RM, S } from './state.js';
import { $, anim, esc, fmtTok, nearEnd } from './util.js';
import { renderChat } from './chat.js';

// 状态小图标（动画在 css/chat.css 的 .g ...）
const G = {
  think: '<svg viewBox="0 0 20 20" class="g"><circle class="t1" cx="4.5" cy="10" r="1.9" fill="currentColor"/><circle class="t2" cx="10" cy="10" r="1.9" fill="currentColor"/><circle class="t3" cx="15.5" cy="10" r="1.9" fill="currentColor"/></svg>',
  pen: '<svg viewBox="0 0 20 20" class="g"><path class="draw" pathLength="1" d="M2.5 14.5c2-3.2 3.6-3.2 4.6-1.1s2.5 2.1 4-1.1 3.1-3.1 6.4-1.3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M3 17.5h14" stroke="currentColor" stroke-width="1.2" opacity=".35" stroke-linecap="round"/></svg>',
  term: '<svg viewBox="0 0 20 20" class="g"><rect x="2" y="3.5" width="16" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.5 8l2.5 2-2.5 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><rect class="blink" x="9.5" y="11.2" width="4.5" height="1.6" rx=".8" fill="currentColor"/></svg>',
  read: '<svg viewBox="0 0 20 20" class="g"><path d="M5 2.5h7l3.5 3.5v11.5H5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><g stroke="currentColor" stroke-width="1.3" stroke-linecap="round" opacity=".45"><path d="M7.5 8.5h5M7.5 11h5M7.5 13.5h3.5"/></g><rect class="scan" x="6.5" y="7.4" width="7" height="2.2" rx="1.1" fill="currentColor" opacity=".35"/></svg>',
  edit: '<svg viewBox="0 0 20 20" class="g"><path d="M5 2.5h7l3.5 3.5v11.5H5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path class="draw" pathLength="1" d="M7.2 12.6c1-1.7 1.8-1.7 2.3-.5s1.3 1.1 2.1-.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  search: '<svg viewBox="0 0 20 20" class="g"><g stroke="currentColor" stroke-width="1.2" opacity=".35" stroke-linecap="round"><path d="M2 5.5h16M2 10h16M2 14.5h12"/></g><g class="sweep"><circle cx="8" cy="9" r="3.6" style="fill:var(--bg)" stroke="currentColor" stroke-width="1.6"/><path d="M10.7 11.7l2.6 2.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></g></svg>',
  web: '<svg viewBox="0 0 20 20" class="g"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 10h14" stroke="currentColor" stroke-width="1.3"/><ellipse class="spin3d" cx="10" cy="10" rx="3.3" ry="7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  sub: '<svg viewBox="0 0 20 20" class="g"><circle cx="10" cy="10" r="2.6" fill="currentColor"/><circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".35"/><g class="orbit"><circle cx="16.5" cy="10" r="1.8" fill="currentColor"/></g></svg>',
  squeeze: '<svg viewBox="0 0 20 20" class="g"><path d="M3 10h14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" opacity=".5"/><path class="sqa" d="M6.5 2.5L10 6l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path class="sqb" d="M6.5 17.5L10 14l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  remote: '<svg viewBox="0 0 20 20" class="g"><rect x="2.5" y="3.5" width="15" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 17h6M10 13.5V17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle class="pulse" cx="10" cy="8.5" r="2" fill="currentColor"/></svg>',
};
// key → [文字, 图标]。认不得的 key（比如后端比页面新）当「工作中」
const STATUS = {
  think: ['思考中', 'think'], write: ['写回复中', 'pen'], shell: ['跑命令中', 'term'], read: ['看文件中', 'read'], edit: ['改文件中', 'edit'],
  search: ['搜索中', 'search'], web: ['查网页中', 'web'], sub: ['子任务中', 'sub'], compact: ['压缩中', 'squeeze'], work: ['工作中', 'think'],
  remote: ['电脑上正在跑', 'remote'],
};
const st = (k) => STATUS[k] || STATUS.work;
export const glyphKey = (k) => st(k)[1];

export const CHECK = '<svg class="ck" viewBox="0 0 20 20"><path pathLength="1" d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="stroke-dasharray:1;stroke-dashoffset:1"/></svg>';
// 思考中后面跟这一轮估算的思考 token 数（CLI 报的），数字滚上去，证明还在干活
export const statusText = (k) => { const c = S.cur, t = st(k)[0]; return k === 'think' && c && c.tokShown > 0 ? `${t} · ${fmtTok(c.tokShown)} tokens` : t; };
let tokRaf = 0;
function paintTok() { const el = $('#stxt'), c = S.cur; if (el && c && c.running) el.textContent = statusText(c.status || 'think'); }
export function updateTok() {
  const c = S.cur; if (!c) return;
  cancelAnimationFrame(tokRaf);
  if (RM) { c.tokShown = c.tok; paintTok(); return; }
  const from = c.tokShown, to = c.tok, t0 = performance.now();
  const step = (now) => {
    if (S.cur !== c) return;
    const k = Math.min(1, (now - t0) / 600);
    c.tokShown = Math.round(from + (to - from) * (1 - (1 - k) ** 3)); paintTok();
    if (k < 1) tokRaf = requestAnimationFrame(step);
  };
  tokRaf = requestAnimationFrame(step);
}
export const statusHTML = (k) => `<div class="status" id="st" data-k="${glyphKey(k)}">${G[glyphKey(k)]}<span id="stxt">${esc(statusText(k))}</span><span class="sd" id="sdet">${esc((S.cur && S.cur.running && S.cur.sdet) || '')}</span></div>`;
export function setStatus(k) {
  const el = $('#st');
  if (!el || !S.cur || !S.cur.running) return renderChat(nearEnd());
  $('#stxt').textContent = statusText(k);
  const sd = $('#sdet'); if (sd) { const v = S.cur.sdet || ''; if (sd.textContent !== v) { sd.textContent = v; sd.title = v; } }
  const g = glyphKey(k);
  if (el.dataset.k === g) return;
  el.dataset.k = g; el.firstElementChild.remove(); el.insertAdjacentHTML('afterbegin', G[g]);
  anim(el.firstElementChild, [{ opacity: 0, transform: 'scale(.4) rotate(-30deg)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.3,1.6,.5,1)' });
}
