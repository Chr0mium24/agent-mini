// 左上角后端切换键：只有 1 个后端时隐藏；2 个像翻硬币；3 个以上每点一次换到下一个。
// 键是个两面的硬币（.bf 正面 / .bb 背面）。始终是「看得见的那面 = 当前后端，看不见的那面 = 下一个后端」，
// 所以点一下往同一个方向翻半圈，翻过去就是下一个的图标；翻完（看不见的那面换成再下一个）见 settle()
// 配了 3 个后端时长按弹出固定的扇形菜单（.fan）：手指拖到哪个后端上松手就切到哪个，没配置的后端不会出现
import { RM, S, isDesk, listShown, lsJSON } from './state.js';
import { $, anim, buzz, esc } from './util.js';
import { BN, applyTheme, bkName, hasBk, iconHTML, nextBk, selFor, syncThemeColor } from './backends.js';
import { GR } from './dial.js';
import { renderInput } from './composer.js';
import { renderRing } from './quota.js';
import { loadList, renderList } from './list.js';
import { route } from './route.js';

const faceOf = (n) => $(((n % 2) + 2) % 2 ? '.bb' : '.bf', $('#bkBtn'));
function setFace(el, id) { if (el.dataset.b === id) return; el.dataset.b = id; el.innerHTML = iconHTML(id); }
let settleT = 0;
// 看不见的那面放下一个后端的图标（翻的过程中那面还看得见，所以等翻完再换）
function settle() {
  clearTimeout(settleT); settleT = 0;
  setFace(faceOf(S.turns + 1), nextBk());
  $('#bkBtn').setAttribute('aria-label', '切换到 ' + bkName(nextBk()));
}
// 图标每次都往同一个方向翻半圈（像翻硬币），不来回摆
function setTurn(n, instant) {
  const br = $('#bkBtn'), bc = $('.bc', br);
  if (instant) br.classList.add('nt');
  bc.style.transform = `rotateY(${n * 180}deg)`;
  if (instant) { bc.offsetWidth; br.classList.remove('nt'); }
}
// 让按钮停在当前后端上：看得见的那面已经是它就不翻；不是就把它放到看不见的那面再翻过去
function showBk(instant) {
  if (!S.bk) return;
  settle();   // 上一次翻到一半又来一次：先把「看不见的那面 = 下一个」摆好
  if (faceOf(S.turns).dataset.b !== S.bk) {
    setFace(faceOf(S.turns + 1), S.bk);
    setTurn(++S.turns, instant);
    if (instant) settle(); else settleT = setTimeout(settle, 700);
  }
}

