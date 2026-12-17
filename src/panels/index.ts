// 面板：每个会话最多 3 个 AI 开出来的临时应用。这里把各块接起来——
//   MCP 服务（给 CLI 的工具）、磁盘存取、页面用的接口（快照 / 存选择 / 提交 / 关 / iframe 页面 / 图片）、SSE 事件。
// 一个会话的所有改动（AI 的工具、页面的存盘）排成一队做，互不踩脚。
import type { PanelAccess } from '../adapters/types.ts';
import type { Panels, PanelRun, PanelSave, PanelSnapshot, PanelSubmitted } from '../contracts.ts';
import { digest, isObj, kindOf } from './fields.ts';
import { frameDoc } from './frame.ts';
import type { FrameAssets } from './frame.ts';
import { createPanelFiles } from './files.ts';
import { createMcp } from './mcp.ts';
import type { TokenRec } from './mcp.ts';
import { panelInstructions } from './prompt.ts';
import { TOOLS, TOOL_NAMES } from './schema.ts';
import { createPanelStore } from './store.ts';
import { createTools, okKey } from './tools.ts';
import type { PanelRec, SessionPanels } from './types.ts';
import { viewOf } from './view.ts';

export const MCP_NAME = 'minipanel';
const MAX_CACHED = 40;
const MAX_VALUES = 300_000;   // 一个 HTML 面板里用户填的东西最多这么大（序列化后）

const httpErr = (code: number, msg: string) => Object.assign(new Error(msg), { code });
const oneLine = (s: string, n = 60) => s.replace(/[\s「」[\]]+/g, ' ').trim().slice(0, n);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface PanelsDeps {
  dataDir: string;
  /** 文件端口的规则（files.resolve） */
  resolveFile(p: string): Promise<string | null>;
  /** 往会话的 SSE 推一个事件 */
  emit(sessionId: string, ev: object): void;
}

