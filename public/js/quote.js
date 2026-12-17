// 引用：在消息里选中一段字 → 输入框上方浮出「引用」→ 点一下，这段字挂在输入框上面；发送时变成开头的 > 引用
import { EASE, S } from './state.js';
import { $, anim, buzz, esc } from './util.js';
import { saveDraft } from './draft.js';

const QMAX = 1500;
let qselText = '', qselT = 0;
function selInMsgs() {
  const s = getSelection(); if (!s || s.isCollapsed || !s.rangeCount) return '';
  if (!$('#msgs').contains(s.getRangeAt(0).commonAncestorContainer)) return '';
  return s.toString().replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function takeQuote() {
  const cur = S.cur, t = qselText; if (!cur || !t) return;
  cur.quote = t.length > QMAX ? t.slice(0, QMAX) + '…' : t;
  qselText = ''; clearTimeout(qselT); $('#qsel').hidden = true;
  getSelection().removeAllRanges();
  renderQuote(true); buzz(8);
  $('#inp').focus();
}
export function renderQuote(fresh) {
  const q = S.cur && S.cur.quote, bar = $('#qbar');
  bar.innerHTML = q ? `<span>${esc(q)}</span><button type="button" aria-label="取消引用"><svg width="12" height="12"><use href="#i-x"/></svg></button>` : '';
  if (q && fresh) anim(bar, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
  saveDraft();
}
// 发出去的字：引用的每行前面加 > ，空一行再接自己的话；斜杠命令不带引用（引用留着给下一条）
export function withQuote(cur, text) {
  if (!cur.quote || !text || text.startsWith('/')) return text;
  const q = cur.quote.split('\n').map((l) => '> ' + l).join('\n');
  cur.quote = null; renderQuote();
  return q + '\n\n' + text;
}
export function initQuote() {
  document.addEventListener('selectionchange', () => {
    if (!S.cur || $('#chat').hidden) return;
    const t = selInMsgs(), b = $('#qsel');
    clearTimeout(qselT);
    if (t) {
      qselText = t;
      if (b.hidden) { b.hidden = false; anim(b, [{ opacity: 0, transform: 'translate(-50%,6px)' }, { opacity: 1, transform: 'translate(-50%,0)' }], { duration: 180, easing: EASE }); }
    } else qselT = setTimeout(() => { b.hidden = true; qselText = ''; }, 350); // 晚一点藏：点按钮那一下选区可能先被清掉
  });
  const b = $('#qsel');
  b.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });   // 不让这一下把选区清掉、也不合成 click
  b.addEventListener('touchend', (e) => { e.preventDefault(); takeQuote(); });
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', takeQuote);
  $('#qbar').addEventListener('click', (e) => { if (e.target.closest('button') && S.cur) { S.cur.quote = null; renderQuote(); } });
}
