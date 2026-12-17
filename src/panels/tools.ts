// 工具的实现：AI 通过 MCP 调这些，改的是某个会话的面板。参数一律当不可信的 JSON 先检查再用。
// 双线的规矩：AI 改面板时，用户已经选的东西保留；AI 想覆盖的字段，用户在这一轮开始后动过就不覆盖。
import type { PanelStore } from './store.ts';
import { defaultValues, digest, freshState, isObj, itemsFiles, kindOf, parseField, parseItem, parseItems, parseOpt, same } from './fields.ts';
import { MAX_PANELS, PANEL_ID } from './types.ts';
import type { Field, Item, PanelRec, Row, SessionPanels } from './types.ts';
import { viewOf } from './view.ts';

const MAX_HTML = 200_000, MAX_DATA = 100_000;
const KEY = /^[\w.\u4e00-\u9fff-]{1,60}$/;
const BAD_KEY = /^(__proto__|constructor|prototype)$/;
export const okKey = (k: string) => KEY.test(k) && !BAD_KEY.test(k);

export type Args = Record<string, unknown>;
export interface ToolEnv {
  store: PanelStore;
  emit(s: SessionPanels, ev: object): void;
  /** 文件引用检查：不行就抛带人话的错 */
  checkFile(s: SessionPanels, p: string): Promise<void>;
}
export type ToolFn = (s: SessionPanels, a: Args) => Promise<string | object>;

function fail(msg: string): never { throw new Error(msg); }
const text = (v: unknown, n: number): string => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const arrOf = (v: unknown, what: string): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : fail(`${what} 要是数组`));
const objOf = (v: unknown, what: string): Args => (v === undefined || v === null ? {} : isObj(v) ? v : fail(`${what} 要是对象`));

/** edits：每处 old 在源码里恰好出现一次 */
export function patchText(src: string, edits: unknown): string {
  let h = src;
  for (const e of arrOf(edits, 'edits')) {
    if (!isObj(e) || typeof e.old !== 'string' || typeof e.new !== 'string') return fail('edits 里每项要有 old 和 new');
    const n = e.old ? h.split(e.old).length - 1 : 0;
    if (n !== 1) fail(`这段在源码里出现了 ${n} 次（要恰好 1 次）：${e.old.slice(0, 60)}`);
    h = h.replace(e.old, () => e.new as string);
  }
  return h;
}

