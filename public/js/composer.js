// 输入区：输入框长高、底边 = 已用上下文、发送键状态、Enter 发送
import { CTX_FULL, KB, S } from './state.js';
import { $, nearEnd, toEnd } from './util.js';
import { capsOf } from './backends.js';
import { GR, chipShow } from './dial.js';
import { edgeOpts } from './opts.js';
import { outOf } from './outbox.js';
import { queueText, sendText, stop } from './send.js';
import { renderRing } from './quota.js';
import { saveDraft } from './draft.js';

// 能不能压缩：后端认 /compact（caps.compact）、上下文到 80%、没在跑、没有等着发的、框里是空的
function canCompact() {
  const c = S.cur, p = ctxPct();
  return !!c && !!c.id && !c.running && !c.ext && capsOf(c.b).compact && p != null && p >= 80 && !$('#inp').value.trim() && !S.att.length && !outOf(c).length;
}
export function renderInput() {
  const cur = S.cur; if (!cur) return;
  const btn = $('#sendBtn');
  const has = !!($('#inp').value.trim() || S.att.length);
  const can = has && !cur.ext && (!cur.running || !!cur.id), left = canCompact();   // 附件没传完也能点：先挂着，传完自动发
  const stopKey = !!cur.running && !has;
  btn.classList.toggle('run', stopKey);
  btn.classList.toggle('left', left);
  btn.classList.toggle('off', !stopKey && !can && !left);
  btn.setAttribute('aria-label', stopKey ? '停止' : left ? '压缩' : cur.running ? '排队' : '发送');
  optsAway();
  if (!GR.hov) chipShow(cur.sel, false);
  setCtx(ctxPct());
  renderRing();
  fitInput();
}
// 建议只在框空着的时候露出来；新会话那行是选文件夹，不算建议，一直在
function optsAway() {
  const box = $('#opts'), away = !!($('#inp').value.trim() || S.att.length) && !(box.dataset.k || '').startsWith('f\u0001');
  if (box.classList.contains('away') === away) return;
  const atEnd = nearEnd(); box.classList.toggle('away', away);
  if (!away) edgeOpts();
  if (atEnd && !$('#chat').hidden) toEnd();
}

// 多行输入框跟着内容长高（最高四成屏）：用一个看不见的同款 textarea 量高度，免得来回改高度让整页滚动跳。
// 永远先按「一行」的窄宽度量，放不下才换成 .tall，免得在两种排法之间来回跳
let fitV = null, fitM = null;
export function fitInput(force) {
  const t = $('#inp'), f = $('#form'), W = f.clientWidth, key = S.att.length + '\u0001' + t.value; if (!W || (!force && key === fitV)) return;   // 聊天页还藏着时量不出宽度，等显示了再量
  fitV = key;
  if (!fitM) { fitM = document.createElement('textarea'); fitM.className = 'tam'; fitM.rows = 1; fitM.tabIndex = -1; fitM.setAttribute('aria-hidden', 'true'); f.appendChild(fitM); }
  const lines = (w) => { fitM.style.width = w + 'px'; return fitM.scrollHeight; };
  fitM.value = t.value || ' ';
  const atEnd = nearEnd(), tall = S.att.length > 0 || lines(W - 96) > 30;   // 96 = 两个键 + 左右边距
  const full = tall ? lines(W - 30) + 16 : 46, h = Math.max(tall ? 38 : 46, Math.min(Math.round(Math.min(innerHeight, window.visualViewport ? visualViewport.height : innerHeight) * 0.4), full));
  if (t.style.height === h + 'px' && f.classList.contains('tall') === tall) return;
  f.classList.toggle('tall', tall); edgeTray();
  t.style.height = h + 'px'; t.style.overflowY = full > h ? 'auto' : 'hidden';
  if (atEnd && !$('#chat').hidden) toEnd();
}
// 附件多得放不下 → 右缘渐隐
export function edgeTray() { const t = $('#tray'); t.classList.toggle('tail', t.scrollLeft + t.clientWidth < t.scrollWidth - 2); }

