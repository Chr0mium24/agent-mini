// 会话单（手机）：点标题弹出。钉住的在最上面，下面补 当前 → 在跑 → 跑完没看 → 最近，共 6 行；点一行直接换，长按 = 钉住 / 取消。
// 也能从标题按住一路拖到某行、松手就换（跟选模型一样）
import { RM, S, isDesk } from './state.js';
import { $, $$, anim, buzz, esc, setHTML } from './util.js';
import { hasDraft } from './draft.js';
import { iconHTML } from './backends.js';
import { loadList, wsOf } from './list.js';
import { closeGrid } from './dial.js';
import { hideQuota } from './quota.js';
import { route } from './route.js';
import { closeShare } from './share.js';

export const SW = { open: false, ids: null, fresh: false, down: false, t: 0, held: false, hov: null };
const swPins = () => { try { const a = JSON.parse(localStorage.getItem('pins') || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
function swPick() {
  const all = (S.list && S.list.items) || [], by = new Map(all.map((x) => [x.id, x])), cur = S.cur && S.cur.id;
  const ids = swPins().filter((id) => by.has(id)), rest = all.filter((x) => (S.mix || x.b === S.bk) && !ids.includes(x.id));
  const rank = (x) => (x.id === cur ? 0 : x.r ? 1 : S.unread.has(x.id) ? 2 : 3);
  rest.sort((a, b) => rank(a) - rank(b));   // 稳定排序：同一档里保持列表的先后
  for (const x of rest) { if (ids.length >= 6 && x.id !== cur) break; ids.push(x.id); }
  return ids;
}
export function renderSw() {
  const by = new Map(((S.list && S.list.items) || []).map((x) => [x.id, x])), pins = swPins(), cur = S.cur && S.cur.id;
  setHTML($('#swc'), (SW.ids || []).filter((id) => by.has(id)).map((id) => {
    const x = by.get(id);
    return `<button class="swr${id === cur ? ' on' : ''}${id === SW.hov ? ' hov' : ''}" data-id="${id}">${S.mix ? `<span class="swi" data-b="${esc(x.b)}">${iconHTML(x.b)}</span>` : ''}<span class="s${x.r ? ' shim' : ''}">${esc(x.t)}</span>${hasDraft(id) ? '<svg class="dr" width="13" height="13"><use href="#i-pen"/></svg>' : ''}${S.unread.has(id) && !x.r ? '<i class="dot"></i>' : ''}<em class="wk">${esc(wsOf(x))}</em>${pins.includes(id) ? '<svg class="pn" width="15" height="15"><use href="#i-pin"/></svg>' : ''}</button>`;
  }).join('') || `<div class="empty">${S.list ? '还没有会话' : '…'}</div>`);
}
// 新列表到了：只在刚弹出后的第一次重排，之后只更新状态，免得行在手指底下挪位
export function swFresh() {
  if (!SW.open) return;
  if (!SW.fresh && !SW.down && !SW.hov) { SW.ids = swPick(); SW.fresh = true; }
  renderSw();
}
function openSw() {
  closeShare(true); closeGrid(true); hideQuota();
  const p = $('#swc');
  SW.open = true; SW.fresh = false; SW.down = false; SW.hov = null; SW.ids = swPick(); renderSw();
  p.getAnimations().forEach((a) => a.cancel()); p.hidden = false; p.scrollTop = 0;
  anim(p, [{ opacity: 0, transform: 'translateY(-8px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.3,1)' });
  loadList();
}
export function closeSw(now) {
  if (!SW.open) return; SW.open = false; SW.hov = null; clearTimeout(SW.t);
  const p = $('#swc');
  if (now || RM) { p.getAnimations().forEach((a) => a.cancel()); p.hidden = true; return; }
  p.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }], { duration: 120, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => { if (!SW.open) { p.hidden = true; p.getAnimations().forEach((a) => a.cancel()); } }, () => {});
}
function swPin(id) {
  const a = swPins(), i = a.indexOf(id); if (i < 0) a.push(id); else a.splice(i, 1);
  try { localStorage.setItem('pins', JSON.stringify(a)); } catch {}
  buzz(12); renderSw();
}
function swGo(id) {
  if (S.cur && S.cur.id === id) return closeSw();
  // 换掉当前这条历史记录：按返回还是直接回列表
  history.replaceState(null, '', '#/s/' + id); route(); loadList();
}

export function initSwitcher() {
  {
    // 按下就弹；没拖就松手 = 留着给人点（本来开着就收起），拖出去再松手 = 换到手指下那行，不在行上就收起
    const t = $('#chat .ttl'); let d = null;
    const hov = (id) => {
      if (id === SW.hov) return; SW.hov = id; if (id) buzz(7);
      $$('.swr', $('#swc')).forEach((r) => r.classList.toggle('hov', r.dataset.id === id));
    };
    t.addEventListener('pointerdown', (e) => {
      if (isDesk() || e.button || d) return;
      d = { id: e.pointerId, x: e.clientX, y: e.clientY, was: SW.open, drag: false };
      try { t.setPointerCapture(e.pointerId); } catch {}
      if (!SW.open) openSw();
    });
    t.addEventListener('pointermove', (e) => {
      if (!d || e.pointerId !== d.id || !SW.open) return;
      if (!d.drag && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) d.drag = true;
      if (!d.drag) return;
      const el = document.elementFromPoint(e.clientX, e.clientY), r = el && el.closest('.swr');
      hov(r ? r.dataset.id : null);
    });
    t.addEventListener('pointerup', (e) => {
      if (!d || e.pointerId !== d.id) return;
      const o = d, id = SW.hov; d = null;
      if (!SW.open) return;
      if (id) return swGo(id);
      const b = t.getBoundingClientRect(), on = e.clientY <= b.bottom && e.clientX >= b.left && e.clientX <= b.right;
      if (o.was || !on) closeSw();
    });
    t.addEventListener('pointercancel', (e) => { if (d && e.pointerId === d.id) { d = null; closeSw(); } });
    t.addEventListener('contextmenu', (e) => { if (!isDesk()) e.preventDefault(); });
  }
  {
    const p = $('#swc'); let sx = 0, sy = 0;
    const off = () => { clearTimeout(SW.t); SW.down = false; };
    p.addEventListener('pointerdown', (e) => {
      const r = e.target.closest('.swr'); SW.held = false; if (!r || e.button) return;
      SW.down = true; sx = e.clientX; sy = e.clientY; clearTimeout(SW.t);
      SW.t = setTimeout(() => { SW.held = true; swPin(r.dataset.id); }, 420);
    });
    p.addEventListener('pointermove', (e) => { if (SW.down && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) off(); });
    p.addEventListener('pointerup', off); p.addEventListener('pointercancel', off);
    p.addEventListener('contextmenu', (e) => e.preventDefault());
    p.addEventListener('click', (e) => {
      const r = e.target.closest('.swr'); if (!r) return;
      if (SW.held) { SW.held = false; return; }   // 长按钉住之后松手的那一下
      swGo(r.dataset.id);
    });
  }
  document.addEventListener('pointerdown', (e) => { if (SW.open && !e.target.closest('#swc') && !e.target.closest('#chat .ttl')) closeSw(); });
}