export function createTools(env: ToolEnv): Record<string, ToolFn> {
  const { store } = env;
  const persist = (s: SessionPanels, rec: PanelRec, what: { spec?: boolean; state?: boolean; index?: boolean } = { spec: true, state: true, index: true }) => {
    if (what.spec) store.savePanel(s, rec);
    if (what.state) store.saveState(s, rec);
    if (what.index) store.saveIndex(s);
  };
  const need = (s: SessionPanels, id: unknown, kind?: 'decl' | 'html'): PanelRec => {
    const p = s.panels.get(String(id));
    if (!p) return fail(`没有面板 ${String(id).slice(0, 30)}，现有：${s.order.join('、') || '（没有）'}`);
    if (kind && p.kind !== kind) fail(kind === 'decl' ? `${p.id} 是 HTML 面板，用 update_html` : `${p.id} 是声明式面板，用 update_panel`);
    return p;
  };
  const touchedSince = (s: SessionPanels, pid: string, key: string) => (s.hands.get(pid)?.get(key) ?? 0) > s.turnAt;

  async function checkFiles(s: SessionPanels, files: string[]): Promise<void> {
    for (const f of new Set(files)) await env.checkFile(s, f);
  }
  /** 放进会话：满了就收掉最早已提交的；都没提交就报错让 AI 先问用户 */
  function install(s: SessionPanels, rec: PanelRec): void {
    if (!PANEL_ID.test(rec.id)) fail('id 只能用字母数字、下划线和短横线（最多 24 个字）');
    if (!s.panels.has(rec.id) && s.panels.size >= MAX_PANELS) {
      const old = s.order.find((pid) => s.panels.get(pid)?.state.sent);
      if (!old) fail(`已经有 ${MAX_PANELS} 个面板了（${s.order.join('、')}），都还没提交。先在对话里问用户关掉哪个，再用 close_panel 关掉，然后重开`);
      drop(s, old!);
    }
    rec.rev = ++s.seq; rec.at = Date.now();
    s.panels.set(rec.id, rec);
    if (!s.order.includes(rec.id)) s.order.push(rec.id);
    s.hands.delete(rec.id); s.errs.delete(rec.id);
    if (!s.cur || !s.panels.has(s.cur)) s.cur = rec.id;
    persist(s, rec);
    env.emit(s, { k: 'panel', id: rec.id, panel: viewOf(rec) });
  }
  function drop(s: SessionPanels, pid: string): void {
    s.panels.delete(pid); s.order = s.order.filter((x) => x !== pid); s.hands.delete(pid); s.errs.delete(pid);
    if (s.cur === pid) s.cur = s.order[0] ?? '';
    store.removePanel(s, pid); store.saveIndex(s);
    env.emit(s, { k: 'pclose', id: pid });
  }
  const idOf = (a: Args): string => (typeof a.id === 'string' ? a.id : fail('没有 id'));
  const meta = (a: Args) => ({ title: text(a.title, 60) || fail('没有 title'), about: text(a.about, 300), submit: text(a.submit, 30) || '提交' });

  const open_panel: ToolFn = async (s, a) => {
    const items = parseItems(a.items);
    await checkFiles(s, itemsFiles(items));
    install(s, {
      id: idOf(a), kind: 'decl', ...meta(a), rev: 0, at: 0, items, state: freshState(items),
      ...(typeof a.from === 'string' && a.from ? { from: a.from } : {}),
    });
    return '已打开，等用户操作。';
  };

  const open_html: ToolFn = async (s, a) => {
    const html = typeof a.html === 'string' ? a.html : '';
    if (!html.trim()) fail('html 是空的');
    if (html.length > MAX_HTML) fail(`html 太长了（超过 ${MAX_HTML} 个字）`);
    const data = objOf(a.data, 'data');
    if (JSON.stringify(data).length > MAX_DATA) fail('data 太大了');
    const old = s.panels.get(idOf(a));
    const state = freshState([]);
    if (old?.kind === 'html') state.values = old.state.values;   // 同一个 id 重开：用户填过的留着
    install(s, {
      id: idOf(a), kind: 'html', ...meta(a), rev: 0, at: 0, html, data, state,
      ...(typeof a.from === 'string' && a.from ? { from: a.from } : {}),
    });
    return '已打开，等用户操作。';
  };

  const update_panel: ToolFn = async (s, a) => {
    const R = need(s, a.panel, 'decl');
    const items: Item[] = structuredClone(R.items!), st = structuredClone(R.state);
    const before = new Set(itemsFiles(items));
    const added: [string, string][] = [], skipped: string[] = [];
    const itemOf = (o: Args): Item => items.find((i) => same(i.id, o.item)) ?? fail(`没有这一项 ${String(o.item)}`);
    const fieldOf = (o: Args): Field => {
      const it = itemOf(o);
      return it.fields.find((f) => same(f.id, o.field)) ?? (it.fields.length === 1 && o.field === undefined ? it.fields[0]! : fail(`没有字段 ${String(o.field)}`));
    };
    const cell = (it: Item) => (isObj(st.values[it.id]) ? st.values[it.id] as Args : (st.values[it.id] = {}) as Args);
    for (const raw of arrOf(a.ops, 'ops')) {
      if (!isObj(raw)) fail('ops 里每项要是对象');
      const o = raw as Args, op = String(o.op);
      if (op === 'add_option') {
        const f = fieldOf(o), it = itemOf(o), n = parseOpt(o.option, `${it.id}.${f.id}`);
        if (!f.options) fail(`${f.type} 字段没有选项`);
        f.options = [...f.options!.filter((x) => !same(x.id, n.id)), n];
        kindOf(f).check(f, `${it.id}.${f.id}`);
        const c = cell(it);
        if (f.type === 'order') c[f.id] = [...(Array.isArray(c[f.id]) ? c[f.id] as unknown[] : []), n.id];
        added.push([it.id, n.id]); delete st.done[it.id];
      } else if (op === 'remove_option') {
        const f = fieldOf(o), it = itemOf(o);
        f.options = (f.options ?? []).filter((x) => !same(x.id, o.option_id));
        if (!f.options.length) fail('选项不能删光');
        cell(it)[f.id] = kindOf(f).norm(f, cell(it)[f.id]);
      } else if (op === 'set_value') {
        const f = fieldOf(o), it = itemOf(o), key = `${it.id}/${f.id}`;
        if (touchedSince(s, R.id, key)) { skipped.push(`${it.title}${it.fields.length > 1 ? '·' + (f.label || f.id) : ''}`); continue; }
        const k = kindOf(f);
        const nv = k.merge ? k.merge(f, cell(it)[f.id], o.value) : k.norm(f, o.value);
        cell(it)[f.id] = nv;
        // 表格：AI 写进去的行就是新的「原样」，给 AI 的结果只报用户在这之后改的
        if (f.type === 'table') f.rows = (nv as { rows: Row[] }).rows.map(({ _del, ...r }) => r as Row);
      } else if (op === 'set_field') {
        const f = fieldOf(o), it = itemOf(o), rest = objOf(o.value, 'value');
        delete rest.id; delete rest.type; delete rest.value;
        const nf = parseField({ ...f, ...rest, id: f.id, type: f.type, value: f.value }, it.id);
        it.fields[it.fields.indexOf(f)] = nf;
        added.push([it.id, '']);
        const k = kindOf(nf);
        cell(it)[nf.id] = rest.rows !== undefined && k.merge ? k.merge(nf, cell(it)[nf.id], rest.rows) : k.norm(nf, cell(it)[nf.id]);
      } else if (op === 'add_item') {
        const ni = parseItem(o.new_item);
        if (items.some((i) => same(i.id, ni.id))) fail(`已经有项 ${ni.id}`);
        items.push(ni); st.values[ni.id] = defaultValues([ni])[ni.id]!;
      } else if (op === 'remove_item') {
        const it = itemOf(o);
        if (items.length === 1) fail('不能删光，用 close_panel');
        items.splice(items.indexOf(it), 1); delete st.values[it.id]; delete st.done[it.id];
        if (st.focus === it.id) st.focus = items[0]!.id;
      } else if (op === 'set_item_title') {
        itemOf(o).title = text(o.value, 60) || fail('标题是空的');
      } else fail(`不认识的 op：${op.slice(0, 30)}`);
    }
    const fresh = itemsFiles(items).filter((f) => !before.has(f));
    await checkFiles(s, fresh);
    st.sent = 0; R.items = items; R.state = st; R.rev = ++s.seq;
    persist(s, R, { spec: true, state: true, index: true });
    env.emit(s, { k: 'panel', id: R.id, panel: viewOf(R), added });
    return skipped.length ? `已更新。用户在你干活时改过这些，没有覆盖：${skipped.join('、')}。` : '已更新。';
  };

  const update_html: ToolFn = async (s, a) => {
    const R = need(s, a.panel, 'html');
    const html = patchText(R.html ?? '', a.edits);
    if (html.length > MAX_HTML) fail(`html 太长了（超过 ${MAX_HTML} 个字）`);
    const reload = html !== R.html;
    const dataIn = a.data === undefined ? null : objOf(a.data, 'data');
    const data = dataIn ? { ...R.data, ...dataIn } : R.data;
    if (JSON.stringify(data).length > MAX_DATA) fail('data 太大了');
    const live: Args = {}, skipped: string[] = [];
    for (const [k, v] of Object.entries(objOf(a.values, 'values'))) {
      if (!okKey(k)) fail(`values 里的名字不合格：${k.slice(0, 30)}`);
      if (touchedSince(s, R.id, k)) { skipped.push(k); continue; }
      R.state.values[k] = v; live[k] = v;
    }
    R.html = html; R.data = data; R.state.sent = 0;
    if (reload) { R.rev = ++s.seq; s.errs.delete(R.id); }
    persist(s, R, { spec: true, state: true, index: false });
    env.emit(s, { k: 'panel', id: R.id, panel: viewOf(R), ...(reload ? {} : { live: { values: live, ...(dataIn ? { data } : {}) } }) });
    return skipped.length ? `已更新。用户在你干活时改过这些，没有覆盖：${skipped.join('、')}。` : '已更新。';
  };

  const open_saved: ToolFn = async (s, a) => {
    const e = await store.readSaved(String(a.name ?? '')) ?? fail(`没有存过 ${String(a.name).slice(0, 30)}`);
    const common = { id: a.id, title: text(a.title, 60) || e.meta.title, about: e.meta.about, submit: e.submit, from: e.meta.name };
    if (e.meta.kind === 'html') return open_html(s, { ...common, html: patchText(e.html ?? '', a.edits), data: { ...e.data, ...objOf(a.data, 'data') } });
    return open_panel(s, { ...common, items: a.items ?? e.items });
  };

  const read_saved: ToolFn = async (_s, a) => {
    if (a.name === undefined || a.name === '') {
      return (await store.listSaved()).map((e) => ({ name: e.name, title: e.title, kind: e.kind, about: e.about, 用过: e.used }));
    }
    const e = await store.readSaved(String(a.name)) ?? fail(`没有存过 ${String(a.name).slice(0, 30)}`);
    return { name: e.meta.name, kind: e.meta.kind, about: e.meta.about, submit: e.submit, ...(e.meta.kind === 'html' ? { html: e.html, data: e.data } : { items: e.items }) };
  };

  const read_panel: ToolFn = async (s, a) => {
    if (a.source !== undefined && a.source !== '') {
      const p = need(s, a.source);
      return { title: p.title, about: p.about, submit: p.submit, ...(p.kind === 'html' ? { html: p.html, data: p.data } : { items: p.items }), ...(s.errs.get(p.id) ? { 脚本报错: s.errs.get(p.id) } : {}) };
    }
    if (!s.panels.size) return '没有面板';
    return Object.fromEntries(s.order.map((id) => {
      const p = s.panels.get(id)!;
      return [id, { 已提交: !!p.state.sent, ...(s.errs.get(id) ? { 脚本报错: s.errs.get(id) } : {}), 结果: digest(p) }];
    }));
  };

  const close_panel: ToolFn = async (s, a) => {
    const p = need(s, a.panel);
    drop(s, p.id);
    return '已关。';
  };

  return { open_panel, open_html, update_panel, update_html, open_saved, read_saved, read_panel, close_panel };
}
