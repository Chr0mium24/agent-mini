// 声明式面板的字段类型表。每种类型在这里说清四件事：
//   check  声明对不对（AI 写的，不信任）
//   norm   任何来源的值（默认值、AI 的 set_value、用户存的）进来都先过它，变成这个类型的标准形状
//   merge  新值怎么并到旧值上（默认 = 直接换成 norm 后的新值；表格要按行 id 合并）
//   brief  给 AI 看的结果：只写结果，不写界面
// 加一种新类型：在这里登记一条，再在 public/js/panel/fields/ 里写页面上的那一个（做法见 docs/architecture.md「给面板加一种字段类型」）。
import crypto from 'node:crypto';
import type { Column, Field, Item, Opt, PanelRec, PanelState, Row } from './types.ts';

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const same = (a: unknown, b: unknown): boolean => String(a) === String(b);
function fail(where: string, msg: string): never { throw new Error(`${where}：${msg}`); }
const clipStr = (v: unknown, n: number): string => String(v ?? '').slice(0, n);
const numOf = (v: unknown, where: string, what: string): number => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return fail(where, `${what} 需要数字`);
  return n;
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const BAD_KEY = /^(__proto__|constructor|prototype)$/;
/** 项、字段、选项、行、列的 id：不含空白和斜杠，不撞原型上的名字 */
export function cleanId(v: unknown, where: string): string {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > 40 || /[\s/\\\u0000-\u001f]/.test(s) || BAD_KEY.test(s)) return fail(where, `id 不合格（1–40 个字，不含空白和斜杠）：${clipStr(v, 20)}`);
  return s;
}

export const MAX = { items: 40, fields: 12, options: 100, columns: 20, rows: 500, text: 5000, boxes: 12 };

export interface FieldKind {
  /** 一句话说明，拼进工具的说明里给 AI 看 */
  doc: string;
  check(f: Field, where: string): void;
  norm(f: Field, v: unknown): unknown;
  merge?(f: Field, old: unknown, v: unknown): unknown;
  brief(f: Field, v: unknown): unknown;
  /** 声明里引用的本机文件（要过文件规则） */
  files?(f: Field): string[];
}

// ---------- 选项类 ----------
const ids = (f: Field) => (f.options ?? []).map((o) => o.id);
function pickNorm(f: Field, v: unknown): unknown {
  const all = ids(f);
  if (f.multiple) {
    const out: string[] = [];
    for (const x of ([] as unknown[]).concat(v ?? [])) { const s = String(x); if (all.includes(s) && !out.includes(s)) out.push(s); }
    return f.max && out.length > f.max ? out.slice(0, f.max) : out;
  }
  return v != null && all.includes(String(v)) ? String(v) : all[0];
}
function needOptions(f: Field, where: string, src = false): void {
  if (!f.options?.length) fail(where, '没有 options');
  if (new Set(ids(f)).size !== f.options!.length) fail(where, 'options 里有重复的 id');
  if (src) for (const o of f.options!) if (!o.src) fail(where, `选项 ${o.id} 没有 src`);
}
const srcs = (f: Field) => (f.options ?? []).flatMap((o) => (o.src ? [o.src] : []));
const optOf = (f: Field, id: unknown) => f.options?.find((o) => same(o.id, id));

const choice: FieldKind = {
  doc: 'choice 选项（multiple 可多选；option 可带 color 色块、note 小字）',
  check: (f, w) => needOptions(f, w),
  norm: pickNorm,
  brief(f, v) {
    const o = !f.multiple && optOf(f, v);
    return o && o.color ? { 选: v, color: o.color } : v;
  },
};
const images: FieldKind = {
  doc: 'images 看大图对比着挑（option.src 是图片；multiple 可多选，max = 最多选几张）',
  check: (f, w) => needOptions(f, w, true),
  norm: pickNorm,
  files: srcs,
  brief: (f, v) => (f.multiple ? ([] as unknown[]).concat(v).map((i) => ({ 选: i, src: optOf(f, i)?.src })) : { 选: v, src: optOf(f, v)?.src }),
};
const order: FieldKind = {
  doc: 'order 拖动排序（option 可带图片 src）',
  check: (f, w) => needOptions(f, w),
  norm(f, v) {
    const all = ids(f), keep: string[] = [];
    for (const x of ([] as unknown[]).concat(v ?? [])) { const s = String(x); if (all.includes(s) && !keep.includes(s)) keep.push(s); }
    return [...keep, ...all.filter((i) => !keep.includes(i))];
  },
  files: srcs,
  brief: (_f, v) => v,
};