export function applyBk() {
  applyTheme();
  GR.n = 0;
  GR.shown = null;
  showBk(false);
}
export function setBk(b, keepCur) {
  if (!hasBk(b)) b = S.backends[0] && S.backends[0].id;
  if (!b || b === S.bk) return;
  S.bk = b; try { localStorage.setItem('bk', b); } catch {}
  S.showAll = {}; S.kb = null;
  S.collapsed = lsJSON('collapsed:' + b, {});
  applyBk();
  const cur = S.cur;
  if (cur && !keepCur) {
    if (!cur.id) { cur.b = b; cur.sel = selFor(null); renderInput(); }          // 还没发的新会话：跟着换
    else if (isDesk()) { history.pushState(null, '', '#/n/~'); route(); }     // 电脑版开着另一边的会话：右边换成新会话
  }
  if (S.list && listShown()) renderList();
  if ($('#chat').hidden) document.title = BN();
  renderRing();
}
function switchBk(to) {
  if (S.vtDone && !S.swapping) return;   // 页面过渡中再点不理；切换动画放到一半再点 = 掐掉它、马上切到下一个
  if (S.swapT) { try { S.swapT.skipTransition(); } catch {} }
  const nb = typeof to === 'string' && hasBk(to) ? to : nextBk();
  if (nb === S.bk) return;
  // 在 View Transition 的回调里同步换完、不等网络：圆形里铺开的就是新配色 + 新列表（列表本来就含所有后端，按 b 过滤）
  const flip = () => { setBk(nb); $('#groups').scrollTop = 0; };
  buzz(10);
  if (RM || !document.startViewTransition) { flip(); loadList(); return; }
  // 切换时整页新配色从图标处圆形铺开；图标单独一层，翻面不被圆形裁掉（css/list.css 的 html.bswap）
  const r = $('#bkBtn').getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  const R = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)));
  const root = document.documentElement;
  S.swapping = true; root.classList.add('bswap');
  const t = S.swapT = document.startViewTransition(flip);
  t.ready.then(() => root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${R}px at ${x}px ${y}px)`] },
    { duration: 560, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' }), () => {});
  // loadList() 会等 S.vtDone：过渡没放完不重绘。切换中有别的过渡把这次打断时，别把人家的 vtDone 清掉
  const done = t.finished.catch(() => {}).then(() => { if (S.swapT === t) { root.classList.remove('bswap'); S.swapping = false; S.swapT = null; } if (S.vtDone === done) S.vtDone = null; });
  S.vtDone = done;
  loadList();
}

// ---------- 长按扇形菜单 ----------
// 3 个后端各占一个固定位置（角度从水平向右往下量）；扇形只在 3 个后端都配置了的时候弹
const FAN_A = [14, 45, 76];
const FAN_R = 84, FAN_R0 = 26, FAN_R1 = 112, FAN_A0 = -8, FAN_A1 = 98, FAN_ITEM = 46, FAN_HOLD = 240;
const FAN = { open: false, idx: -1, cx: 0, cy: 0 };
function fanPos(rad, deg) {
  const a = deg * Math.PI / 180;
  return [FAN.cx + rad * Math.cos(a), FAN.cy + rad * Math.sin(a)];
}
function fanBuild() {
  const el = $('#fan'), r = $('#bkBtn').getBoundingClientRect();
  FAN.cx = r.left + r.width / 2; FAN.cy = r.top + r.height / 2;
  const f = (n) => n.toFixed(1);
  const p0 = fanPos(FAN_R0, FAN_A0), p1 = fanPos(FAN_R0, FAN_A1), q0 = fanPos(FAN_R1, FAN_A0), q1 = fanPos(FAN_R1, FAN_A1);
  let h = `<svg class="fsv" aria-hidden="true"><path class="fw" d="M${f(p0[0])} ${f(p0[1])}A${FAN_R0} ${FAN_R0} 0 0 1 ${f(p1[0])} ${f(p1[1])}L${f(q1[0])} ${f(q1[1])}A${FAN_R1} ${FAN_R1} 0 0 0 ${f(q0[0])} ${f(q0[1])}Z"/></svg>`;
  S.backends.forEach((b, i) => {
    const [x, y] = fanPos(FAN_R, FAN_A[i]);
    h += `<div class="fi${b.id === S.bk ? ' cur' : ''}" data-b="${esc(b.id)}" style="left:${f(x - FAN_ITEM / 2)}px;top:${f(y - FAN_ITEM / 2)}px">${iconHTML(b.id)}</div>`;
  });
  el.innerHTML = h;
  const svg = el.querySelector('.fsv'); if (svg) svg.style.transformOrigin = `${f(FAN.cx)}px ${f(FAN.cy)}px`;
}
// 手指在哪一个扇区里（按角度分，半径内都算）；不在扇形里返回 -1
function fanAt(x, y) {
  const dx = x - FAN.cx, dy = y - FAN.cy, r = Math.hypot(dx, dy);
  if (r < FAN_R0 || r > FAN_R + FAN_ITEM / 2 + 8) return -1;
  const a = Math.atan2(dy, dx) * 180 / Math.PI;
  if (a < FAN_A0 || a > FAN_A1) return -1;
  let best = -1, bd = 1e9;
  for (let i = 0; i < Math.min(S.backends.length, FAN_A.length); i++) { const d = Math.abs(a - FAN_A[i]); if (d < bd) { bd = d; best = i; } }
  return best;
}
function fanHover(e) {
  const i = fanAt(e.clientX, e.clientY);
  if (i === FAN.idx) return;
  FAN.idx = i;
  for (const [n, el] of [...$('#fan').querySelectorAll('.fi')].entries()) el.classList.toggle('on', n === i);
  if (i >= 0) buzz(7);
}
function fanOpen(e) {
  if (FAN.open || S.backends.length !== 3) return;
  FAN.open = true; FAN.idx = -1;
  const el = $('#fan');
  fanBuild();
  el.hidden = false;
  $('#bkBtn').classList.add('fanon');
  buzz(10);
  if (!RM) {
    anim(el.querySelector('.fsv'), [{ transform: 'scale(.2)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 190, easing: 'cubic-bezier(.25,1.25,.5,1)' });
    for (const [i, x] of [...el.querySelectorAll('.fi')].entries()) anim(x, [{ transform: 'scale(.25)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 190, delay: i * 26, easing: 'cubic-bezier(.25,1.25,.5,1)', fill: 'backwards' });
  }
  fanHover(e);
}
// 关掉扇形；选了后端（id）就切过去。选了立刻收起（切换动画从图标铺开时不该还看得见扇形），没选才缩回去
function fanClose(id) {
  if (!FAN.open) return;
  FAN.open = false;
  const el = $('#fan');
  $('#bkBtn').classList.remove('fanon');
  const hide = () => { if (!FAN.open) { el.hidden = true; el.innerHTML = ''; } };
  if (id) { hide(); if (id !== S.bk) switchBk(id); return; }
  if (RM) { hide(); return; }
  const a = anim(el.querySelector('.fsv'), [{ transform: 'none', opacity: 1 }, { transform: 'scale(.2)', opacity: 0 }], { duration: 130, easing: 'ease-in' });
  for (const x of el.querySelectorAll('.fi')) anim(x, [{ transform: 'none', opacity: 1 }, { transform: 'scale(.4)', opacity: 0 }], { duration: 120, easing: 'ease-in' });
  if (a) a.finished.then(hide, hide); else hide();
  setTimeout(hide, 170);   // 动画被取消 / 没跑时也保证收起来
}

export function initBkSwitch() {
  const btn = $('#bkBtn');
  btn.hidden = S.backends.length < 2;
  btn.onclick = () => switchBk();
  setTurn(S.turns, true);
  if (S.bk) setFace(faceOf(0), S.bk);
  showBk(true);
  applyTheme();

  // 长按弹扇形（只有 3 个后端都配置了才有）；短按照旧换下一个。弹过扇形的那一下松手不算点击
  let holdT = 0, pid = null, sx = 0, sy = 0, lpFired = false;
  const stopHold = () => { clearTimeout(holdT); holdT = 0; btn.classList.remove('press'); };
  const endGesture = () => { stopHold(); pid = null; };
  btn.addEventListener('pointerdown', (e) => {
    if (e.button || S.backends.length !== 3 || FAN.open || pid !== null) return;
    lpFired = false; pid = e.pointerId; sx = e.clientX; sy = e.clientY;
    try { btn.setPointerCapture(e.pointerId); } catch {}
    btn.classList.add('press');
    holdT = setTimeout(() => {
      holdT = 0; btn.classList.remove('press');
      if (pid !== e.pointerId) return;
      lpFired = true;
      fanOpen(e);
    }, FAN_HOLD);
  });
  btn.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pid) return;
    if (FAN.open) { fanHover(e); return; }
    if (Math.hypot(e.clientX - sx, e.clientY - sy) > 9) stopHold();   // 动了就不算长按
  });
  btn.addEventListener('pointerup', (e) => {
    if (e.pointerId !== pid) return;
    if (FAN.open) {
      fanHover(e);
      const b = FAN.idx >= 0 && S.backends[FAN.idx] ? S.backends[FAN.idx].id : null;
      endGesture();
      fanClose(b);
      return;
    }
    endGesture();
  });
  btn.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== pid) return;
    const was = FAN.open;
    endGesture();
    if (was) fanClose(null);
  });
  // 弹过扇形：松手后的 click 不算（和额度卡片、分享键同一个办法）
  btn.addEventListener('click', (e) => {
    if (lpFired && e.detail) { e.preventDefault(); e.stopImmediatePropagation(); }
    lpFired = false;
  }, true);
  btn.addEventListener('contextmenu', (e) => { if (S.backends.length === 3) e.preventDefault(); });
  // 系统明暗换了：顶栏颜色跟着当前配色重取
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);
}
