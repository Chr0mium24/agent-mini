// 合并各适配器的会话列表，读一个会话。哪个会话归哪个后端：从网页新建的看 state，其余依次问各适配器 find。
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Adapter, Capabilities, Effort, SessionSummary, Transcript } from './adapters/types.ts';
import type { SessionView, Sessions, State } from './contracts.ts';
import { pubQueue } from './runs.ts';
import type { RunTable } from './runs.ts';

const home = os.homedir();
const LIST_TTL = 2500;

export interface BackendInfo {
  id: string; name: string; caps: Capabilities;
  models: [string, string][];
  def: { model: string | null; effort: Effort | null };
}
/** 页面启动时和会话列表里都带一份：转盘里有哪些模型、默认用哪个 */
export async function backendInfos(adapters: Adapter[]): Promise<BackendInfo[]> {
  return Promise.all(adapters.map(async (a) => {
    const m = await a.models().catch((e: unknown) => { console.warn('models', a.id, (e as Error).message); return null; });
    const models = (m?.models ?? []).map((x): [string, string] => [x.id, x.label]);
    return { id: a.id, name: a.name, caps: a.caps, models, def: m?.def ?? { model: null, effort: null } };
  }));
}

// 临时目录里的会话（各种工具起的一次性会话）不进列表；从网页新建的、适配器自己给了组的不受这条管
const hiddenCwd = (c: string | null) => !c || /^\/(private\/)?(tmp|var)(\/|$)/.test(c);
const label = (c: string | null) => !c || c === home ? '~' : path.basename(c);
const isDir = (c: string) => fsp.stat(c).then((s) => s.isDirectory(), () => false);

interface ListItem {
  id: string; b: string; t: string; g: string; m: number; c: string;
  f?: string; app?: 1; r?: 1 | 2;
}
interface ListCache { items: ListItem[]; folders: { cwd: string; l: string }[]; backends: BackendInfo[] }

export interface SessionsDeps { adapters: Adapter[]; state: State; table: RunTable }

export function createSessions(deps: SessionsDeps): Sessions & { invalidate(): void } {
  const { adapters, state, table } = deps;
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const mineOf = (id: string) => state.data.mine[id];
  const found = new Map<string, string>();   // 会话 id → 后端 id（find 问出来的）

  let cache: ListCache | null = null, cacheAt = 0, building: Promise<ListCache> | null = null;
  let gen = 0;   // invalidate 一次加一：invalidate 之前开始建的列表是旧的，不能当缓存

  async function build(): Promise<ListCache> {
    const items: ListItem[] = [];
    const folders = new Map<string, number>();
    const seen = new Set<string>();
    // 各后端并行问；一个后端出错不影响别的
    await Promise.all(adapters.map(async (a) => {
      let list: SessionSummary[];
      try { list = await a.list((id) => { const m = mineOf(id); return m && m.b === a.id ? m : undefined; }); }
      catch (e) { console.error('list', a.id, (e as Error).message); return; }
      for (const s of list) {
        const mine = mineOf(s.id);
        const own = !!mine && mine.b === a.id;
        if (!own && !s.group && hiddenCwd(s.cwd)) continue;
        const cwd = s.cwd || (own ? mine.cwd : '') || home;
        const it: ListItem = {
          id: s.id, b: a.id, t: (s.title || (own ? mine.title : '') || '(无标题)').replace(/\s+/g, ' ').trim(),
          g: s.group || label(cwd), m: Math.round(s.mtimeMs), c: cwd,
        };
        if (s.group) { it.app = 1; if (cwd !== home) it.f = label(cwd); }
        if (table.has(s.id)) it.r = 1; else if (table.busyElsewhere(s.id, s.mtimeMs)) it.r = 2;   // 2 = 别的程序在跑
        items.push(it); seen.add(s.id);
        if (!hiddenCwd(cwd)) { const t = folders.get(cwd); if (!t || t < s.mtimeMs) folders.set(cwd, s.mtimeMs); }
      }
    }));
    // 新建后还没写盘的会话：适配器的列表里还没有，但正在跑
    for (const [id, m] of Object.entries(state.data.mine)) {
      if (!seen.has(id) && table.has(id)) items.push({ id, b: m.b, t: m.title, g: label(m.cwd), m: m.at, r: 1, c: m.cwd });
    }
    items.sort((x, y) => y.m - x.m);
    // 新会话的文件夹建议：最近用过的；已经删掉的、别的机器上的不列
    const top = [...folders.entries()].sort((x, y) => y[1] - x[1]).slice(0, 30);
    const alive = (await Promise.all(top.map(async ([c]) => ((await isDir(c)) ? c : null)))).filter((c): c is string => !!c);
    const folderList = [home, ...alive.filter((c) => c !== home)].slice(0, 10).map((c) => ({ cwd: c, l: c === home ? '~' : c.replace(home + '/', '') }));
    return { items, folders: folderList, backends: await backendInfos(adapters) };
  }

  async function list(): Promise<object> {
    let res = cache;
    if (!res || Date.now() - cacheAt >= LIST_TTL) {
      const g = gen;
      if (!building) { const b = build().finally(() => { if (building === b) building = null; }); building = b; }
      res = await building;
      if (g === gen) { cache = res; cacheAt = Date.now(); }
    }
    // 额度变得勤，不跟着缓存走
    return { ...res, quota: state.data.quota };
  }

  async function adapterOf(id: string): Promise<Adapter | null> {
    const m = mineOf(id);
    if (m) return byId.get(m.b) ?? null;
    const hit = found.get(id);
    if (hit && byId.has(hit)) return byId.get(hit)!;
    for (const a of adapters) {
      if (await a.find(id).catch(() => null)) { found.set(id, a.id); return a; }
    }
    return null;
  }

  async function findFile(id: string): Promise<string | null> {
    const a = await adapterOf(id);
    return a ? a.find(id).catch(() => null) : null;
  }

  async function read(id: string, end?: number): Promise<SessionView> {
    const run = table.get(id), mine = mineOf(id);
    const a = await adapterOf(id);
    let tr: Transcript | null = null;
    if (a) {
      try { tr = await a.read(id, { end, cut: run ? run.startOff : undefined }); }
      // 刚从网页新建、文件还没写出来：当作空会话，页面马上要读它
      catch (e) { if (!(mine && !(await a.find(id).catch(() => null)))) throw e; }
    }
    const b = a?.id ?? mine?.b ?? adapters[0]?.id ?? '';
    const base: Transcript = tr ?? { items: [], start: 0, title: '', cwd: null, model: null, effort: null, ctx: null, wrap: null, mtimeMs: null };
    const view: SessionView = {
      ...base, id, b,
      cwd: base.cwd || mine?.cwd || null,
      title: base.title || mine?.title || '',
      quota: state.data.quota[b] ?? base.quota ?? null,
    };
    if (base.mtimeMs && table.busyElsewhere(id, base.mtimeMs)) view.ext = Math.round(base.mtimeMs);
    if (run) { view.running = true; view.status = run.status; view.sdet = run.detail; view.live = run.live; view.tok = run.tok; view.queue = pubQueue(run); }
    return view;
  }

  return { adapters, list, read, adapterOf, findFile, invalidate() { cache = null; building = null; gen++; } };
}