// ---------- 简单的值 ----------
const slider: FieldKind = {
  doc: 'slider 滑块（min / max / step / unit）',
  check(f, w) { if ((f.min ?? 0) >= (f.max ?? 100)) fail(w, 'min 要小于 max'); if (f.step !== undefined && !(f.step > 0)) fail(w, 'step 要大于 0'); },
  norm(f, v) { const n = typeof v === 'number' && Number.isFinite(v) ? v : Number(v); return clamp(Number.isFinite(n) ? n : f.min ?? 0, f.min ?? 0, f.max ?? 100); },
  brief: (_f, v) => v,
};
const toggle: FieldKind = { doc: 'toggle 开关', check() {}, norm: (_f, v) => !!v, brief: (_f, v) => v };
const text: FieldKind = {
  doc: 'text 一行文字',
  check() {},
  norm: (_f, v) => (typeof v === 'string' ? v.slice(0, MAX.text) : v == null ? '' : clipStr(v, MAX.text)),
  brief: (_f, v) => v,
};

// ---------- 圈选 ----------
interface Box { x: number; y: number; w: number; h: number; note?: string }
interface RegionVal { size: [number, number]; boxes: Box[] }
const region: FieldKind = {
  doc: 'region 在一张图上圈位置（src 是底图；max = 最多几个框；每个框可写一句说明；坐标是原图像素）',
  check(f, w) { if (!f.src) fail(w, 'region 要有 src（底图）'); },
  norm(f, v) {
    const o = isObj(v) ? v : {};
    const raw = Array.isArray(v) ? v : Array.isArray(o.boxes) ? o.boxes : [];
    const sz = Array.isArray(o.size) ? o.size : [];
    const boxes: Box[] = [];
    for (const b of raw.slice(0, Math.min(f.max ?? MAX.boxes, MAX.boxes))) {
      if (!isObj(b)) continue;
      const [x, y, w, h] = [b.x, b.y, b.w, b.h].map((n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0));
      const box: Box = { x: x!, y: y!, w: w!, h: h! };
      if (typeof b.note === 'string' && b.note) box.note = b.note.slice(0, 200);
      boxes.push(box);
    }
    const size: [number, number] = [Number(sz[0]) > 0 ? Number(sz[0]) : 0, Number(sz[1]) > 0 ? Number(sz[1]) : 0];
    return { size, boxes } satisfies RegionVal;
  },
  files: (f) => (f.src ? [f.src] : []),
  brief(_f, v) { const r = v as RegionVal; return { 原图尺寸: r.size, 框: r.boxes }; },
};

