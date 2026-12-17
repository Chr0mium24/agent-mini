// 跑一轮：每条消息起一个 CLI 进程，跑完就退。这里管状态、排队、立即发送、停止，以及把进展用 SSE 推给页面。
// 后端的差别全在适配器里；主体只认 Adapter 接口。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import { EFFORTS } from './adapters/types.ts';
import type { Adapter, Effort, ImageFile, ImageRef, Quota, RunEvents, StatusKey } from './adapters/types.ts';
import type { Media, PanelRun, Panels, Sessions, State } from './contracts.ts';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXT_MS = 25000;       // 会话文件这么久内被别的进程写过 = 电脑上正在跑
const CID_KEEP = 1800e3;    // 网页发来的消息 cid 记半小时：重发同一条时认出来
const QUOTA_TTL = 60e3;
const CLOSE_GRACE = 100;    // 进程退出后等会话 id 的宽限（毫秒）     // 每个后端额度最多一分钟主动问一次

export interface QueueItem { qid: string; cid: string; t: string; images: string[]; im: ImageRef[]; model?: string; effort?: Effort; ultra: boolean }
export interface Run {
  id: string;               // 新会话在适配器报出 id 之前是空的
  b: string;
  adapter: Adapter;
  proc: ChildProcess | null;
  cwd: string;
  model?: string; effort?: Effort; ultra: boolean;
  status: StatusKey; detail: string; live: string; err: string;
  ended: boolean; stopped: boolean; dropQueue: boolean; closed: boolean;
  /** 进程先退出了、会话 id 还没到：记下退出原因，id 到了再补做收尾 */
  pendingClose?: string;
  /** 这一轮的面板入口（MCP 口令）；这一轮完了作废 */
  panel: PanelRun | null;
  startOff: number; tok: number; queue: QueueItem[];
}

/** 正在跑的会话表：runs 和 sessions 都要看，所以单独建一个，两边各拿一份引用 */
export interface RunTable {
  runs: Map<string, Run>;
  has(id: string): boolean;
  get(id: string): Run | undefined;
  markEnded(id: string): void;
  /** 会话文件刚被别的程序写过：电脑上的终端 / 桌面 App 在跑。我们自己写的不算（run 跑完后 1 秒内的写入） */
  busyElsewhere(id: string, mtimeMs: number): boolean;
}
export function createRunTable(): RunTable {
  const runs = new Map<string, Run>();
  const endedAt = new Map<string, number>();   // id → 本服务最后一次跑完的时间；那之前的写入是自己写的
  return {
    runs,
    has: (id) => runs.has(id),
    get: (id) => runs.get(id),
    markEnded(id) {
      const now = Date.now();
      endedAt.set(id, now);
      for (const [k, t] of endedAt) if (now - t > 3600e3) endedAt.delete(k);
    },
    busyElsewhere: (id, mtimeMs) => !runs.has(id) && Date.now() - mtimeMs < EXT_MS && mtimeMs > (endedAt.get(id) || 0) + 1000,
  };
}
export const pubQueue = (run: Run) => run.queue.map(({ qid, cid, t, im }) => ({ qid, cid, t, im }));

export interface SendResult { id: string; dup?: true; queued?: true }
export interface Runs {
  table: RunTable;
  /** raw = /api/send 的请求体。出错抛带 code 的 Error（400 / 404 / 409 …） */
  send(raw: unknown): Promise<SendResult>;
  stop(id: string): boolean;
  now(id: string): boolean;
  unqueue(id: string, qid: string): boolean;
  /** 额度：有 refreshQuota 的后端，手上的数超过一分钟就主动问一次；同时来的请求合并 */
  quota(b: string | null): Promise<Quota | null>;
  /** SSE：不带 id 只收全局事件 */
  subscribe(req: IncomingMessage, res: ServerResponse, id: string | null): void;
  emit(id: string, ev: object): void;
  emitAll(ev: object): void;
  /** 退出前：让所有在跑的 CLI 收尾 */
  stopAll(): void;
}
export interface RunsDeps {
  state: State;
  sessions: Sessions & { invalidate(): void };
  media: Pick<Media, 'imageFile'>;
  table: RunTable;
  panels: Pick<Panels, 'begin'>;
}

const httpErr = (code: number, msg: string) => Object.assign(new Error(msg), { code });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneLine = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const home = os.homedir();

