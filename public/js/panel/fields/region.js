// region：在图上圈位置。空白处拖出框，框能拖动、拉右下角；坐标是原图像素；每个框可以写一句说明
import { I, clamp, el } from '../dom.js';
import { Field } from './base.js';
import { registerField } from './registry.js';

customElements.define('pk-region', class extends Field {
  norm(v) {
    const raw = Array.isArray(v) ? v : v?.boxes || [];
    return { size: v?.size || [0, 0], boxes: raw.map((b) => ({ ...b })) };
  }
  build() {
    this.top();
    const s = (this.s = el('div', 'rs')), img = el('img');
    img.alt = '';
    img.onload = () => { this._v.size = [img.naturalWidth, img.naturalHeight]; this.paint(); };
    img.src = this.cfg.url(this.cfg.src);
    s.append(img);
    this.ns = el('div'); this.append(s, this.ns); this.sel ??= 0;
    s.onpointerdown = (e) => this.down(e);
    this.paint();
  }
  down(e) {
    const s = this.s, [W, H] = this._v.size;
    if (!W || e.button) return;
    e.preventDefault(); document.activeElement?.blur(); s.setPointerCapture(e.pointerId);
    const r = s.getBoundingClientRect();
    const P = (q) => [clamp(((q.clientX - r.left) / r.width) * W, 0, W), clamp(((q.clientY - r.top) / r.height) * H, 0, H)];
    const B = this._v.boxes, [x0, y0] = P(e), hit = e.target.closest('.bx');
    let i = hit ? +hit.dataset.i : -1, mode = e.target.matches('i') ? 'size' : 'move', start, fresh = false;
    if (i < 0) {   // 空白处：新框
      if (this.cfg.max === 1) B.length = 0; else if (B.length >= (this.cfg.max || 12)) return;
      B.push({ x: x0, y: y0, w: 0, h: 0 }); i = B.length - 1; mode = 'size'; fresh = true;
    }
    start = { ...B[i] }; this.sel = i; this.paint();
    s.onpointermove = (q) => {
      const [x, y] = P(q), b = B[i];
      if (mode === 'move') { b.x = clamp(start.x + x - x0, 0, W - start.w); b.y = clamp(start.y + y - y0, 0, H - start.h); }
      else if (fresh) { b.x = Math.min(x0, x); b.y = Math.min(y0, y); b.w = Math.abs(x - x0); b.h = Math.abs(y - y0); }
      else { b.w = clamp(start.w + x - x0, W * 0.02, W - start.x); b.h = clamp(start.h + y - y0, H * 0.02, H - start.y); }
      this.paint(true);
    };
    s.onpointerup = s.onpointercancel = () => {
      s.onpointermove = s.onpointerup = s.onpointercancel = null;
      const b = B[i];
      if (b.w < W * 0.02 || b.h < H * 0.02) B.splice(i, 1); else for (const k of 'xywh') b[k] = Math.round(b[k]);
      this.paint(); this.commit(this._v);
    };
  }
  paint(quick) {
    const { size: [W, H], boxes: B } = this._v;
    if (!W) return;
    this.s.querySelectorAll('.bx').forEach((x) => x.remove());
    B.forEach((b, i) => {
      const d = el('div', 'bx' + (i === this.sel ? ' on' : ''));
      d.dataset.i = i;
      Object.assign(d.style, { left: (b.x / W) * 100 + '%', top: (b.y / H) * 100 + '%', width: (b.w / W) * 100 + '%', height: (b.h / H) * 100 + '%' });
      if (this.cfg.max !== 1) d.append(el('em', '', i + 1));
      d.append(el('i')); this.s.append(d);
    });
    if (quick) return;
    this.ns.replaceChildren(...B.map((b, i) => {
      const row = el('div', 'rn'), t = el('input'), x = el('button');
      t.type = 'text'; t.value = b.note || ''; t.placeholder = '这块要怎样';
      t.oninput = (e) => { e.stopPropagation(); b.note = t.value; this.commit(this._v); };
      t.onchange = (e) => e.stopPropagation();
      x.type = 'button'; x.innerHTML = I.x; x.setAttribute('aria-label', '删掉');
      x.onclick = () => { B.splice(i, 1); this.paint(); this.commit(this._v); };
      if (this.cfg.max !== 1) row.append(el('em', '', i + 1));
      row.append(t, x);
      return row;
    }));
  }
});
registerField('region', (f, extra) => { const e = el('pk-region'); e.cfg = { ...f, ...extra }; return e; });