// ---------- 表格 ----------
interface TableVal { rows: Row[] }
const cell = (v: unknown): unknown => (typeof v === 'string' ? v.slice(0, 2000) : typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' || v === null ? v : v === undefined ? undefined : clipStr(v, 2000));
function cleanRow(f: Field, r: unknown, i: number): Row {
  const src = isObj(r) ? r : {};
  const row: Row = { id: String(src.id ?? 'r' + i) };
  for (const c of f.columns ?? []) { const v = cell(src[c.id]); if (v !== undefined) row[c.id] = v; }
  if (Array.isArray(src.flag)) row.flag = src.flag.map(String).slice(0, MAX.columns);
  if (src._del === true) row._del = true;
  return row;
}
const rowsOf = (f: Field, v: unknown): Row[] => {
  const raw = Array.isArray(v) ? v : isObj(v) && Array.isArray(v.rows) ? v.rows : f.rows ?? [];
  return raw.slice(0, MAX.rows).map((r, i) => cleanRow(f, r, i));
};
const table: FieldKind = {
  doc: 'table 可改的表格，用来核对一批数据（columns 写列，rows 写每行 {id, 各列的值, flag:[你拿不准的列 id]}；addable 允许加行，fixed 不许删行）',
  check(f, w) { if (!f.columns?.length) fail(w, '没有 columns'); },
  norm: (f, v) => ({ rows: rowsOf(f, v) }) satisfies TableVal,
  // 数组 = 只给要改的行（按 id 合并，没有的行追加）；{rows} = 整张换掉
  merge(f, old, v) {
    if (!Array.isArray(v)) return table.norm(f, v);
    const cur = (old as TableVal | undefined)?.rows ?? [];
    const patch = v.filter(isObj);
    const rows = cur.map((r) => ({ ...r, ...patch.find((x) => same(x.id, r.id)) }));
    for (const x of patch) if (!cur.some((r) => same(r.id, x.id))) rows.push(x as Row);
    return table.norm(f, { rows });
  },
  brief(f, v) {
    const base = new Map((f.rows ?? []).map((r, i) => [String(r.id ?? 'r' + i), r]));
    const d: { 改: unknown[]; 加: unknown[]; 删: string[] } = { 改: [], 加: [], 删: [] };
    for (const { flag: _flag, ...r } of (v as TableVal).rows) {
      const b = base.get(String(r.id));
      if (r._del) d.删.push(r.id);
      else if (!b) d.加.push(r);
      else {
        const c = Object.fromEntries(Object.entries(r).filter(([k, x]) => k !== 'id' && JSON.stringify(x) !== JSON.stringify(b[k])));
        if (Object.keys(c).length) d.改.push({ id: r.id, ...c });
      }
    }
    return d.改.length + d.加.length + d.删.length ? d : '没改动';
  },
};

export const KINDS: Record<string, FieldKind> = { choice, slider, toggle, text, images, order, region, table };
export const kindOf = (f: Field): FieldKind => KINDS[f.type] ?? fail(`字段 ${f.id}`, `不认识的类型 ${f.type}`);

// ---------- 声明的解析：AI 给的 JSON → 干净的 Field / Item ----------
export function parseOpt(raw: unknown, where: string): Opt {
  if (typeof raw === 'string' || typeof raw === 'number') return { id: cleanId(raw, where), label: String(raw) };
  if (!isObj(raw)) return fail(where, '选项要是对象');
  const o: Opt = { id: cleanId(raw.id, where) };
  if (raw.label !== undefined) o.label = clipStr(raw.label, 80);
  if (raw.note !== undefined) o.note = clipStr(raw.note, 120);
  if (typeof raw.color === 'string' && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(raw.color)) o.color = raw.color;
  if (typeof raw.src === 'string' && raw.src) o.src = raw.src.slice(0, 500);
  return o;
}
function parseColumn(raw: unknown, where: string): Column {
  if (!isObj(raw)) return fail(where, '列要是对象');
  const c: Column = { id: cleanId(raw.id, where) };
  if (raw.label !== undefined) c.label = clipStr(raw.label, 40);
  const t = raw.type;
  if (t === 'text' || t === 'number' || t === 'check' || t === 'choice') c.type = t;
  else if (t !== undefined) fail(where, `列类型只能是 text / number / check / choice：${clipStr(t, 20)}`);
  if (raw.readonly === true) c.readonly = true;
  if (c.type === 'choice') c.options = (Array.isArray(raw.options) ? raw.options : []).slice(0, MAX.options).map((o) => parseOpt(o, where));
  return c;
}
export function parseField(raw: unknown, where: string): Field {
  if (!isObj(raw)) return fail(where, '字段要是对象');
  const id = cleanId(raw.id, where), w = `${where}.${id}`;
  const type = String(raw.type ?? '');
  if (!KINDS[type]) fail(w, `type 要是 ${Object.keys(KINDS).join(' / ')} 之一，不认识 ${clipStr(type, 20)}`);
  const f: Field = { id, type };
  if (raw.label !== undefined) f.label = clipStr(raw.label, 80);
  for (const k of ['max', 'min', 'step'] as const) if (raw[k] !== undefined) f[k] = numOf(raw[k], w, k);
  if (raw.unit !== undefined) f.unit = clipStr(raw.unit, 12);
  if (raw.multiple === true) f.multiple = true;
  if (raw.addable === true) f.addable = true;
  if (raw.fixed === true) f.fixed = true;
  if (typeof raw.src === 'string' && raw.src) f.src = raw.src.slice(0, 500);
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || raw.options.length > MAX.options) fail(w, `options 要是数组，最多 ${MAX.options} 个`);
    f.options = (raw.options as unknown[]).map((o) => parseOpt(o, w));
  }
  if (raw.columns !== undefined) {
    if (!Array.isArray(raw.columns) || raw.columns.length > MAX.columns) fail(w, `columns 要是数组，最多 ${MAX.columns} 列`);
    f.columns = (raw.columns as unknown[]).map((c) => parseColumn(c, w));
  }
  if (raw.rows !== undefined) {
    if (!Array.isArray(raw.rows) || raw.rows.length > MAX.rows) fail(w, `rows 要是数组，最多 ${MAX.rows} 行`);
    f.rows = (raw.rows as unknown[]).map((r, i) => cleanRow({ ...f, columns: f.columns }, r, i));
  }
  if (raw.value !== undefined) f.value = raw.value;
  kindOf(f).check(f, w);
  f.value = kindOf(f).norm(f, f.value);   // 默认值先规范一遍：存下来的就是标准形状
  return f;
}
export function parseItem(raw: unknown, where = '项'): Item {
  if (!isObj(raw)) return fail(where, '要是对象');
  const id = cleanId(raw.id, where), w = `${where} ${id}`;
  const title = clipStr(raw.title, 60).trim();
  if (!title) fail(w, '没有 title');
  if (!Array.isArray(raw.fields) || !raw.fields.length) fail(w, '没有 fields');
  if (raw.fields.length > MAX.fields) fail(w, `fields 最多 ${MAX.fields} 个`);
  const fields = (raw.fields as unknown[]).map((f) => parseField(f, w));
  if (new Set(fields.map((f) => f.id)).size !== fields.length) fail(w, 'fields 里有重复的 id');
  return { id, title, fields };
}
export function parseItems(raw: unknown): Item[] {
  if (!Array.isArray(raw) || !raw.length) return fail('items', '是空的');
  if (raw.length > MAX.items) fail('items', `最多 ${MAX.items} 项`);
  const items = raw.map((x) => parseItem(x));
  if (new Set(items.map((i) => i.id)).size !== items.length) fail('items', '有重复的项 id');
  return items;
}

