// 电脑版：侧栏宽度（拖右边缘，双击还原）、窗口在手机版 / 电脑版之间变宽变窄
import { DESK, KB, S, isDesk } from './state.js';
import { $ } from './util.js';
import { closeGrid } from './dial.js';
import { hideQuota, renderSide } from './quota.js';
import { fitInput } from './composer.js';
import { loadList, renderList } from './list.js';
import { renderOpts } from './opts.js';
import { editable } from './keys.js';
import { isChatHash, route } from './route.js';
import { updateToBot } from './chat.js';

let deskWait = false;
function onDesk() {
  const a = document.activeElement;
  if (!KB && editable(a)) { if (!deskWait) { deskWait = true; a.addEventListener('blur', () => { deskWait = false; setTimeout(onDesk, 300); }, { once: true }); } return; }
  const d = DESK.matches;
  if (d === isDesk()) return;
  document.documentElement.classList.toggle('desk', d);
  closeGrid(true); hideQuota();
  if (d) { if ($('#chat').hidden) route(); else { if (S.list) renderList(); else loadList(); renderSide(); } }
  else if (!isChatHash(location.hash)) route();   // 变窄时右边是那个自动开的新会话 → 回列表
  if (S.cur && !S.cur.id) renderOpts();
  fitInput(true); updateToBot();
}

export function initDesk() {
  document.documentElement.classList.toggle('desk', DESK.matches);
  { const w = +localStorage.getItem('side'); if (w) document.documentElement.style.setProperty('--side', w + 'px'); }
  DESK.addEventListener('change', onDesk);
  const h = $('#rsz'), root = document.documentElement;
  const set = (w) => { w = Math.round(Math.max(220, Math.min(Math.min(560, innerWidth - 480), w))); root.style.setProperty('--side', w + 'px'); return w; };
  h.addEventListener('pointerdown', (e) => {
    e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('on'); root.classList.add('rszing');
    const mv = (ev) => set(ev.clientX);
    const up = (ev) => { h.removeEventListener('pointermove', mv); h.classList.remove('on'); root.classList.remove('rszing'); localStorage.setItem('side', set(ev.clientX)); fitInput(true); };
    h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up, { once: true }); h.addEventListener('pointercancel', up, { once: true });
  });
  h.addEventListener('dblclick', () => { root.style.removeProperty('--side'); localStorage.removeItem('side'); fitInput(true); });
}
