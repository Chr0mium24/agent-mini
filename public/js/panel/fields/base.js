// 字段组件的基类：.cfg 是声明，.value 是结果，改了就冒 change。
import { el } from '../dom.js';

export class Field extends HTMLElement {
  connectedCallback() {
    if (this._v === undefined) this._v = this.norm(this.cfg.value);
    this.build();
  }
  get value() { return this._v; }
  set value(v) { this._v = this.norm(v); if (this.isConnected) this.build(); }
  norm(v) { return v; }
  /** 用户改了：存下来、通知外面 */
  commit(v) { this._v = v; this.dispatchEvent(new Event('change', { bubbles: true })); }
  /** 标题行（label + 提示） */
  top(hint) {
    this.replaceChildren();
    if (this.cfg.label || hint) {
      const l = el('div', 'kl');
      l.append(el('span', '', this.cfg.label || ''));
      if (hint) l.append(el('small', '', hint));
      this.append(l);
    }
  }
}
export const opts = (c) => c.options || [];