/** 这个字段声明里引用的本机文件 */
export const fieldFiles = (f: Field): string[] => kindOf(f).files?.(f) ?? [];
export const itemsFiles = (items: Item[]): string[] => items.flatMap((i) => i.fields.flatMap(fieldFiles));

// ---------- 状态 ----------
export function defaultValues(items: Item[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(items.map((it) => [it.id, Object.fromEntries(it.fields.map((f) => [f.id, kindOf(f).norm(f, f.value)]))]));
}
export const freshState = (items: Item[]): PanelState => ({ values: defaultValues(items), done: {}, focus: items[0]?.id ?? '', sent: 0 });
export const itemValues = (st: PanelState, id: string): Record<string, unknown> => (isObj(st.values[id]) ? st.values[id] as Record<string, unknown> : {});

/** 把存下来的状态对齐到现在的声明（删掉没有的项和字段，补上新的），HTML 面板只收对象 */
export function fitState(rec: Pick<PanelRec, 'kind' | 'items'>, st: unknown): PanelState {
  const s = isObj(st) ? st : {};
  const done: Record<string, 1> = {};
  if (isObj(s.done)) for (const k of Object.keys(s.done)) if (s.done[k]) done[k] = 1;
  const sent = s.sent ? 1 : 0;
  if (rec.kind === 'html') return { values: isObj(s.values) ? s.values : {}, done: {}, focus: '', sent };
  const items = rec.items ?? [];
  const values = defaultValues(items);
  const old = isObj(s.values) ? s.values : {};
  for (const it of items) {
    const o = isObj(old[it.id]) ? old[it.id] as Obj : {};
    for (const f of it.fields) if (f.id in o) (values[it.id] as Obj)[f.id] = kindOf(f).norm(f, o[f.id]);
  }
  for (const k of Object.keys(done)) if (!items.some((i) => i.id === k)) delete done[k];
  const focus = typeof s.focus === 'string' && items.some((i) => i.id === s.focus) ? s.focus : items[0]?.id ?? '';
  return { values, done, focus, sent };
}

// ---------- 给 AI 看的结果 ----------
const JSON_CAP = 12000;
export function digest(rec: PanelRec): unknown {
  if (rec.kind === 'html') {
    const s = JSON.stringify(rec.state.values, (_k, v: unknown) => (typeof v === 'number' ? +v.toFixed(3) : v));
    return s.length > JSON_CAP ? { 太长只给开头: s.slice(0, JSON_CAP) } : JSON.parse(s);
  }
  return {
    项: (rec.items ?? []).map((it) => ({
      id: it.id, 已定: !!rec.state.done[it.id],
      ...Object.fromEntries(it.fields.map((f) => [f.id, kindOf(f).brief(f, itemValues(rec.state, it.id)[f.id] ?? kindOf(f).norm(f, f.value))])),
    })),
  };
}

// ---------- 存档签名：结构一样的面板只记次数 ----------
export function shapeOf(rec: Pick<PanelRec, 'kind' | 'html' | 'items'>): string {
  const h = crypto.createHash('sha1');
  if (rec.kind === 'html') h.update(rec.html ?? '');
  else {
    const per = (rec.items ?? []).map((i) => JSON.stringify(i.fields.map((f) => [f.type, f.label || '', (f.columns ?? []).map((c) => c.id), !!f.multiple])));
    h.update(JSON.stringify([...new Set(per)]));
  }
  return h.digest('hex').slice(0, 10);
}
