// images：看大图对比着挑。切换时放大的位置不变；按住看上一张；双击放大、双指缩放、放大后拖动
import { I, clamp, el, same } from '../dom.js';
import { Field, opts } from './base.js';
import { registerField } from './registry.js';

customElements.define('pk-images', class extends Field {
  norm(v) { return this.cfg.multiple ? [].concat(v ?? []) : v ?? opts(this.cfg)[0]?.id; }
  build() {
    const O = opts(this.cfg), multi = this.cfg.multiple;
    if (!O.some((o) => same(o.id, this.see))) this.see = multi ? this._v[0] ?? O[0]?.id : this._v;
    if (!multi && !this.hold) this.see = this._v;
    this.top(O.length > 1 ? '按住看上一张' : '');
    const stage = el('div', 'ic'), zoom = (this.z = el('div', 'z')), tag = (this.tag = el('b'));
    this.st = stage; this.T ||= { k: 1, x: 0, y: 0 };
    this.im = new Map(O.map((o) => {
      const i = el('img');
      i.src = this.cfg.url(o.src); i.alt = o.label || '';
      i.onload = () => { if (!stage.style.aspectRatio) stage.style.aspectRatio = `${i.naturalWidth}/${i.naturalHeight}`; };
      zoom.append(i);
      return [String(o.id), i];
    }));
    stage.append(zoom, tag);
    if (multi) {
      const b = (this.ck = el('button'));
      b.type = 'button'; b.onpointerdown = (e) => e.stopPropagation();
      b.onclick = () => {
        const has = this._v.some((x) => same(x, this.see));
        if (!has && this.cfg.max && this._v.length >= this.cfg.max) return;
        this._v = has ? this._v.filter((x) => !same(x, this.see)) : [...this._v, this.see];
        navigator.vibrate?.(5); this.mark(); this.commit(this._v);
      };
      stage.append(b);
    }
    const th = (this.th = el('div', 'th'));
    for (const o of O) {
      const b = el('button', this.fresh?.has(o.id) ? 'fresh' : ''), i = el('img');
      b.type = 'button'; b.o = o; i.src = this.cfg.url(o.src); i.alt = '';
      b.setAttribute('aria-label', o.label || o.id); b.append(i);
      b.onclick = () => this.go(o.id);
      th.append(b);
    }
    this.append(stage, th); this.mark(); this.xf(); this.touch(stage);
  }
  go(id) {
    if (same(id, this.see)) return;
    this.prev = this.see; this.see = id; this.mark();
    if (!this.cfg.multiple) { this._v = id; this.commit(id); }
  }
  show(id) {
    this.im.forEach((i, k) => i.classList.toggle('v', same(k, id)));
    const o = opts(this.cfg).find((x) => same(x.id, id));
    this.tag.textContent = [o?.label, o?.note].filter(Boolean).join(' · ');
    this.tag.hidden = !this.tag.textContent;
  }
  mark() {
    this.show(this.see);
    for (const b of this.th.children) {
      const on = same(b.o.id, this.see), picked = this.cfg.multiple && this._v.some((x) => same(x, b.o.id));
      b.classList.toggle(this.cfg.multiple ? 'on' : 'pk', on);
      b.querySelector('svg')?.remove();
      if (picked) b.insertAdjacentHTML('beforeend', I.tick);
      if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (this.ck) {
      const on = this._v.some((x) => same(x, this.see));
      this.ck.setAttribute('aria-pressed', on);
      this.ck.textContent = (on ? '已选' : '选它') + (this.cfg.max ? ` ${this._v.length}/${this.cfg.max}` : '');
    }
  }
  xf() {
    const T = this.T, w = this.st.clientWidth, h = this.st.clientHeight;
    T.k = clamp(T.k, 1, 6); T.x = clamp(T.x, w * (1 - T.k), 0); T.y = clamp(T.y, h * (1 - T.k), 0);
    this.z.style.transform = `translate(${T.x}px,${T.y}px) scale(${T.k})`;
    this.st.style.touchAction = T.k > 1 ? 'none' : 'pan-y';
  }
  at(px, py, k) {
    const T = this.T;
    k = clamp(k, 1, 6);
    T.x = px - ((px - T.x) * k) / T.k; T.y = py - ((py - T.y) * k) / T.k; T.k = k; this.xf();
  }
  touch(st) {
    const P = new Map();
    let t, last = 0, moved, d0, k0;
    const pos = (e) => { const r = st.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const release = () => { clearTimeout(t); if (this.hold) { this.hold = false; this.show(this.see); } };
    st.onpointerdown = (e) => {
      st.setPointerCapture(e.pointerId); P.set(e.pointerId, pos(e)); moved = false; release();
      if (P.size === 1) t = setTimeout(() => { if (this.prev !== undefined) { this.hold = true; this.show(this.prev); } }, 200);
      else { const [a, b] = [...P.values()]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); k0 = this.T.k; }
    };
    st.onpointermove = (e) => {
      const o = P.get(e.pointerId);
      if (!o) return;
      const p = pos(e);
      if (P.size === 1) {
        if (Math.hypot(p[0] - o[0], p[1] - o[1]) < (moved ? 0 : 6)) return;
        moved = true;
        if (!this.hold) clearTimeout(t);
        if (this.T.k > 1 && !this.hold) { this.T.x += p[0] - o[0]; this.T.y += p[1] - o[1]; this.xf(); }
        P.set(e.pointerId, p);
      } else {
        P.set(e.pointerId, p); moved = true;
        const [a, b] = [...P.values()];
        this.at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (k0 * Math.hypot(a[0] - b[0], a[1] - b[1])) / d0);
      }
    };
    st.onpointerup = st.onpointercancel = (e) => {
      const held = this.hold;
      P.delete(e.pointerId); release();
      if (e.type === 'pointerup' && !moved && !held && !P.size) {
        const n = Date.now();
        if (n - last < 320) { const [x, y] = pos(e); this.at(x, y, this.T.k > 1 ? 1 : 2.5); last = 0; } else last = n;
      }
    };
    st.onwheel = (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const [x, y] = pos(e); this.at(x, y, this.T.k * Math.exp(-e.deltaY / 200)); };
    st.oncontextmenu = (e) => e.preventDefault();
  }
});
registerField('images', (f, extra) => { const e = el('pk-images'); e.cfg = { ...f, ...extra }; return e; });