export function createPanels(deps: PanelsDeps): Panels {
  const store = createPanelStore(deps.dataDir);
  const panelFile = createPanelFiles(deps.resolveFile);
  const cache = new Map<string, SessionPanels>();
  const emit = (s: SessionPanels, ev: object) => deps.emit(s.id, ev);

  // ---------- 会话的面板（内存里 + 磁盘） ----------
  const keyOf = (b: string, id: string) => `${b}/${id}`;
  function evict(): void {
    if (cache.size <= MAX_CACHED) return;
    const idle = [...cache.entries()].sort((x, y) => x[1].touched - y[1].touched);
    for (const [k] of idle) { if (cache.size <= MAX_CACHED) break; cache.delete(k); }   // 写盘已经排在队里了，丢掉内存里这份不丢数据
  }
  async function existing(b: string, id: string): Promise<SessionPanels | null> {
    const k = keyOf(b, id);
    let s = cache.get(k);
    if (!s) {
      await store.flush();   // 刚被挤出内存的，写盘可能还在队里
      s = cache.get(k) ?? (await store.load(b, id)) ?? undefined;
      if (s) { cache.set(k, s); evict(); }
    }
    if (s) s.touched = Date.now();
    return s ?? null;
  }
  async function ensure(b: string, id: string, cwd: string): Promise<SessionPanels> {
    let s = await existing(b, id);
    if (!s) {
      s = { b, id, cwd, seq: 0, cur: '', order: [], panels: new Map(), hands: new Map(), turnAt: 0, errs: new Map(), lock: Promise.resolve(), touched: Date.now() };
      cache.set(keyOf(b, id), s); evict();
    }
    if (cwd && s.cwd !== cwd) { s.cwd = cwd; if (s.panels.size) store.saveIndex(s); }
    return s;
  }
  function locked<T>(s: SessionPanels, fn: () => Promise<T>): Promise<T> {
    const run = s.lock.then(fn);
    s.lock = run.catch(() => {});
    return run;
  }

  // ---------- 工具 ----------
  const checkFile = async (s: SessionPanels, p: string): Promise<void> => {
    const r = await panelFile(s.cwd, p);
    if ('error' in r) throw new Error(r.error);
  };
  const tools = createTools({ store, emit, checkFile });
  const mcp = createMcp({
    tools: TOOLS,
    instructions: async () => panelInstructions(await store.listSaved()),
    async call(rec: TokenRec, name: string, args: unknown) {
      try {
        if (!Object.hasOwn(tools, name)) throw new Error('没有这个工具');
        if (!rec.id) throw new Error('会话还没建好，稍等一下再试');
        if (!isObj(args)) throw new Error('参数要是对象');
        const s = await ensure(rec.b, rec.id, rec.cwd);
        s.turnAt = rec.at;
        const r = await locked(s, () => tools[name]!(s, args));
        return { text: typeof r === 'string' ? r : JSON.stringify(r), isError: false };
      } catch (e) { return { text: (e as Error).message, isError: true }; }
    },
  });

  async function begin(b: string, id: string | null, cwd: string): Promise<PanelRun> {
    await mcp.listen();
    const t = mcp.issue({ b, id, cwd, at: Date.now() });
    const access: PanelAccess = { name: MCP_NAME, url: t.url, tools: TOOL_NAMES, instructions: panelInstructions(await store.listSaved()) };
    return { access, bind: (sid) => { t.rec.id = sid; }, end: t.revoke };
  }

  // ---------- 页面用的接口 ----------
  const buckets = new Map<string, { n: number; at: number }>();
  /** 每个会话一个令牌桶：页面正常每秒不到 5 次存盘，突发 40 次，再多就是出了问题 */
  function allow(b: string, id: string): void {
    const k = keyOf(b, id), now = Date.now(), cur = buckets.get(k) ?? { n: 40, at: now };
    cur.n = Math.min(40, cur.n + (now - cur.at) / 50); cur.at = now;
    if (cur.n < 1) throw httpErr(429, '存得太频繁了，慢一点');
    cur.n -= 1; buckets.set(k, cur);
    if (buckets.size > 200) for (const [x, v] of buckets) if (now - v.at > 60e3) buckets.delete(x);
  }

  async function snapshot(b: string, id: string): Promise<PanelSnapshot> {
    const s = await existing(b, id);
    if (!s) return { panels: [], cur: '' };
    return { panels: s.order.map((pid) => viewOf(s.panels.get(pid)!, s.errs.get(pid))), cur: s.cur };
  }

  /** 把页面发来的改动并进状态；返回要广播给别的设备的那一份（实际生效的） */
  function applySave(s: SessionPanels, save: PanelSave): void {
    let curChanged = false;
    if (typeof save.cur === 'string' && save.cur !== s.cur && s.panels.has(save.cur)) { s.cur = save.cur; curChanged = true; }
    const from = typeof save.from === 'string' ? save.from.slice(0, 40) : '';
    for (const [pid, d] of Object.entries(isObj(save.panels) ? save.panels : {}).slice(0, 8)) {
      const rec = s.panels.get(pid);
      if (!rec || !isObj(d)) continue;
      const hands = s.hands.get(pid) ?? new Map<string, number>();
      s.hands.set(pid, hands);
      const out: Record<string, unknown> = { k: 'pstatus', id: pid, from };
      let valuesChanged = false, any = false;
      const st = rec.state;
      if (rec.kind === 'decl') {
        const applied: Record<string, Record<string, unknown>> = {};
        for (const [iid, fv] of Object.entries(isObj(d.v) ? d.v : {})) {
          const it = rec.items!.find((i) => i.id === iid);
          if (!it || !isObj(fv)) continue;
          const row = (isObj(st.values[iid]) ? st.values[iid] : (st.values[iid] = {})) as Record<string, unknown>;
          for (const [fid, val] of Object.entries(fv)) {
            const f = it.fields.find((x) => x.id === fid);
            if (!f) continue;
            const k = kindOf(f), nv = k.merge ? k.merge(f, row[fid], val) : k.norm(f, val);
            if (same(nv, row[fid])) continue;
            row[fid] = nv; hands.set(`${iid}/${fid}`, Date.now());
            (applied[iid] ??= {})[fid] = nv; valuesChanged = true;
          }
        }
        if (valuesChanged) out.v = applied;
        const doneOut: Record<string, number> = {};
        for (const [iid, on] of Object.entries(isObj(d.done) ? d.done : {})) {
          if (!rec.items!.some((i) => i.id === iid)) continue;
          if (on && !st.done[iid]) { st.done[iid] = 1; doneOut[iid] = 1; }
          else if (!on && st.done[iid]) { delete st.done[iid]; doneOut[iid] = 0; }
        }
        if (Object.keys(doneOut).length) { out.done = doneOut; any = true; }
        if (typeof d.focus === 'string' && d.focus !== st.focus && rec.items!.some((i) => i.id === d.focus)) { st.focus = d.focus; out.focus = d.focus; any = true; }
      } else {
        const applied: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(isObj(d.values) ? d.values : {})) {
          if (!okKey(k) || same(val, st.values[k])) continue;
          st.values[k] = val; hands.set(k, Date.now()); applied[k] = val; valuesChanged = true;
        }
        if (JSON.stringify(st.values).length > MAX_VALUES) throw httpErr(413, '面板里的东西太多了');
        if (valuesChanged) out.values = applied;
      }
      if ((valuesChanged || out.done) && st.sent) { st.sent = 0; out.sent = 0; any = true; }
      if (typeof d.err === 'string' && d.err) s.errs.set(pid, d.err.slice(0, 300));
      if (valuesChanged || any) {
        store.saveState(s, rec);
        emit(s, out);
      }
    }
    if (curChanged) store.saveIndex(s);
  }

  async function save(b: string, id: string, body: PanelSave): Promise<void> {
    const s = await existing(b, id);
    if (!s) return;
    allow(b, id);
    await locked(s, async () => { applySave(s, body); });
  }

  function messageOf(rec: PanelRec, name: string): string {
    let where = '';
    if (rec.kind === 'decl' && (rec.items?.length ?? 0) > 1) {
      const it = rec.items!.find((i) => i.id === rec.state.focus);
      if (it) where = `；用户当前停在「${oneLine(it.title)}」（${it.id}）`;
    }
    let res = JSON.stringify(digest(rec));
    let tag = '结果';
    if (res.length > 12000) { res = res.slice(0, 12000); tag = '结果（太长，只给了开头）'; }
    return `[面板 ${rec.id}「${oneLine(rec.title)}」：用户点了「${oneLine(rec.submit, 20)}」提交${name ? `，已存档为「${oneLine(name)}」` : ''}${where}]\n${tag}：${res}`;
  }

  async function submit(b: string, id: string, pid: string, body: PanelSave): Promise<PanelSubmitted> {
    const s = await existing(b, id);
    const rec = s?.panels.get(pid);
    if (!s || !rec) throw httpErr(404, '没有这个面板');
    allow(b, id);
    return locked(s, async () => {
      applySave(s, body);
      if (rec.state.sent) throw httpErr(409, '这个面板已经提交过了');
      rec.state.sent = 1;
      let name = '';
      try { name = await store.archive(rec); rec.filed = name; store.savePanel(s, rec); }
      catch (e) { console.warn('面板存档失败：', (e as Error).message); }
      store.saveState(s, rec);
      emit(s, { k: 'pstatus', id: pid, from: typeof body.from === 'string' ? body.from.slice(0, 40) : '', sent: 1, filed: name || undefined });
      return { text: messageOf(rec, name), name, panel: pid };
    });
  }
  /** 提交后消息没发出去：把「已提交」撤回，用户可以再点 */
  async function unsubmit(b: string, id: string, pid: string): Promise<void> {
    const s = await existing(b, id);
    const rec = s?.panels.get(pid);
    if (!s || !rec) return;
    await locked(s, async () => { rec.state.sent = 0; store.saveState(s, rec); emit(s, { k: 'pstatus', id: pid, from: '', sent: 0 }); });
  }

  async function closePanel(b: string, id: string, pid: string): Promise<boolean> {
    const s = await existing(b, id);
    if (!s || !s.panels.has(pid)) return false;
    allow(b, id);
    await locked(s, async () => {
      s.panels.delete(pid); s.order = s.order.filter((x) => x !== pid); s.hands.delete(pid); s.errs.delete(pid);
      if (s.cur === pid) s.cur = s.order[0] ?? '';
      store.removePanel(s, pid); store.saveIndex(s);
      emit(s, { k: 'pclose', id: pid });
    });
    return true;
  }

  async function frame(b: string, id: string, pid: string, assets: FrameAssets): Promise<string | null> {
    const rec = (await existing(b, id))?.panels.get(pid);
    return rec && rec.kind === 'html' ? frameDoc(rec, assets) : null;
  }
  async function file(b: string, id: string, p: string) {
    const s = await existing(b, id);
    if (!s) return { error: '没有面板' };
    return panelFile(s.cwd, p);
  }

  return {
    async listen() { await mcp.listen(); },
    async close() { await mcp.close(); await store.flush(); },
    begin, snapshot, save, submit, unsubmit, closePanel, frame, file,
    liveTokens: () => mcp.live(),
    saved: () => store.listSaved(),
    flush: () => store.flush(),
  };
}
