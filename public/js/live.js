// 流式回复：新到的字像墨一样晕开。重渲染后按时间续上没放完的动画
import { RM, S } from './state.js';
import { $, nearEnd, toEnd } from './util.js';
import { MD, md } from './media.js';
import { renderChat } from './chat.js';

const INK_MS = 650;
export function inkRender(el, src) {
  const cur = S.cur;
  MD.live = true; try { el.innerHTML = md.render(src); } finally { MD.live = false; }
  if (RM || !cur) return;
  const now = performance.now(), len = el.textContent.length;
  const ink = cur.ink || (cur.ink = { len: 0, marks: [] });
  if (len > ink.len) ink.marks.push({ a: ink.len, b: len, t: now });
  ink.len = len;
  ink.marks = ink.marks.filter((m) => now - m.t < INK_MS);
  if (!ink.marks.length) return;
  const minA = ink.marks[0].a;
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const nodes = []; let off = 0, n;
  while ((n = tw.nextNode())) { const s = off; off += n.data.length; if (off > minA) nodes.push([n, s]); }
  for (const [node, s] of nodes) {
    const text = node.data; let cur2 = 0; const frag = document.createDocumentFragment();
    for (const m of ink.marks) {
      const a = Math.max(m.a - s, cur2), b = Math.min(m.b - s, text.length);
      if (b <= a) continue;
      if (a > cur2) frag.appendChild(document.createTextNode(text.slice(cur2, a)));
      const sp = document.createElement('span'); sp.className = 'ink'; sp.style.animationDelay = -(now - m.t) + 'ms'; sp.textContent = text.slice(a, b);
      frag.appendChild(sp); cur2 = b;
    }
    if (!cur2) continue;
    if (cur2 < text.length) frag.appendChild(document.createTextNode(text.slice(cur2)));
    node.parentNode.replaceChild(frag, node);
  }
}
let liveTimer = null;
export function scheduleLive() {
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null; const cur = S.cur; if (!cur) return;
    const atEnd = nearEnd(); const el = $('#live');
    if (el) inkRender(el, cur.live); else renderChat(false);
    if (atEnd) toEnd();
  }, 60);
}