export function ctxPct() { const c = S.cur && S.cur.ctx; if (!c || c.used == null) return null; return c.used / Math.min(c.win || CTX_FULL, CTX_FULL) * 100; }
const CTXS = { w: null };
export const resetCtx = () => { CTXS.w = null; };
export function setCtx(pct, drain) {
  const el = $('#ctx');
  el.classList.toggle('none', pct == null); el.classList.toggle('hi', pct != null && pct >= 80);
  if (pct == null) { CTXS.w = null; return; }
  const to = Math.max(1, Math.min(100, pct));
  if (CTXS.w != null && Math.abs(to - CTXS.w) < 0.2) return;
  el.classList.toggle('cut', CTXS.w == null); el.classList.toggle('drain', !!drain);   // 刚打开会话：直接到位，不从上一个会话的长度滑过来
  CTXS.w = to; $('path', el).style.strokeDasharray = to + ' 200';
}

export function initComposer() {
  $('#tray').addEventListener('scroll', edgeTray, { passive: true });
  $('#form').addEventListener('click', (e) => { if (e.target === e.currentTarget || e.target.id === 'tray') $('#inp').focus(); });   // 点框里的空白 = 点输入框
  addEventListener('resize', () => fitInput(true));
  // 底边进度：路径跟着框宽走，长度按百分比
  new ResizeObserver(() => {
    const W = $('#form').offsetWidth, r = 23.5, k = r * Math.SQRT1_2; if (!W) return;
    $('#ctx path').setAttribute('d', `M${24 - k} ${k}A${r} ${r} 0 0 0 24 ${r}H${W - 24}A${r} ${r} 0 0 0 ${W - 24 + k} ${k}`);
  }).observe($('#form'));
  $('#inp').addEventListener('input', () => { renderInput(); saveDraft(); });
  // 电脑：Enter 发送，Shift+Enter 换行；输入法选字时的 Enter 不算（Safari 选完字 isComposing 已是 false，只能看 229）；
  // 空着按 Enter 什么也不做（不会误按成停止）。空着按 ↑ = 拿回上一条自己发的
  // 手机：键盘上的「发送」= 发送（keydown 可能被输入法吃掉，用 beforeinput 兜底），字多了自动折行长高
  let composing = false;
  const inp = $('#inp');
  if (!KB) inp.addEventListener('beforeinput', (e) => {
    if (!/^insert(LineBreak|Paragraph)$/.test(e.inputType) && !(e.inputType === 'insertText' && e.data === '\n')) return;
    if (!e.cancelable) return;
    e.preventDefault();
    if (inp.value.trim() || S.att.length) $('#form').requestSubmit();
  });
  inp.addEventListener('compositionstart', () => { composing = true; });
  inp.addEventListener('compositionend', () => { setTimeout(() => { composing = false; }, 0); });
  inp.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || composing) return;
    if (e.key === 'Enter' && (!KB || (!e.shiftKey && !e.altKey))) {
      e.preventDefault();
      if (inp.value.trim() || S.att.length) $('#form').requestSubmit();
      return;
    }
    if (e.key === 'ArrowUp' && !inp.value && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && S.cur) {
      const all = S.cur.items.concat(S.cur.pending.map((p) => ({ r: 'u', t: p.t })));
      const last = [...all].reverse().find((x) => x.r === 'u' && x.t && !/^\/compact\b/.test(x.t));
      if (!last) return;
      e.preventDefault(); inp.value = last.t; renderInput(); saveDraft();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  });
  $('#form').onsubmit = (e) => {
    e.preventDefault();
    if (canCompact()) { if (e.submitter === $('#sendBtn')) sendText('/compact'); return; }
    if (S.cur && S.cur.running) return $('#inp').value.trim() || S.att.length ? queueText() : stop();
    sendText($('#inp').value, true);
  };
}
