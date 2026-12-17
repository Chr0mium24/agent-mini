// table：可改的表格。AI 拿不准的格子标黄，改过的字变色；可以删行（原有的只做删除标记，能撤回）、加行
import { I, el } from '../dom.js';
import { Field } from './base.js';
import { registerField } from './registry.js';

customElements.define('pk-table', class extends Field {
  norm(v) {
    const R = Array.isArray(v) ? v : v?.rows || this.cfg.rows || [];
    return { rows: R.map((r, i) => ({ id: r.id ?? 'r' + i, ...r })) };
  }
  build() {
    this.top();
    const C = this.cfg.columns || [], base = new Map((this.cfg.rows || []).map((r, i) => [String(r.id ?? 'r' + i), r]));
    const wrap = el('div', 'tw'), t = el('table', 'et'), head = el('tr'), body = el('tbody'), hd = el('thead');
    C.forEach((c) => head.append(el('th', '', c.label ?? c.id)));
    if (!this.cfg.fixed) head.append(el('th'));
    hd.append(head); t.append(hd, body); wrap.append(t); this.append(wrap);
    for (const r of this._v.rows) {
      const tr = el('tr', r._del ? 'del' : ''), orig = base.get(String(r.id)) || {};
      for (const c of C) {
        const td = el('td');
        if (c.readonly) { td.className = 'ro'; td.textContent = r[c.id] ?? ''; tr.append(td); continue; }
        const i = el(c.type === 'choice' ? 'select' : !c.type || c.type === 'text' ? 'textarea' : 'input');
        if (c.type === 'choice') for (const x of c.options || []) { const op = el('option', '', x.label ?? x.id ?? x); op.value = x.id ?? x; i.append(op); }
        else if (c.type === 'check') i.type = 'checkbox';
        else if (c.type === 'number') { i.type = 'number'; i.step = 'any'; }
        else i.rows = 1;
        if (c.type === 'check') i.checked = !!r[c.id]; else i.value = r[c.id] ?? '';
        i.disabled = !!r._del; i.setAttribute('aria-label', c.label ?? c.id);
        const look = () => {
          const edited = String(r[c.id] ?? '') !== String(orig[c.id] ?? '');
          td.className = edited ? 'ed' : (r.flag || []).includes(c.id) ? 'fl' : '';
        };
        look();
        i.oninput = (e) => {
          e.stopPropagation();
          r[c.id] = c.type === 'check' ? i.checked : c.type === 'number' ? (i.value === '' ? null : +i.value) : i.value;
          look(); this.commit(this._v);
        };
        i.onchange = (e) => e.stopPropagation();
        td.append(i); tr.append(td);
      }
      if (!this.cfg.fixed) {
        const td = el('td'), x = el('button');
        x.type = 'button'; x.innerHTML = r._del ? I.undo : I.x; x.setAttribute('aria-label', r._del ? '恢复' : '删掉这行');
        x.onclick = () => {
          if (r._del) delete r._del;
          else if (base.has(String(r.id))) r._del = true;
          else this._v.rows.splice(this._v.rows.indexOf(r), 1);
          this.build(); this.commit(this._v);
        };
        td.append(x); tr.append(td);
      }
      body.append(tr);
    }
    if (this.cfg.addable) {
      const a = el('button', '', '加一行');
      a.type = 'button'; a.style.marginTop = '10px';
      a.onclick = () => {
        this._v.rows.push({ id: 'new' + Date.now().toString(36) });
        this.build(); this.commit(this._v);
        this.querySelector('tbody tr:last-child :is(textarea,input)')?.focus();
      };
      this.append(a);
    }
  }
});
registerField('table', (f, extra) => { const e = el('pk-table'); e.cfg = { ...f, ...extra }; return e; });
