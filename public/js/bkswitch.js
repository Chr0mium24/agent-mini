// 左上角后端切换键：只有 1 个后端时隐藏；短按换到下一个（硬币翻半圈，2 个后端时来回翻）。
// 键是个两面的硬币（.bf 正面 / .bb 背面）。始终是「看得见的那面 = 当前后端，看不见的那面 = 下一个后端」，
// 所以点一下往同一个方向翻半圈，翻过去就是下一个的图标；翻完（看不见的那面换成再下一个）见 settle()
// 配了 3 个后端时长按 120ms 弹出固定位置的扇形菜单（.fan）：手指拖到哪个后端上松手就切到哪个，没配置的后端不会出现
// 按住 1.5 秒进入混合模式：各后端的图标飞到各自会话前面，全部后端的会话混在一个列表里（点左上角或再按 1.5 秒退出）
import { RM, S, isDesk, listShown, lsJSON } from './state.js';
import { $, $$, anim, buzz, esc } from './util.js';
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
  $('#bkBtn').setAttribute('aria-label', S.mix ? '退出混合模式' : '切换到 ' + bkName(nextBk()));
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
  if (S.mix) return;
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
// 3 个后端各占一个固定位置（角度从水平向右往下量）；扇形只在 3 个后端都配置了的时候弹。没有底
const FAN_A = [14, 45, 76];
const FAN_R = 84, FAN_R0 = 26, FAN_A0 = -8, FAN_A1 = 98, FAN_ITEM = 46, FAN_HOLD = 120, MIX_HOLD = 1500;
const FAN = { open: false, idx: -1, cx: 0, cy: 0 };
const fanPos = (rad, deg) => { const a = deg * Math.PI / 180; return [FAN.cx + rad * Math.cos(a), FAN.cy + rad * Math.sin(a)]; };
function fanBuild() {
  const el = $('#fan'), r = $('#bkBtn').getBoundingClientRect();
  FAN.cx = r.left + r.width / 2; FAN.cy = r.top + r.height / 2;
  const f = (n) => n.toFixed(1);
  let h = '';
  S.backends.forEach((b, i) => {
    const [x, y] = fanPos(FAN_R, FAN_A[i]);
    h += `<div class="fi${b.id === S.bk ? ' cur' : ''}" data-b="${esc(b.id)}" style="left:${f(x - FAN_ITEM / 2)}px;top:${f(y - FAN_ITEM / 2)}px">${iconHTML(b.id)}</div>`;
  });
  el.innerHTML = h;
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
  if (!RM) for (const [i, x] of [...el.querySelectorAll('.fi')].entries())
    anim(x, [{ transform: 'scale(.25)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 130, delay: i * 14, easing: 'cubic-bezier(.25,1.25,.5,1)', fill: 'backwards' });
  fanHover(e);
}
// 关掉扇形；选了后端（id）就切过去。选了立刻收起，没选才缩回去
function fanClose(id) {
  if (!FAN.open) return;
  FAN.open = false;
  const el = $('#fan');
  $('#bkBtn').classList.remove('fanon');
  const hide = () => { if (!FAN.open) { el.hidden = true; el.innerHTML = ''; } };
  if (id) {
    hide();
    if (S.mix) {   // 混合模式里选后端：先退出混合再切
      S.mix = false; exitSeq++; saveMix(false);
      brandMix(false);
      if (id !== S.bk) switchBk(id); else if (S.list) renderList();
      return;
    }
    if (id !== S.bk) switchBk(id);
    return;
  }
  if (RM) { hide(); return; }
  let last = null;
  for (const x of el.querySelectorAll('.fi')) last = anim(x, [{ transform: 'none', opacity: 1 }, { transform: 'scale(.4)', opacity: 0 }], { duration: 120, easing: 'ease-in' });
  if (last) last.finished.then(hide, hide); else hide();
  setTimeout(hide, 170);   // 动画被取消 / 没跑时也保证收起来
}

// ---------- 左上角图标：普通（硬币）/ 混合模式（虚线空位） ----------
function brandMix(on) {
  const br = $('#bkBtn'), mx = $('#bkMix');
  if (on) {
    if (mx.dataset.on !== '1') {
      mx.dataset.on = '1';
      mx.innerHTML = iconHTML('mix');
      if (!RM) {
        // 旧图标在按钮上缩小消失，虚线空位转着长出来
        const vis = faceOf(S.turns);
        const ghost = document.createElement('span');
        ghost.className = 'mxghost'; ghost.dataset.b = vis.dataset.b || '';
        ghost.innerHTML = vis.innerHTML;
        br.appendChild(ghost);
        const g = anim(ghost, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(.15)', opacity: 0 }], { duration: 90, easing: 'ease-in', fill: 'forwards' });
        const rm = () => ghost.remove();
        if (g) g.finished.then(rm, rm); else rm();
        anim(mx, [{ transform: 'scale(.15) rotate(-90deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 150, delay: 30, easing: 'cubic-bezier(.25,1.3,.45,1)', fill: 'backwards' });
      }
    }
    br.classList.add('mix');
    settle();
  } else {
    if (mx.dataset.on !== '1' && !br.classList.contains('mix')) return;
    delete mx.dataset.on;
    br.classList.remove('mix');
    if (!RM) {
      const bc = $('.bc', br), rot = S.turns * 180;
      anim(bc, [{ transform: `rotateY(${rot}deg) scale(.25)`, opacity: 0 }, { transform: `rotateY(${rot}deg)`, opacity: 1 }], { duration: 150, easing: 'cubic-bezier(.25,1.3,.45,1)' });
    }
    settle();
  }
}

// ---------- 混合模式：按住 1.5 秒，图标飞到各自会话前面，全部后端的会话混在一个列表 ----------
let flightSeq = 0, exitSeq = 0;
const saveMix = (on) => { try { if (on) localStorage.setItem('mix', '1'); else localStorage.removeItem('mix'); } catch {} };
function iconGeom(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: parseFloat(getComputedStyle(el).width) || r.width };
}
// 飞行图标：到点才创建（不在起飞前显形，免得同一个出发点叠好几个克隆、看着像残影）；起飞和落地都和原图标一样大
function flyClone(icon, from, to, delay, dur, easing, opacityEnd, onLand) {
  const size = from.w, k = (to.w / size).toFixed(4), seq = flightSeq;
  const launch = () => {
    if (seq !== flightSeq) return;
    const layer = $('#flight');
    const fly = document.createElement('div');
    fly.className = 'fly';
    fly.style.width = fly.style.height = size.toFixed(1) + 'px';
    fly.style.left = (from.x - size / 2).toFixed(1) + 'px';
    fly.style.top = (from.y - size / 2).toFixed(1) + 'px';
    fly.innerHTML = icon;
    layer.appendChild(fly);
    const a = fly.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${(to.x - from.x).toFixed(1)}px,${(to.y - from.y).toFixed(1)}px) scale(${k})`, opacity: opacityEnd }],
      { duration: dur, easing, fill: 'both' });
    const done = (ok) => { fly.remove(); if (ok && onLand) onLand(); };
    // 有的内嵌浏览器里 finished 的 Promise 不靠谱：无论怎样到点都要收掉、把图标显出来
    try {
      if (a && a.finished && typeof a.finished.then === 'function') a.finished.then(() => done(true), () => done(false));
      else setTimeout(() => done(true), dur);
    } catch { setTimeout(() => done(true), dur); }
    setTimeout(() => { if (fly.isConnected) done(true); }, dur + 120);   // 兜底：万一 finished 永远不 resolve
  };
  if (delay > 0) setTimeout(launch, delay); else launch();
  return delay + dur;
}
// 起飞位置：扇形开着就从扇形里的图标飞；没开就从左上角按钮飞
function fanSources() {
  const src = {};
  if (FAN.open) {
    for (const it of $('#fan').querySelectorAll('.fi')) {
      const ic = it.querySelector('svg,img'); if (ic) src[it.dataset.b] = iconGeom(ic);
    }
  } else {
    const ic = faceOf(S.turns).querySelector('svg,img');
    const r = $('#bkBtn').getBoundingClientRect();
    const p = ic ? iconGeom(ic) : { x: r.left + r.width / 2, y: r.top + r.height / 2, w: 27 };
    for (const b of S.backends) src[b.id] = p;
  }
  return src;
}
function enterMixed() {
  if (S.mix || S.backends.length < 2) return;
  if (!S.list) loadList();
  const src = fanSources();   // 源要在收起扇形之前量
  if (FAN.open) { FAN.open = false; const el = $('#fan'); el.hidden = true; el.innerHTML = ''; $('#bkBtn').classList.remove('fanon'); }
  S.mix = true; saveMix(true);
  exitSeq++;
  renderList();
  const box = $('#groups'); box.scrollTop = 0;
  const rows = [...box.querySelectorAll('.it.mixc')];
  for (const r of rows) { const b = r.querySelector('.bic'); if (b) b.classList.add('hide'); }
  brandMix(true);
  const show = (b) => { if (b) b.classList.remove('hide'); };
  if (RM) { for (const r of rows) show(r.querySelector('.bic')); buzz(12); return; }
  flightSeq++; $('#flight').innerHTML = '';
  const delayAt = (i) => Math.min(i, 14) * 80;   // 从上面一行一行往下填，最多错开 ~1.1 秒
  rows.forEach((row, i) => {
    const d = delayAt(i);
    row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay: d, easing: 'ease-out', fill: 'backwards' });
    const bic = row.querySelector('.bic'); if (!bic) return;
    const ic = bic.querySelector('svg,img'), s = src[row.dataset.b];
    // 兜底：动画没跑成也会把行首图标显出来（不然会一直隐着）
    setTimeout(() => show(bic), d + 420 + 100);
    const to = ic ? iconGeom(ic) : null;
    if (!ic || !s || !to || to.y > innerHeight + 40) { setTimeout(() => show(bic), d); return; }
    flyClone(iconHTML(row.dataset.b), s, to, d, 420, 'cubic-bezier(.2,.8,.2,1)', 1, () => show(bic));
  });
  buzz(12);
}
function exitMixed() {
  if (!S.mix) return;
  S.mix = false; saveMix(false);
  if (FAN.open) { FAN.open = false; const el = $('#fan'); el.hidden = true; el.innerHTML = ''; $('#bkBtn').classList.remove('fanon'); }
  const seq = ++exitSeq;
  brandMix(false);   // 左上角赶紧换回当前后端的图标，不等图标都飞回来
  const rows = [...$('#groups').querySelectorAll('.it.mixc')];
  const hasFly = rows.some((r) => r.querySelector('.bic svg,.bic img'));
  if (RM || !hasFly) { renderList(); return; }
  // 收起动画：每行前面的图标飞回左上角，行依次淡出，然后显示单后端列表
  const ic0 = faceOf(S.turns).querySelector('svg,img');
  const br = $('#bkBtn').getBoundingClientRect();
  const brand = ic0 ? iconGeom(ic0) : { x: br.left + br.width / 2, y: br.top + br.height / 2, w: 27 };
  flightSeq++; $('#flight').innerHTML = '';
  let last = 0;
  rows.forEach((row, i) => {
    const d = Math.min(rows.length - 1 - i, 14) * 28;
    row.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, delay: d, easing: 'ease-in', fill: 'forwards' });
    const bic = row.querySelector('.bic'), ic = bic && bic.querySelector('svg,img'); if (!ic) return;
    last = Math.max(last, flyClone(iconHTML(row.dataset.b), iconGeom(ic), brand, d, 360, 'cubic-bezier(.4,0,.2,1)', 0));
  });
  buzz(9);
  setTimeout(() => {
    if (seq !== exitSeq || S.mix) return;
    renderList();
    if (!RM) $$('#groups .it').forEach((row, i) => row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: Math.min(i, 12) * 18, easing: 'ease-out', fill: 'backwards' }));
  }, last + 20);
}

export function initBkSwitch() {
  const btn = $('#bkBtn');
  btn.hidden = S.backends.length < 2;
  setTurn(S.turns, true);
  if (S.bk) setFace(faceOf(0), S.bk);
  showBk(true);
  applyTheme();
  // 刷新后还留在混合模式：按钮直接显示虚线空位，列表由 renderList 画成混合的
  if (S.mix && S.backends.length >= 2) {
    const mx = $('#bkMix');
    mx.dataset.on = '1'; mx.innerHTML = iconHTML('mix');
    btn.classList.add('mix');
    settle();
  } else if (S.mix) { S.mix = false; saveMix(false); }

  // 手势：短按 = 下一个；长按 120ms = 扇形拖选（3 个后端都有才行）；按住 1.5 秒 = 混合模式
  let G = null, lastPtrUp = 0;
  const stopHold = () => {
    if (G) { if (G.t) { clearTimeout(G.t); G.t = 0; } if (G.t3) { clearTimeout(G.t3); G.t3 = 0; } }
    btn.classList.remove('press');
  };
  const endG = () => { stopHold(); G = null; };
  btn.addEventListener('pointerdown', (e) => {
    if (e.button || G || S.backends.length < 2) return;
    e.preventDefault();
    G = { pid: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, open: false, t: 0, t3: 0, done: false };
    try { btn.setPointerCapture(e.pointerId); } catch {}
    btn.classList.add('press');
    if (S.backends.length === 3) {
      G.t = setTimeout(() => {
        if (!G || S.backends.length !== 3) return;
        G.t = 0; btn.classList.remove('press');
        G.open = true;
        fanOpen({ clientX: G.x0, clientY: G.y0 });
        buzz(10);
      }, FAN_HOLD);
    }
    G.t3 = setTimeout(() => {   // 按住 1.5 秒：进 / 出混合模式（松手不再切换）
      if (!G) return;
      G.t3 = 0; G.done = true; G.open = false; btn.classList.remove('press');
      if (FAN.open) fanClose(null);
      if (S.mix) exitMixed(); else enterMixed();
    }, MIX_HOLD);
  });
  window.addEventListener('pointermove', (e) => {
    if (!G || e.pointerId !== G.pid || G.done) return;
    if (G.open) { e.preventDefault(); fanHover(e); return; }
    if (Math.hypot(e.clientX - G.x0, e.clientY - G.y0) > 9) { G.moved = true; stopHold(); }
  }, { passive: false });
  const finish = (e, cancelled) => {
    if (!G || e.pointerId !== G.pid) return;
    lastPtrUp = performance.now();
    const g = G;
    if (g.done) { endG(); return; }
    if (g.open) {
      let pick = null;
      if (!cancelled) { fanHover(e); pick = FAN.idx >= 0 && S.backends[FAN.idx] ? S.backends[FAN.idx].id : null; }
      endG();
      fanClose(pick);
      return;
    }
    const tap = !cancelled && !g.moved;
    endG();
    if (tap) { if (S.mix) exitMixed(); else switchBk(); }
  };
  window.addEventListener('pointerup', (e) => finish(e, false));
  window.addEventListener('pointercancel', (e) => finish(e, true));
  btn.addEventListener('contextmenu', (e) => { if (S.backends.length >= 2) e.preventDefault(); });
  document.addEventListener('contextmenu', (e) => { if (G) e.preventDefault(); });
  // 键盘回车 / 空格：没有指针手势时才算（指针手势结束后的合成 click 不算）
  btn.addEventListener('click', () => {
    if (performance.now() - lastPtrUp < 700) return;
    if (S.mix) exitMixed(); else switchBk();
  });
  // 系统明暗换了：顶栏颜色跟着当前配色重取
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncThemeColor);
}
