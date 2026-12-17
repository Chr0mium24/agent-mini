// 小工具：选择器、格式化、复制、动画。只依赖 state.js 和 markdown.js
import { esc } from './markdown.js';
import { RM, S } from './state.js';
export { esc };

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const tilde = (p) => String(p || '').replace(/^\/(Users|home)\/[^/]+(?=\/|$)/, '~');
export const shortPath = (p) => { const t = tilde(p), s = t.split('/'); return t.length > 42 && s.length > 3 ? '…/' + s.slice(-2).join('/') : t; };
export const buzz = (p) => { try { if (navigator.vibrate && !document.hidden) navigator.vibrate(p); } catch {} };
export const anim = (el, kf, o) => (RM || !el ? null : el.animate(kf, o));
export const nextSeq = () => ++S.seq;
export const newCid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
// 内容没变就不重绘（流光等动画不会每 15 秒被打断）
export function setHTML(el, h) { if (el._h === h) return; el._h = h; el.innerHTML = h; }
export const strHash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

// 复制：http 页面（非安全来源）没有 navigator.clipboard，退回 execCommand
export async function copyText(t) {
  try { if (navigator.clipboard && isSecureContext) { await navigator.clipboard.writeText(t); return true; } } catch {}
  const a = document.activeElement, ta = document.createElement('textarea');
  // 借选区复制完还回去，免得冲掉正在选的字和「引用」。焦点在输入框里时不碰：a.focus() 会还它自己的光标
  const sel = getSelection(), rs = [];
  if (!sel.isCollapsed && !(a && /^(INPUT|TEXTAREA)$/.test(a.tagName))) for (let i = 0; i < sel.rangeCount; i++) rs.push(sel.getRangeAt(i).cloneRange());
  ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, t.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove(); if (a && a.focus) a.focus({ preventScroll: true });
  if (rs.length) { sel.removeAllRanges(); rs.forEach((r) => sel.addRange(r)); }
  return ok;
}
export function flashOk(btn, ok) {
  if (!ok) return; const u = $('use', btn); if (!u) return;
  if (!btn._h) btn._h = u.getAttribute('href');
  btn.classList.add('ok'); u.setAttribute('href', '#i-ok'); clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.classList.remove('ok'); u.setAttribute('href', btn._h); }, 1300);
}

// ---------- 时间 ----------
const p2 = (x) => String(x).padStart(2, '0');
export function fmtTime(ms) {
  const d = new Date(ms), n = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = (day(n) - day(d)) / 864e5;
  if (diff === 0) return p2(d.getHours()) + ':' + p2(d.getMinutes());
  if (diff === 1) return '昨天';
  if (d.getFullYear() === n.getFullYear()) return p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
}
// 自己的每条消息左边写 14:05；跨天的地方中间插一行日期（今天 / 昨天 / 12-11）。整段都在今天就不插
export const hhmm = (ms) => { const d = new Date(ms); return p2(d.getHours()) + ':' + p2(d.getMinutes()); };
const dayLabel = (ms) => { const t = fmtTime(ms); return t.includes(':') ? '今天' : t; };
export function daysFor(list) {
  const out = new Map(), today = new Date().toDateString(); let last = null;
  list.forEach((x, i) => {
    if (x.r !== 'u' || !x.ts) return;
    const d = new Date(x.ts).toDateString();
    if (last == null ? d !== today : d !== last) out.set(i, `<div class="tm">${dayLabel(x.ts)}</div>`);
    last = d;
  });
  return out;
}
// 这条回复用了多久，跟在工具栏后面
export const fmtDur = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分${s % 60 ? ` ${s % 60} 秒` : ''}` : `${Math.floor(s / 3600)} 小时${Math.floor(s % 3600 / 60) ? ` ${Math.floor(s % 3600 / 60)} 分` : ''}`; };
export const fmtTok = (n) => n < 1000 ? String(n) : (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'k';
export const fmtK = (n) => n >= 1e6 ? (n / 1e6).toFixed(n < 1e7 ? 1 : 0) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);
export function fmtReset(ms) {
  const d = new Date(ms), n = new Date();
  const t = p2(d.getHours()) + ':' + p2(d.getMinutes());
  if (d.toDateString() === n.toDateString()) return t;
  return (d.getMonth() + 1) + '-' + d.getDate() + ' ' + t;
}

// ---------- 聊天页是整页滚动（见 css/base.css #chat） ----------
export const SE = document.scrollingElement || document.documentElement;
export const toEnd = () => { SE.scrollTop = SE.scrollHeight; };
export const nearEnd = () => SE.scrollHeight - SE.scrollTop - SE.clientHeight < 90;
