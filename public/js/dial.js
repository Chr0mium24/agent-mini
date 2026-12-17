// 模型 / 思考等级：chip 下面一个转盘
import { EFFORTS, RM, S } from './state.js';
import { $, esc } from './util.js';
import { capsOf, curModels, shortModel } from './backends.js';
import { renderInput } from './composer.js';

const mds = curModels;   // 当前后端的转盘：[id, 显示名][]，最多 4 个，强弱从大到小
// ---------- 模型 / 思考等级：chip 下面一个转盘 ----------
// 弧 = 模型（越外越大），弧上的点 = 思考强度（越右越高），指针指着谁就是谁。
// 绝对位置：手指放在哪，指针就指哪——离圆心多远定哪条弧，偏左偏右定哪个点；手指在转盘外面不算。
const DL = { VX: 94, VY: 54, VW: 212, VH: 168, CX: 200, CY: 214, R0: 60, SPAN: 90, STEP: 20, HIT: 14, REARM: 26, HOLD: 1000 };
export const GR = { open: false, tap: false, hov: null, p: null, shown: null, el: null, n: 0, th: 0, t: 0, wv: 0 };
const dMid = () => (EFFORTS.length - 1) / 2;
const dRad = (m) => DL.R0 + (mds().length > 1 ? (mds().length - 1 - m) * DL.SPAN / (mds().length - 1) : DL.SPAN);
const dRest = (e) => (e - dMid()) * DL.STEP;
const dClamp = (m, e) => ({ m: Math.max(0, Math.min(mds().length - 1, m)), e: Math.max(0, Math.min(EFFORTS.length - 1, e)) });
const dCur = () => { const s = S.cur.sel; return GR.hov || { ...dClamp(mds().findIndex((x) => x[0] === s.model), EFFORTS.indexOf(s.effort)), u: !!s.ultra && dUltraOk() }; };
// ultracode：只有 caps.ultra 的后端有
const dUltraOk = () => !!S.cur && capsOf(S.cur.b).ultra;
// chip 上的字：变了才滚，往大了滚向上
function roll(reel, text, dir) {
  const old = reel.querySelector('span:not(.out)');
  if (old && old.textContent === text) return;
  const nu = document.createElement('span'); nu.textContent = text;
  if (!old || !dir) { reel.replaceChildren(nu); return; }
  old.classList.add('out'); reel.appendChild(nu);
  const o = { duration: 180, easing: 'cubic-bezier(.3,.7,.3,1)' };
  nu.animate([{ transform: `translateY(${dir * 14}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], o);
  old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-dir * 14}px)`, opacity: 0 }], { ...o, fill: 'forwards' }).finished.then(() => old.remove(), () => old.remove());
}
export function chipShow(s, anim) {
  const c = $('#chip');
  c.hidden = !mds().length;   // 这个后端没有可选的模型：不出 chip
  if (!c.querySelector('.rm')) c.innerHTML = '<span class="reel rm"></span><span class="sep">·</span><span class="reel re"></span><svg width="14" height="14"><use href="#i-d"/></svg>';
  const mi = mds().findIndex((x) => x[0] === s.model), ei = EFFORTS.indexOf(s.effort), ps = GR.shown || { mi, ei };
  roll(c.querySelector('.rm'), shortModel(s.model), anim ? Math.sign(mi - ps.mi) : 0);
  roll(c.querySelector('.re'), s.effort || '', anim ? Math.sign(ei - ps.ei) : 0);
  GR.shown = { mi, ei };
  c.classList.toggle('ultra', !!s.ultra && dUltraOk());
}
function gridEl() {
  const g = $('#grid');
  if (GR.el && GR.n === mds().length) return GR.el;
  const pt = (r, deg) => { const a = deg * Math.PI / 180; return (DL.CX + r * Math.sin(a)).toFixed(1) + ' ' + (DL.CY - r * Math.cos(a)).toFixed(1); };
  let h = '';
  for (let m = 0; m < mds().length; m++) {
    const r = dRad(m), sp = dMid() * DL.STEP;
    h += `<g class="dg" style="--d:${Math.round((r - DL.R0 + 8) * 2)}ms"><path d="M${pt(r, -sp)}A${r} ${r} 0 0 1 ${pt(r, sp)}"/>`;
    for (let e = 0; e < EFFORTS.length; e++) { const [x, y] = pt(r, dRest(e)).split(' '); h += `<circle cx="${x}" cy="${y}" r="4"/>`; }
    h += '</g>';
  }
  g.innerHTML = `<svg viewBox="${DL.VX} ${DL.VY} ${DL.VW} ${DL.VH}">${h}<line class="dh" x1="0" y1="0" x2="0" y2="-1"/><circle class="dp" cx="${DL.CX}" cy="${DL.CY}" r="3.4"/><circle class="dk" r="7.6"/></svg><div class="dr"></div><div class="dw"></div>`;
  GR.n = mds().length;
  if (GR.el) return g;
  g.addEventListener('pointerdown', (e) => { if (GR.tap && !GR.p) { gBegin(e, g); GR.p.moved = true; g.classList.add('drag'); gAt(e); } });
  for (const ev of ['pointermove', 'pointerup', 'pointercancel']) g.addEventListener(ev, gHandlers[ev]);
  return (GR.el = g);
}
function gMark() {
  const cur = S.cur; if (!cur || !GR.el) return;
  const c = dCur(), pl = GR.p && GR.p.pull != null, r = pl ? GR.p.pull : dRad(c.m);
  if (!GR.p || !GR.p.on) GR.th = dRest(c.e);
  GR.el.classList.toggle('ultra', !!c.u);
  GR.el.querySelector('.dp').style.transform = `scale(${pl ? 1 + 1.9 * GR.p.pt : 1})`;
  GR.el.querySelectorAll('.dg').forEach((g, i) => g.classList.toggle('on', i === c.m));
  GR.el.querySelector('.dh').style.transform = `translate(${DL.CX}px,${DL.CY}px) rotate(${GR.th}deg) scaleY(${r})`;
  GR.el.querySelector('.dk').style.transform = `translate(${DL.CX}px,${DL.CY}px) rotate(${GR.th}deg) translateY(${-r}px)`;
  GR.el.querySelector('.dr').innerHTML = `${esc(mds()[c.m][1].split(' ')[0])}<i>·</i><b>${EFFORTS[c.e]}</b>`;
}
const gSel = (c) => ({ model: mds()[c.m][0], effort: EFFORTS[c.e], ...(c.u ? { ultra: true } : {}) });
function gHov(c) {
  if ((c && GR.hov && c.m === GR.hov.m && c.e === GR.hov.e && !c.u === !GR.hov.u) || (!c && !GR.hov)) return;
  GR.hov = c;
  if (c && navigator.vibrate) navigator.vibrate(7);
  chipShow(c ? gSel(c) : S.cur.sel, true); gMark();
}
// 手指所在位置对应哪条弧、哪个点；不在转盘范围里返回 null。
// 比最里面那条弧再往里是「圆心区」；过了圆心那条水平线往下（拉出卡片也算）整片都归圆心区，不算拖出转盘
function dAt(e, o) {
  const q = dPol(e, o), gap = DL.SPAN / Math.max(1, mds().length - 1), lim = dMid() * DL.STEP;
  const edge = DL.R0 - gap * 0.55, up = (o.y - e.clientY) / o.k, dx = Math.abs(e.clientX - o.x) / o.k;
  if (dUltraOk() && (q.r < edge || (up < 0 && dx < DL.R0 + DL.SPAN + gap))) return { pull: true, edge, r: q.r, a: q.a, up, dx };
  if (q.r < DL.R0 - gap || q.r > DL.R0 + DL.SPAN + gap * 1.2 || Math.abs(q.a) > lim + 18) return null;
  const th = Math.max(-lim, Math.min(lim, q.a));
  return { th, c: dClamp(Math.round((DL.R0 + DL.SPAN - q.r) / gap), Math.round(dMid() + th / DL.STEP)) };
}
// 圆心停留：停着的这 1 秒，要换成的颜色从圆心慢慢涨开（涨到最里面那条弧跟前就是到点）；
// 到点才切换，颜色一口气扫过整张卡片，弧从里到外依次变色。没停满就离开 / 松手：颜色缩回去，什么都不变
const dClip = (r) => { const g = GR.el, o = dPiv(); return `circle(${(r * o.k).toFixed(1)}px at ${(o.x - g.offsetLeft).toFixed(1)}px ${(o.y - g.offsetTop).toFixed(1)}px)`; };
const dTint = (kf, o) => { const w = GR.el.querySelector('.dw'); w.getAnimations().forEach((a) => a.cancel()); return w.animate(kf, o); };
function dHold(p) {
  GR.el.querySelector('.dw').style.background = dCur().u ? 'var(--cla)' : 'var(--ult)';
  dTint([{ opacity: .22, clipPath: dClip(6) }, { opacity: .22, clipPath: dClip(DL.R0 - 8) }], { duration: DL.HOLD, fill: 'forwards' });
  p.hold = setTimeout(() => {
    p.hold = 0; if (GR.p !== p || !S.cur) return;
    const o = dCur(); p.arm = false; GR.hov = null; dBurst(); gHov({ m: o.m, e: o.e, u: !o.u });
    if (navigator.vibrate) navigator.vibrate([14, 40, 22]);
  }, DL.HOLD);
}
function dUnhold(p) {
  if (!p || !p.hold) return; clearTimeout(p.hold); p.hold = 0;
  const at = getComputedStyle(GR.el.querySelector('.dw')).clipPath;
  dTint([{ opacity: .22, clipPath: at }, { opacity: .22, clipPath: dClip(0) }], { duration: 160, easing: 'ease-out' });
}
function dBurst() {
  const g = GR.el, full = dClip(205);
  if (RM) { g.querySelector('.dw').getAnimations().forEach((a) => a.cancel()); return; }
  g.classList.add('wv'); GR.wv = performance.now() + 560; setTimeout(() => { if (performance.now() >= GR.wv - 20) g.classList.remove('wv'); }, 560);
  dTint([{ opacity: .22, clipPath: dClip(DL.R0 - 8) }, { opacity: .22, clipPath: full, offset: .5 }, { opacity: 0, clipPath: full }], { duration: 600 });
  const col = g.querySelector('.dw').style.background;
  g.querySelectorAll('.dg:not(.on) path').forEach((x) => x.animate([{ offset: .35, stroke: col, opacity: .8 }], { duration: 340, delay: parseFloat(x.parentNode.style.getPropertyValue('--d')) }));
}
function gAt(e) {
  const p = GR.p, h = dAt(e, p.o); let o = dCur(); p.on = !!h;
  if (!p.base) { p.base = { m: o.m, e: o.e }; p.arm = !(h && h.pull && h.up < 0 && h.r >= DL.HIT); }   // 这次按下之前选的是谁；直接按在圆心下面（字那里）不算停在圆心
  if (!h || !h.pull) { dUnhold(p); if (GR.wv) GR.el.classList.remove('wv'); }
  if (!h) { p.pull = null; if (GR.hov) gHov(null); else gMark(); return; }
  if (h.pull !== undefined) {
    // 往圆心拉：指针头直接跟着手指走，在圆心停满 1 秒切换 ultracode（紫色），见 dHold。
    // 圆心往下、拉出卡片都算还停在圆心；切完松手就定，也可以直接滑回弧上接着选模型。
    // 再切一次：先回到圆心上方离开一段（或回到弧上），再到圆心停 1 秒
    const hit = h.r < DL.HIT || (h.up < 0 && h.dx < h.edge), below = h.up < 0;
    p.pull = hit || below ? 0 : h.r; GR.th = Math.max(-90, Math.min(90, h.a));
    p.pt = hit || below ? 1 : Math.max(0, Math.min(1, (h.edge - h.r) / (h.edge - DL.HIT)));
    // 去圆心的路上必然扫过里面几条弧，那不算选：进了这个区，模型和强度退回按下之前的
    if (o.m !== p.base.m || o.e !== p.base.e) { gHov({ m: p.base.m, e: p.base.e, u: o.u }); o = dCur(); }
    if (!below && h.r > DL.REARM) p.arm = true;
    if (p.hold && h.r > DL.REARM && !below) dUnhold(p);   // 停着时手指抖一下不算离开，出了 REARM 才算
    else if (hit && p.arm && !p.hold) dHold(p);
    gMark(); return;
  }
  p.pull = null; p.pt = 0; p.arm = true; GR.th = h.th;
  if (h.c.m !== o.m || h.c.e !== o.e) gHov({ ...h.c, u: o.u }); else gMark();
}
function openGrid() {
  const g = gridEl(); GR.open = true; GR.hov = null; gMark();
  g.style.top = ($('#chat .bar').getBoundingClientRect().bottom + 6) + 'px';
  g.style.right = Math.max(8, innerWidth - $('#chip').getBoundingClientRect().right - 2) + 'px';
  g.hidden = false; $('#chip').classList.add('act');
  g.getAnimations().forEach((a) => a.cancel());
  g.animate([{ transform: 'scale(.15)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'cubic-bezier(.25,1.2,.5,1)' });
}
export function closeGrid(now) {
  clearTimeout(GR.t); if (GR.el) GR.el.classList.remove('drag');
  dUnhold(GR.p); GR.tap = false; GR.p = null; $('#chip').classList.remove('act');
  if (GR.hov) { GR.hov = null; if (S.cur) chipShow(S.cur.sel, true); }
  if (!GR.open) return; GR.open = false;
  const g = GR.el; if (!g) return;
  if (now) { g.getAnimations().forEach((a) => a.cancel()); g.hidden = true; return; }
  g.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(.15)', opacity: 0 }], { duration: 140, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => { if (!GR.open) { g.hidden = true; g.getAnimations().forEach((a) => a.cancel()); } }, () => {});
}
function gCommit(c, wait) {
  const cur = S.cur;
  if (c && cur) {
    cur.sel = gSel(c);
    if (cur.id) localStorage.setItem('sel:' + cur.id, JSON.stringify(cur.sel));
    localStorage.setItem('selDefault:' + cur.b, JSON.stringify({ model: cur.sel.model, effort: cur.sel.effort }));   // ultracode 只跟着这个会话，不当默认
  }
  GR.hov = null; if (cur) { chipShow(cur.sel, true); renderInput(); } gMark();
  clearTimeout(GR.t); GR.t = setTimeout(() => closeGrid(), Math.max(wait || 80, GR.wv - performance.now()));   // 刚切完就松手：等变色扫完再收
}
// 圆心在屏幕上的位置和缩放（用布局尺寸算，弹出动画还在缩放时也准）
function dPiv() {
  const g = GR.el, cs = getComputedStyle(g), pl = parseFloat(cs.paddingLeft), k = (g.clientWidth - pl - parseFloat(cs.paddingRight)) / DL.VW;
  return { x: g.offsetLeft + pl + (DL.CX - DL.VX) * k, y: g.offsetTop + parseFloat(cs.paddingTop) + (DL.CY - DL.VY) * k, k };
}
const dPol = (e, o) => { const dx = e.clientX - o.x, dy = o.y - e.clientY; return { a: Math.atan2(dx, dy) * 180 / Math.PI, r: Math.hypot(dx, dy) / o.k }; };
function gBegin(e, el) {
  clearTimeout(GR.t); el.setPointerCapture(e.pointerId);
  GR.p = { el, x: e.clientX, y: e.clientY, moved: false, on: false, o: dPiv(), pull: null, pt: 0, arm: false, hold: 0 };   // arm：现在停在圆心算不算数（切过一次要先离开再回来）；hold：停留计时
}
const gHandlers = {
  pointermove(e) {
    const p = GR.p; if (!p) return;
    if (!p.moved) { if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return; p.moved = true; GR.el.classList.add('drag'); }
    gAt(e);
  },
  pointerup() {
    const p = GR.p; if (!p) return; dUnhold(p); GR.p = null; GR.el.classList.remove('drag');
    // 松手时手指在转盘上就定；在外面松手不改
    if (p.moved) { gCommit(p.on ? GR.hov : null, p.el === $('#chip') ? 80 : 260); return; }
    GR.tap = true;   // 只点一下 chip：转盘停着，手指放到转盘上选
  },
  pointercancel() { closeGrid(); },
};

export function initDial() {
  $('#chip').addEventListener('pointerdown', (e) => {
    if (!S.cur || !mds().length) return;
    if (GR.tap) { closeGrid(); return; }
    openGrid(); gBegin(e, $('#chip'));
  });
  for (const ev of ['pointermove', 'pointerup', 'pointercancel']) $('#chip').addEventListener(ev, gHandlers[ev]);
  document.addEventListener('pointerdown', (e) => { if (GR.tap && !e.target.closest('#grid') && !e.target.closest('#chip')) closeGrid(); });
}
