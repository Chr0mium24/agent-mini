// slider / toggle / text：一个标签加一个原生控件，不用自己的元素
import { el } from '../dom.js';
import { registerField } from './registry.js';

const read = (i) => (i.type === 'checkbox' ? i.checked : i.type === 'range' ? +i.value : i.value);
const write = (i, v) => { if (i.type === 'checkbox') i.checked = !!v; else i.value = v ?? ''; if (i.sync) i.sync(); };

function make(f) {
  const l = el('label', '', f.label || ''), i = el('input');
  i.setAttribute('aria-label', f.label || f.id);
  if (f.type === 'slider') {
    const min = f.min ?? 0, max = f.max ?? 100;
    Object.assign(i, { type: 'range', min, max, step: f.step ?? (max - min <= 10 ? 0.1 : 1) });
    const o = el('output'), sync = () => { o.textContent = i.value + (f.unit ? ' ' + f.unit : ''); };
    l.insertBefore(o, l.firstChild); i.addEventListener('input', sync); i.sync = sync;
  } else i.type = f.type === 'toggle' ? 'checkbox' : 'text';
  l.append(i);
  Object.defineProperty(l, 'value', { get: () => read(i), set: (v) => write(i, v) });
  return l;
}
for (const t of ['slider', 'toggle', 'text']) registerField(t, (f) => make(f));
