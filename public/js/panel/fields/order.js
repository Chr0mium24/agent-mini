// order：拖动排序（也可以用键盘 ↑ ↓）
import { el, I, same } from '../dom.js';
import { Field, opts } from './base.js';
import { registerField } from './registry.js';

customElements.define('pk-order', class extends Field {
  norm(v) {
    const ids = opts(this.cfg).map((o) => o.id), keep = [].concat(v ?? []).filter((x) => ids.some((i) => same(i, x)));
    return [...keep, ...ids.filter((i) => !keep.some((x) => same(x, i)))];
  }
  build() {
    this.top();
    this._v.forEach((id, n) => {
      const o = opts(this.cfg).find((x) => same(x.id, id));
      if (!o) return;
      const row = el('div', 'so' + (this.fresh?.has(o.id) ? ' fresh' : '')), label = el('span', '', o.label || o.id), grip = el('button');
      if (o.note) label.append(el('small', '', o.note));
      row.append(el('em', '', n + 1));
      if (o.src) { const img = el('img'); img.src = this.cfg.url(o.src); img.alt = ''; row.append(img); }
      grip.type = 'button'; grip.innerHTML = I.grip; grip.setAttribute('aria-label', '拖动排序');
      row.append(label, grip); this.append(row);
      grip.onkeydown = (e) => {
        const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const to = n + d;
        if (to < 0 || to >= this._v.length) return;
        this.move(n, to); this.querySelectorAll('.so button')[to].focus();
      };
      grip.onpointerdown = (e) => this.drag(e, row, grip, n);
    });
  }
  move(a, b) { const v = [...this._v]; v.splice(b, 0, v.splice(a, 1)[0]); this._v = v; this.build(); this.commit(v); }
  drag(e, row, grip, n) {
    e.preventDefault(); grip.setPointerCapture(e.pointerId);
    const rows = [...this.querySelectorAll('.so')], box = rows.map((x) => x.getBoundingClientRect()), step = box[n].height + 8;
    let to = n;
    row.classList.add('up'); navigator.vibrate?.(8);
    // 拖到靠近上下边时让最近的可滚动祖先跟着滚
    let sc = this.parentElement;
    while (sc && sc.scrollHeight <= sc.clientHeight + 1 && sc.parentElement) sc = sc.parentElement;
    const s0 = sc?.scrollTop || 0;
    grip.onpointermove = (m) => {
      if (sc) {
        const vr = sc.getBoundingClientRect(), top = Math.max(0, vr.top), bot = Math.min(innerHeight, vr.bottom);
        if (m.clientY < top + 50) sc.scrollTop -= 8; else if (m.clientY > bot - 50) sc.scrollTop += 8;
      }
      const dy = m.clientY - e.clientY + ((sc?.scrollTop || 0) - s0);
      row.style.transform = `translateY(${dy}px)`;
      const c = box[n].top + box[n].height / 2 + dy;
      to = n;
      rows.forEach((x, i) => {
        const mid = box[i].top + box[i].height / 2;
        if (i < n && c < mid) to = Math.min(to, i);
        if (i > n && c > mid) to = Math.max(to, i);
      });
      rows.forEach((x, i) => { if (x !== row) x.style.transform = i > n && i <= to ? `translateY(${-step}px)` : i < n && i >= to ? `translateY(${step}px)` : ''; });
    };
    grip.onpointerup = grip.onpointercancel = () => {
      grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
      if (to !== n) this.move(n, to);
      else { row.classList.remove('up'); rows.forEach((x) => { x.style.transform = ''; }); }
    };
  }
});
registerField('order', (f, extra) => { const e = el('pk-order'); e.cfg = { ...f, ...extra }; return e; });
