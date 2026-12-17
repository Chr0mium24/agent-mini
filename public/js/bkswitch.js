// 左上角后端切换键：只有 1 个后端时隐藏；2 个像翻硬币；3 个以上每点一次换到下一个。
// 键是个两面的硬币（.bf 正面 / .bb 背面）。始终是「看得见的那面 = 当前后端，看不见的那面 = 下一个后端」，
// 所以点一下往同一个方向翻半圈，翻过去就是下一个的图标；翻完（看不见的那面换成再下一个）见 settle()
import { RM, S, isDesk, listShown, lsJSON } from './state.js';
import { $, buzz } from './util.js';
import { BN, applyTheme, bkName, hasBk, iconSVG, nextBk, selFor, syncThemeColor } from './backends.js';
import { GR } from './dial.js';
import { renderInput } from './composer.js';
import { renderRing } from './quota.js';
import { loadList, renderList } from './list.js';
import { route } from './route.js';

const faceOf = (n) => $(((n % 2) + 2) % 2 ? '.bb' : '.bf', $('#bkBtn'));
function setFace(el, id) { if (el.dataset.b === id) return; el.dataset.b = id; el.innerHTML = iconSVG(id); }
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
function switchBk() {
  if (S.vtDone && !S.swapping) return;   // 页面过渡中再点不理；切换动画放到一半再点 = 掐掉它、马上切到下一个
  if (S.swapT) { try { S.swapT.skipTransition(); } catch {} }
  const nb = nextBk();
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

export function initBkSwitch() {
  const btn = $('#bkBtn');
  btn.hidden = S.backends.length < 2;
  btn.onclick = switchBk;
  setTurn(S.turns, true);
  if (S.bk) setFace(faceOf(0), S.bk);
  showBk(true);
  applyTheme();
  // 系统明暗换了：顶栏颜色跟着当前配色重取
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);
}
