// 看大图：从缩略图放大；双指缩放、双击放大、下滑或单击关闭
import { EASE, RM } from './state.js';
import { $, anim } from './util.js';

const V = { src: null, base: null, s: 1, tx: 0, ty: 0, pts: new Map(), g: null, moved: false, lastTap: 0, tapT: null };
const vEl = $('#viewer'), vImg = $('#vimg');
export function openViewer(from, full) {
  const vw = innerWidth, vh = innerHeight;
  const nw = +from.dataset.w || from.naturalWidth || 1, nh = +from.dataset.h || from.naturalHeight || 1;
  const k = Math.min(vw / nw, vh / nh), w = nw * k, h = nh * k, l = (vw - w) / 2, t = (vh - h) / 2;
  vImg.getAnimations().forEach((a) => a.cancel()); vEl.getAnimations().forEach((a) => a.cancel());
  vImg.src = from.currentSrc || from.src;
  Object.assign(vImg.style, { width: w + 'px', height: h + 'px', left: l + 'px', top: t + 'px', transform: '', transformOrigin: '' });
  Object.assign(V, { src: from, base: { w, h, l, t }, s: 1, tx: 0, ty: 0, moved: false });
  vEl.style.backgroundColor = ''; vEl.hidden = false;
  if (full && full !== vImg.src) { const pre = new Image(); pre.onload = () => { if (V.src === from) vImg.src = full; }; pre.src = full; }
  const r = from.getBoundingClientRect();
  anim(vEl, [{ backgroundColor: 'rgba(10,10,10,0)' }, { backgroundColor: 'rgba(10,10,10,.94)' }], { duration: 300 });
  anim(vImg, [{ transformOrigin: '0 0', transform: `translate(${r.left - l}px,${r.top - t}px) scale(${r.width / w},${r.height / h})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: 380, easing: EASE });
}
export function closeViewer(now) {
  if (vEl.hidden) return;
  const src = V.src, b = V.base; V.src = null; clearTimeout(V.tapT); V.pts.clear();
  const done = () => { vEl.hidden = true; vImg.removeAttribute('src'); vImg.getAnimations().forEach((a) => a.cancel()); vEl.getAnimations().forEach((a) => a.cancel()); vImg.style.transformOrigin = ''; vEl.style.backgroundColor = ''; };
  if (now || RM || !src || !src.isConnected) return done();
  const r = src.getBoundingClientRect();
  const sx = V.tx + (1 - V.s) * b.w / 2, sy = V.ty + (1 - V.s) * b.h / 2; // 中心为原点 → 左上为原点
  const fromT = `translate(${sx}px,${sy}px) scale(${V.s})`;
  vImg.style.transformOrigin = '0 0'; vImg.style.transform = fromT;
  vEl.animate([{ backgroundColor: getComputedStyle(vEl).backgroundColor }, { backgroundColor: 'rgba(10,10,10,0)' }], { duration: 170, fill: 'forwards' });
  vImg.animate([{ transform: fromT }, { transform: `translate(${r.left - b.l}px,${r.top - b.t}px) scale(${r.width / b.w},${r.height / b.h})` }], { duration: 180, easing: EASE, fill: 'forwards' })
    .finished.then(done, done);
}
const applyV = () => { vImg.style.transform = `translate(${V.tx}px,${V.ty}px) scale(${V.s})`; };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
function beginGesture() {
  const P = [...V.pts.values()], b = V.base, cx = b.l + b.w / 2, cy = b.t + b.h / 2;
  V.g = P.length >= 2 ? { two: true, d0: dist(P[0], P[1]) || 1, m0: mid(P[0], P[1]), s0: V.s, tx0: V.tx, ty0: V.ty, cx, cy }
    : { two: false, p0: P[0], tx0: V.tx, ty0: V.ty };
}
function endPtr(e) {
  if (!V.pts.has(e.pointerId)) return;
  V.pts.delete(e.pointerId);
  if (V.pts.size) { beginGesture(); return; }
  if (!V.moved) return onTap(e);
  if (V.s <= 1.01) {
    if (Math.abs(V.ty) > 110) return closeViewer();
    const from = vImg.style.transform; Object.assign(V, { s: 1, tx: 0, ty: 0 }); applyV(); vEl.style.backgroundColor = '';
    anim(vImg, [{ transform: from }, { transform: 'none' }], { duration: 250, easing: EASE });
  }
}
function onTap(e) {
  const now = Date.now();
  if (now - V.lastTap < 220) { clearTimeout(V.tapT); V.lastTap = 0; return zoomAt(e.clientX, e.clientY); }
  // 点在图外面：不可能是要双击放大，马上收；点在图上才等一下看是不是双击
  const b = V.base, r = { l: b.l, t: b.t, r: b.l + b.w, b: b.t + b.h };
  if (V.s <= 1.01 && (e.clientX < r.l || e.clientX > r.r || e.clientY < r.t || e.clientY > r.b)) return closeViewer();
  V.lastTap = now; V.tapT = setTimeout(() => closeViewer(), 220);
}
function zoomAt(x, y) {
  const from = vImg.style.transform || 'none', b = V.base;
  if (V.s > 1.01) Object.assign(V, { s: 1, tx: 0, ty: 0 });
  else { const s = 2.5, cx = b.l + b.w / 2, cy = b.t + b.h / 2; Object.assign(V, { s, tx: (1 - s) * (x - cx), ty: (1 - s) * (y - cy) }); }
  applyV(); anim(vImg, [{ transform: from }, { transform: vImg.style.transform }], { duration: 260, easing: EASE });
}

export function initViewer() {
  vEl.addEventListener('pointerdown', (e) => {
    if (!V.src) return;
    vEl.setPointerCapture(e.pointerId);
    V.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (V.pts.size === 1) V.moved = false;
    beginGesture();
  });
  vEl.addEventListener('pointermove', (e) => {
    if (!V.pts.has(e.pointerId) || !V.g) return;
    V.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const P = [...V.pts.values()], g = V.g;
    if (g.two && P.length >= 2) {
      const s = Math.max(1, Math.min(6, g.s0 * dist(P[0], P[1]) / g.d0)), m = mid(P[0], P[1]);
      // 让两指中点下的那一点跟着手指走
      V.tx = m.x - g.cx - (s / g.s0) * (g.m0.x - g.cx - g.tx0);
      V.ty = m.y - g.cy - (s / g.s0) * (g.m0.y - g.cy - g.ty0);
      V.s = s; V.moved = true; applyV();
    } else if (!g.two) {
      const dx = P[0].x - g.p0.x, dy = P[0].y - g.p0.y;
      if (!V.moved && Math.hypot(dx, dy) < 8) return;
      V.moved = true;
      if (V.s > 1.01) { V.tx = g.tx0 + dx; V.ty = g.ty0 + dy; }
      else { V.tx = 0; V.ty = dy; vEl.style.backgroundColor = `rgba(10,10,10,${(0.94 * Math.max(0, 1 - Math.abs(dy) / 400)).toFixed(3)})`; }
      applyV();
    }
  });
  vEl.addEventListener('pointerup', endPtr);
  vEl.addEventListener('pointercancel', endPtr);
  // 电脑：滚轮 / 触控板双指缩放，以指针处为中心
  vEl.addEventListener('wheel', (e) => {
    if (!V.src) return; e.preventDefault();
    const b = V.base, cx = b.l + b.w / 2, cy = b.t + b.h / 2, s0 = V.s;
    const s = Math.max(1, Math.min(8, s0 * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0025))));
    if (s <= 1.001) Object.assign(V, { s: 1, tx: 0, ty: 0 });
    else Object.assign(V, { s, tx: e.clientX - cx - (s / s0) * (e.clientX - cx - V.tx), ty: e.clientY - cy - (s / s0) * (e.clientY - cy - V.ty) });
    applyV();
  }, { passive: false });
}
