// 面板存盘：~/.agent-mini/panels/<后端>-<会话 id>/ 里一个面板两个文件（规格、状态各存各的：用户每动一下只重写小的那个），
// 加一个 index.json 记顺序和用户停在哪；panels/_saved/<名字>/ 是「存过的」模板库。
// 所有写盘排成一条队：两次写不会抢同一个文件，退出前 flush 一下就都落盘了。读盘时一律重新检查形状，坏的面板丢掉、不让一个坏文件拖垮会话。
import fsp from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../state.ts';
import { fitState, isObj, parseItems, shapeOf } from './fields.ts';
import { PANEL_ID } from './types.ts';
import type { Item, Kind, PanelRec, SavedMeta, SessionPanels } from './types.ts';

const BACKEND = /^[\w-]{1,32}$/;
const SESSION = /^[\w-]{1,64}$/;
/** 存过的模板的名字：不含斜杠和控制字符，不以点开头 */
export const SAVED_NAME = /^[^./\\\u0000-\u001f][^/\\\u0000-\u001f]{0,39}$/;

export interface SavedFull { meta: SavedMeta; submit: string; items?: Item[]; html?: string; data?: Record<string, unknown> }

export interface PanelStore {
  root: string;
  dirOf(b: string, id: string): string;
  load(b: string, id: string): Promise<SessionPanels | null>;
  savePanel(s: SessionPanels, rec: PanelRec): void;
  saveState(s: SessionPanels, rec: PanelRec): void;
  saveIndex(s: SessionPanels): void;
  removePanel(s: SessionPanels, pid: string): void;
  listSaved(): Promise<SavedMeta[]>;
  readSaved(name: string): Promise<SavedFull | null>;
  /** 提交过的面板存成模板（结构一样的只记次数），返回模板名 */
  archive(rec: PanelRec): Promise<string>;
  flush(): Promise<void>;
}

