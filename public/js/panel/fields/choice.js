// choice：选项按钮（multiple 可多选；option 可带色块和小字）
import { el, same } from '../dom.js';
import { Field, opts } from './base.js';
import { registerField } from './registry.js';

customElements.define('pk-choice', class extends Field {
  norm(v) { return this.cfg.multiple ? [].concat(v ?? []) : v ?? opts(this.cfg)[0]?.id; }
  build() {
    this.top();
    const box = el('div', 'ch'), multi = this.cfg.multiple;
    for (const o of opts(this.cfg)) {
      const on = multi ? this._v.some((x) => same(x, o.id)) : same(this._v, o.id);
      const b = el('button');
      b.type = 'button'; b.setAttribute('aria-pressed', on);
      if (this.fresh?.has(o.id)) b.className = 'fresh';
      if (o.color) { const i = el('i'); i.style.background = o.color; b.append(i); }
      const s = el('span', '', o.label || o.id);
      if (o.note) s.append(el('small', '', o.note));
      b.append(s);
      b.onclick = () => {
        this._v = multi ? (on ? this._v.filter((x) => !same(x, o.id)) : [...this._v, o.id]) : o.id;
        this.build(); this.commit(this._v);
      };
      box.append(b);
    }
    this.append(box);
  }
});
registerField('choice', (f, extra) => { const e = el('pk-choice'); e.cfg = { ...f, ...extra }; return e; });