export function createRuns(deps: RunsDeps): Runs {
  const { state, sessions, media, table, panels } = deps;
  const adapters = sessions.adapters;
  const subs = new Map<string, Set<ServerResponse>>();
  const allSubs = new Set<ServerResponse>();

  // ---------- SSE ----------
  // 写一个已经断开的连接不能抛出来：客户端随时会走（手机锁屏、切网络），这里的任何写错误都当没发生
  function write(res: ServerResponse, data: string): void {
    if (res.destroyed || res.writableEnded) return;
    try {
      res.write(data);
      if (res.writableLength > 4e6) res.destroy();   // 对面不收了：别让缓冲一直涨
    } catch { res.destroy(); }
  }
  function emit(id: string, ev: object): void {
    const s = subs.get(id);
    if (!s) return;
    const data = `data: ${JSON.stringify(ev)}\n\n`;
    for (const r of s) write(r, data);
  }
  function emitAll(ev: object): void {
    const data = `data: ${JSON.stringify(ev)}\n\n`;
    for (const r of allSubs) write(r, data);
  }
  const listChanged = () => { sessions.invalidate(); emitAll({ k: 'l' }); };

  // 外部改动（电脑上的终端 / 桌面 App 在写这个会话）推送：盯着会话文件，变了就让页面重新读
  const watched = new Map<string, { file: string; t: NodeJS.Timeout | null }>();
  async function watchFile(id: string): Promise<void> {
    if (watched.has(id)) return;
    const file = await sessions.findFile(id).catch(() => null);
    if (!file || watched.has(id) || !subs.has(id)) return;
    const w = { file, t: null as NodeJS.Timeout | null };
    watched.set(id, w);
    fs.watchFile(file, { interval: 1500, persistent: false }, (cur, prev) => {
      if (cur.mtimeMs === prev.mtimeMs || table.has(id)) return;
      if (w.t) clearTimeout(w.t);
      w.t = setTimeout(() => emit(id, { k: 'reload' }), 400);
    });
  }
  function unwatch(id: string): void {
    const w = watched.get(id);
    if (!w) return;
    fs.unwatchFile(w.file);
    if (w.t) clearTimeout(w.t);
    watched.delete(id);
  }

  function subscribe(req: IncomingMessage, res: ServerResponse, id: string | null): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.on('error', () => {});
    req.on('error', () => {});
    write(res, 'retry: 2000\n\n');
    allSubs.add(res);
    const sid = id && UUID.test(id) ? id : null;
    if (sid) {
      let set = subs.get(sid);
      if (!set) subs.set(sid, set = new Set());
      set.add(res);
      const run = table.get(sid);
      const snap = run ? { k: 'run', s: run.status, d: run.detail, live: run.live, tok: run.tok, queue: pubQueue(run) } : { k: 'idle' };
      write(res, `data: ${JSON.stringify(snap)}\n\n`);
      void watchFile(sid);
    }
    const hb = setInterval(() => write(res, ': hb\n\n'), 15000);
    const done = () => {
      clearInterval(hb);
      allSubs.delete(res);
      if (!sid) return;
      const s = subs.get(sid);
      if (s) { s.delete(res); if (!s.size) { subs.delete(sid); unwatch(sid); } }
    };
    req.on('close', done);
    res.on('close', done);
  }

  // ---------- 一轮 ----------
  /** 收尾：run 退出表、告诉页面这一轮完了 */
  function finish(run: Run, err: string): void {
    run.ended = true;
    run.panel?.end();
    if (run.id && table.get(run.id) === run) {
      table.runs.delete(run.id);
      table.markEnded(run.id);
      emit(run.id, { k: 'end', err });
    }
    listChanged();
  }

  interface Launch {
    id: string | null; cwd: string; text: string; files: ImageFile[];
    model?: string; effort?: Effort; ultra: boolean; startOff: number;
    panel: PanelRun | null;
  }
  /** 这个后端支持面板就发一个这一轮的入口；起不来（MCP 端口开不了）就当没有，聊天照常 */
  async function panelFor(a: Adapter, id: string | null, cwd: string): Promise<PanelRun | null> {
    if (!a.caps.panels) return null;
    try { return await panels.begin(a.id, id, cwd); } catch (e) { console.warn('panels', (e as Error).message); return null; }
  }

  /**
   * 起一轮。同步部分（占位、起进程）出错直接抛；done = 会话 id 到手并登记好（新会话要等适配器报出 id）。
   * 续聊的会话一开始就占住 id：两次点发送不会起两个。
   */
  function launch(a: Adapter, o: Launch): { run: Run; done: Promise<string> } {
    if (o.id && table.has(o.id)) throw httpErr(409, 'busy');
    const isNew = !o.id;
    const run: Run = {
      id: o.id || '', b: a.id, adapter: a, proc: null, cwd: o.cwd, model: o.model, effort: o.effort, ultra: o.ultra,
      status: 'think', detail: '', live: '', err: '', ended: false, stopped: false, dropQueue: false, closed: false,
      startOff: isNew ? 0 : o.startOff, tok: 0, queue: [], panel: o.panel,
    };
    const reg = (rid: string) => { run.id = rid; run.panel?.bind(rid); table.runs.set(rid, run); listChanged(); };
    if (o.id) reg(o.id);
    // 新会话还没有 id 时进程就退了（晚报 id 的后端没来得及报就结束）：把错误回给 /api/send
    let earlyClose: (err: string) => void = () => {};
    const early = new Promise<never>((_, no) => { earlyClose = (err) => no(httpErr(500, err || '没有启动起来')); });
    early.catch(() => {});
    const E = (ev: object) => { if (run.id) emit(run.id, ev); };

    const on: RunEvents = {
      status(key, detail) {
        const d = detail || '';
        if (run.status === key && run.detail === d) return;
        run.status = key; run.detail = d;
        E({ k: 's', t: key, ...(d ? { d } : {}) });
      },
      text(chunk, newBlock) {
        const add = (newBlock && run.live ? '\n\n' : '') + chunk;
        run.live += add;
        E({ k: 'd', t: add });
      },
      ctx(c) { E({ k: 'c', used: c.used, win: c.win, model: c.model }); },
      thinking(total) { if (total !== run.tok) { run.tok = total; E({ k: 't', n: total }); } },
      quota(q) { state.data.quota[a.id] = q; state.save(); emitAll({ k: 'q', b: a.id, q }); },
      compacted(used) { E({ k: 'x', ...(used !== undefined ? { used } : {}) }); },
      close(code, signal, err) {
        if (run.closed) return;
        run.closed = true;
        run.panel?.end();   // 口令只管这一轮
        // 没有适配器自己说的原因、又不是我们叫停的：至少告诉人是怎么没的，别让这一轮悄悄没了
        const why = err || (code ? `退出码 ${code}` : signal ? `进程被 ${signal} 终止` : '');
        if (run.id) return void onRunClose(run, why);
        // 新会话的 id 还没报出来：给 ready 一点时间（close 和 ready 前后脚到也有可能）。等不到才算「没起来」
        run.pendingClose = why;
        setTimeout(() => earlyClose(why), CLOSE_GRACE).unref();
      },
    };

    let handle;
    const req = {
      id: o.id, cwd: o.cwd, text: o.text, images: o.files, model: o.model, effort: o.effort, ultra: o.ultra || undefined, startOff: run.startOff,
      ...(o.panel ? { panel: o.panel.access } : {}),
    };
    try { handle = a.start(req, on); }
    catch (e) {
      o.panel?.end();
      if (o.id && table.get(o.id) === run) { table.runs.delete(o.id); listChanged(); }
      throw e;
    }
    run.proc = handle.proc;
    handle.ready.catch(() => {});
    const done = (async () => {
      let rid: string;
      try { rid = await Promise.race([handle.ready, early]); }
      catch (e) {
        if (run.id && !run.ended) finish(run, '');   // 续聊的：已经占着位置，要放掉
        if (!run.closed) { try { run.proc?.kill('SIGKILL'); } catch { /* 已经没了 */ } }
        throw e;
      }
      if (isNew) {
        state.data.mine[rid] = { b: a.id, cwd: o.cwd, title: oneLine(o.text || '图片', 40), at: Date.now() };
        state.save();
        reg(rid);
        if (run.pendingClose !== undefined) void onRunClose(run, run.pendingClose);
      }
      return rid;
    })();
    return { run, done };
  }

  // 一轮跑完：有排队的接着发，没有就收尾
  async function onRunClose(run: Run, why: string): Promise<void> {
    const id = run.id;
    run.ended = true;
    const err = run.stopped ? '' : why;
    if (run.queue.length && !run.dropQueue) {
      // 有排队的消息：接着发。空档里 run 还留在表里，这时追加的也进队列，最后挪给下一轮
      const f = await sessions.findFile(id).catch(() => null);
      const startOff = f ? (await fsp.stat(f).catch(() => ({ size: 0 }))).size : 0;
      const q = run.queue.splice(0), files: ImageFile[] = [];
      for (const x of q) for (const s of x.images) { const im = await media.imageFile(s); if (im) files.push(im); }
      const panel = await panelFor(run.adapter, id, run.cwd);   // 要在摘掉旧 run 之前：中间不能留空档
      table.runs.delete(id); table.markEnded(id); sessions.invalidate();
      const text = q.map((x) => x.t).filter(Boolean).join('\n\n'), last = q[q.length - 1]!;
      let nr: Run;
      try {
        const l = launch(run.adapter, {
          id, cwd: run.cwd, text, files, model: last.model || run.model, effort: last.effort || run.effort, ultra: last.ultra, startOff, panel,
        });
        nr = l.run;
        l.done.catch(() => {});   // 之后才发现起不来：launch 里已经收了尾，页面会收到 end
      } catch (e) {
        panel?.end();
        emit(id, { k: 'end', err: err || String((e as Error).message || e) });
        emitAll({ k: 'l' });
        return;
      }
      emit(id, { k: 'next', err, pend: { t: text, im: q.flatMap((x) => x.im) } });
      if (run.queue.length) { nr.queue.push(...run.queue.splice(0)); emit(id, { k: 'qu', q: pubQueue(nr) }); }
      return;
    }
    finish(run, err);
  }

  // keepQueue：「立即发送」——打断这一轮，排队的接着发；否则（停止键）队列一起作废
  function stopRun(id: string, keepQueue = false): boolean {
    const run = table.get(id);
    if (!run || run.ended || !run.proc) return false;
    if (!keepQueue) run.dropQueue = true;
    run.stopped = true;
    const proc = run.proc;
    proc.kill('SIGINT');
    setTimeout(() => { if (!run.ended) proc.kill('SIGTERM'); }, 4000).unref();
    setTimeout(() => { if (!run.ended) proc.kill('SIGKILL'); }, 10000).unref();
    return true;
  }

  // ---------- 发送 ----------
  const sent = new Map<string, { p: Promise<SendResult>; at: number }>();   // cid → 这条消息的结果

  async function pickAdapter(id: string | null, want: unknown): Promise<Adapter> {
    if (id) {
      const a = await sessions.adapterOf(id);
      if (!a) throw httpErr(404, '找不到这个会话');
      return a;
    }
    if (typeof want === 'string' && want) {
      const a = adapters.find((x) => x.id === want);
      if (!a) throw httpErr(400, `没有这个后端：${want.slice(0, 30)}`);
      return a;
    }
    if (!adapters[0]) throw httpErr(400, '没有可用的后端');
    return adapters[0];
  }

  async function go(b: Record<string, unknown>, text: string, files: ImageFile[], ids: string[]): Promise<SendResult> {
    let id = typeof b.id === 'string' && b.id ? b.id : null;
    if (id && !UUID.test(id)) throw httpErr(400, 'bad id');
    const a = await pickAdapter(id, b.b);
    let cwd: string, curModel: string | null = null;
    if (id) {
      const s = await sessions.read(id);
      cwd = s.cwd || home;
      curModel = s.model;
    } else {
      cwd = String(b.cwd || home).replace(/^~(?=\/|$)/, home);
      if (!path.isAbsolute(cwd)) throw httpErr(400, 'bad cwd');
      const st = await fsp.stat(cwd).catch(() => null);
      if (!st || !st.isDirectory()) throw httpErr(400, 'no such dir');
    }
    // model 必须在这个后端的表里（或就是这个会话现在用的那个），否则用默认：它会被原样拼进命令行
    const info = await a.models().catch(() => null);
    const model = typeof b.model === 'string' && (info?.models.some((m) => m.id === b.model) || (curModel !== null && b.model === curModel))
      ? b.model : info?.def.model ?? undefined;
    const effort = EFFORTS.find((e) => e === b.effort) ?? info?.def.effort ?? undefined;
    const ultra = a.caps.ultra && b.ultra === true;

    // 正在跑时追加的消息：进队列，这一轮跑完再发
    const run0 = id ? table.get(id) : undefined;
    if (id && run0 && b.queue) {
      const ims = Array.isArray(b.im) ? b.im : [];
      const im = ids.map((s, i) => { const m = isObj(ims[i]) ? ims[i] : {}; return { s, w: +(m.w as number) || 0, h: +(m.h as number) || 0 }; });
      run0.queue.push({ qid: crypto.randomUUID().slice(0, 8), cid: String(b.cid || '').slice(0, 24), t: text, images: ids, im, model, effort, ultra });
      emit(id, { k: 'qu', q: pubQueue(run0) });
      return { id, queued: true };
    }
    // 记下开跑前会话文件的长度：之后写进去的回复文字由 live 负责显示
    let startOff = 0;
    if (id) { const f = await sessions.findFile(id); if (f) startOff = (await fsp.stat(f).catch(() => ({ size: 0 }))).size; }
    const panel = await panelFor(a, id, cwd);
    let started;
    try { started = launch(a, { id, cwd, text, files, model, effort, ultra, startOff, panel }); }
    catch (e) { panel?.end(); throw e; }
    id = await started.done;
    return { id };
  }

  async function send(raw: unknown): Promise<SendResult> {
    const b = isObj(raw) ? raw : {};
    // 同一条消息（同一个 cid）重发：网页没等到回应、点了重发，其实上一次已经到了 → 回上次的结果，不再跑一遍
    const cid = typeof b.cid === 'string' && /^[\w-]{4,40}$/.test(b.cid) ? b.cid : null;
    if (cid && !b.queue) {
      const hit = sent.get(cid);
      if (hit) return { id: (await hit.p).id, dup: true };
    }
    const text = String(b.text ?? '').trim();
    const ids = Array.isArray(b.images) ? b.images.slice(0, 5).map(String) : [];
    const files: ImageFile[] = [];
    for (const s of ids) {
      const f = await media.imageFile(s);
      if (!f) throw httpErr(400, '图片没传上去，重新选一下');
      files.push(f);
    }
    if (!text && !files.length) throw httpErr(400, 'empty');
    const p = go(b, text, files, ids);
    if (cid && !b.queue) {
      const now = Date.now();
      for (const [k, v] of sent) if (now - v.at > CID_KEEP) sent.delete(k);
      sent.set(cid, { p, at: now });
      p.catch(() => { if (sent.get(cid)?.p === p) sent.delete(cid); });   // 失败的不记：重发要能再试
    }
    return p;
  }

  // ---------- 额度 ----------
  const pings = new Map<string, Promise<void>>();
  const pingAt = new Map<string, number>();
  async function quota(bid: string | null): Promise<Quota | null> {
    const a = bid ? adapters.find((x) => x.id === bid) : adapters.find((x) => x.caps.quota);
    if (!a) return null;
    if (a.caps.quota && a.refreshQuota) {
      let p = pings.get(a.id);
      const stale = Date.now() - Math.max(pingAt.get(a.id) || 0, state.data.quota[a.id]?.at || 0) >= QUOTA_TTL;
      if (!p && stale) {
        pingAt.set(a.id, Date.now());
        p = a.refreshQuota().then((q) => {
          if (q) { state.data.quota[a.id] = q; state.save(); emitAll({ k: 'q', b: a.id, q }); }
        }, (e: unknown) => { console.warn('quota', a.id, (e as Error).message); }).finally(() => { pings.delete(a.id); });
        pings.set(a.id, p);
      }
      if (p) await p;
    }
    return state.data.quota[a.id] ?? null;
  }

  return {
    table, send, quota, subscribe, emit, emitAll,
    stop: (id) => stopRun(id),
    now: (id) => { const r = table.get(id); return !!(r && r.queue.length) && stopRun(id, true); },
    unqueue(id, qid) {
      const run = table.get(id);
      const i = run ? run.queue.findIndex((x) => x.qid === qid) : -1;
      if (!run || i < 0) return false;
      run.queue.splice(i, 1);
      emit(id, { k: 'qu', q: pubQueue(run) });
      return true;
    },
    // 退出前：和停止键一样（排队的作废），不然这一轮一退出，排队的消息又起一个新进程
    stopAll() { for (const id of [...table.runs.keys()]) { try { stopRun(id); } catch { /* 已经退了 */ } } },
  };
}