const json = (v: unknown) => JSON.stringify(v);
async function readJSON(file: string): Promise<unknown> {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) as unknown; } catch { return null; }
}
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const int = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export function createPanelStore(dataDir: string): PanelStore {
  const root = path.join(dataDir, 'panels');
  const savedRoot = path.join(root, '_saved');
  let chain: Promise<void> = Promise.resolve();
  /** 排队写：出错只记一笔（面板丢了不致命，也不能让写盘的错误变成没人接的 rejection） */
  const queue = (fn: () => Promise<void>) => { chain = chain.then(fn).catch((e) => console.warn('panels 写不进去：', (e as Error).message)); };
  const write = (file: string, data: string) => queue(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, data);
  });

  function dirOf(b: string, id: string): string {
    if (!BACKEND.test(b) || !SESSION.test(id)) throw new Error('bad session');
    return path.join(root, `${b}-${id}`);
  }
  const specOf = (rec: PanelRec) => {
    const { state: _state, ...spec } = rec;
    return spec;
  };

  async function readPanel(dir: string, pid: string): Promise<PanelRec | null> {
    const raw = await readJSON(path.join(dir, pid + '.json'));
    if (!isObj(raw) || raw.id !== pid) return null;
    const kind: Kind = raw.kind === 'html' ? 'html' : 'decl';
    const rec: PanelRec = {
      id: pid, kind, title: str(raw.title).slice(0, 60), about: str(raw.about).slice(0, 300), submit: str(raw.submit, '提交').slice(0, 30) || '提交',
      rev: int(raw.rev), at: int(raw.at), state: { values: {}, done: {}, focus: '', sent: 0 },
    };
    if (typeof raw.from === 'string') rec.from = raw.from;
    if (typeof raw.filed === 'string') rec.filed = raw.filed;
    try {
      if (kind === 'html') { rec.html = str(raw.html); rec.data = isObj(raw.data) ? raw.data : {}; }
      else rec.items = parseItems(raw.items);
    } catch (e) { console.warn(`面板 ${pid} 的声明读不了，丢掉：`, (e as Error).message); return null; }
    rec.state = fitState(rec, await readJSON(path.join(dir, pid + '.state.json')));
    return rec;
  }

  async function load(b: string, id: string): Promise<SessionPanels | null> {
    const dir = dirOf(b, id);
    const idx = await readJSON(path.join(dir, 'index.json'));
    if (!isObj(idx)) return null;
    const s: SessionPanels = {
      b, id, cwd: str(idx.cwd), seq: int(idx.seq), cur: '', order: [], panels: new Map(), hands: new Map(), turnAt: 0,
      errs: new Map(), lock: Promise.resolve(), touched: Date.now(),
    };
    const order = Array.isArray(idx.order) ? idx.order.filter((x): x is string => typeof x === 'string' && PANEL_ID.test(x)) : [];
    for (const pid of order.slice(0, 8)) {
      const rec = await readPanel(dir, pid);
      if (rec && !s.panels.has(pid)) { s.panels.set(pid, rec); s.order.push(pid); s.seq = Math.max(s.seq, rec.rev); }
    }
    s.cur = s.panels.has(str(idx.cur)) ? str(idx.cur) : s.order[0] ?? '';
    return s;
  }

  // ---------- 存过的 ----------
  const metaOf = (raw: unknown): SavedMeta | null => {
    if (!isObj(raw) || !SAVED_NAME.test(str(raw.name))) return null;
    return {
      name: str(raw.name), title: str(raw.title), kind: raw.kind === 'html' ? 'html' : 'decl', about: str(raw.about), sig: str(raw.sig),
      used: int(raw.used), made: int(raw.made), last: int(raw.last),
    };
  };
  async function listSaved(): Promise<SavedMeta[]> {
    await chain;   // 排着队还没落盘的写先落了再读
    let ents;
    try { ents = await fsp.readdir(savedRoot, { withFileTypes: true }); } catch { return []; }
    const out: SavedMeta[] = [];
    for (const e of ents) {
      if (!e.isDirectory() || !SAVED_NAME.test(e.name)) continue;
      const m = metaOf(await readJSON(path.join(savedRoot, e.name, 'panel.json')));
      if (m && m.name === e.name) out.push(m);
    }
    return out.sort((a, b) => b.last - a.last);
  }
  async function readSaved(name: string): Promise<SavedFull | null> {
    if (!SAVED_NAME.test(name)) return null;
    await chain;
    const dir = path.join(savedRoot, name);
    const raw = await readJSON(path.join(dir, 'panel.json'));
    const meta = metaOf(raw);
    if (!meta || meta.name !== name || !isObj(raw)) return null;
    const spec = isObj(raw.spec) ? raw.spec : {}, submit = str(spec.submit, '提交').slice(0, 30) || '提交';
    try {
      if (meta.kind === 'html') {
        const data = await readJSON(path.join(dir, 'data.json'));
        return { meta, submit, html: await fsp.readFile(path.join(dir, 'panel.html'), 'utf8'), data: isObj(data) ? data : {} };
      }
      return { meta, submit, items: parseItems(spec.items) };
    } catch { return null; }
  }
  async function archive(rec: PanelRec): Promise<string> {
    const sig = shapeOf(rec), all = await listSaved();
    let e = all.find((x) => x.sig === sig && (rec.kind === 'html' || x.title === rec.title)) ?? all.find((x) => x.name === rec.from && x.sig === sig);
    if (!e) {
      const base = rec.title.replace(/[/\\:.\s\u0000-\u001f]+/g, '-').slice(0, 24) || '面板';
      let name = base, n = 1;
      while (all.some((x) => x.name === name)) name = `${base}-${++n}`;
      e = { name, title: rec.title, kind: rec.kind, about: rec.about, sig, used: 0, made: Date.now(), last: 0 };
    }
    const meta: SavedMeta = { ...e, about: rec.about || e.about, used: e.used + (rec.filed ? 0 : 1), last: Date.now() };
    const dir = path.join(savedRoot, meta.name);
    // 结果（用户选了什么）不进模板：模板只有界面
    const spec = rec.kind === 'decl' ? { submit: rec.submit, items: rec.items } : { submit: rec.submit };
    write(path.join(dir, 'panel.json'), json({ ...meta, spec }));
    if (rec.kind === 'html') { write(path.join(dir, 'panel.html'), rec.html ?? ''); write(path.join(dir, 'data.json'), json(rec.data ?? {})); }
    return meta.name;
  }

  return {
    root, dirOf, load,
    savePanel(s, rec) { write(path.join(dirOf(s.b, s.id), rec.id + '.json'), json(specOf(rec))); },
    saveState(s, rec) { write(path.join(dirOf(s.b, s.id), rec.id + '.state.json'), json(rec.state)); },
    saveIndex(s) { write(path.join(dirOf(s.b, s.id), 'index.json'), json({ v: 1, cwd: s.cwd, seq: s.seq, cur: s.cur, order: s.order })); },
    removePanel(s, pid) {
      const dir = dirOf(s.b, s.id);
      queue(async () => { await Promise.all([fsp.rm(path.join(dir, pid + '.json'), { force: true }), fsp.rm(path.join(dir, pid + '.state.json'), { force: true })]); });
    },
    listSaved, readSaved, archive,
    flush: async () => { await chain; },
  };
}
