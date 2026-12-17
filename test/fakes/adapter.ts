// 测试用的假适配器：起真的子进程（node），这样主体的停止（SIGINT → SIGTERM → SIGKILL）、排队、退出处理都是真走一遍。
// 靠消息文字的开头选行为：
//   slow         进程一直活着，直到 fake.finish(id)（给它 SIGUSR2）或被停止
//   stubborn     同 slow，但忽略 SIGINT（测 SIGTERM 升级）
//   fail-ready   进程马上退出、ready 被拒
//   late-ready   新会话 id 晚一点才报出来（像 Codex）
//   close-first  进程先退出，id 过一会儿才报出来（close 比 ready 先到）
//   close-early  进程退出了，id 一直没报出来
//   其他         说两句话就正常退出
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Adapter, Capabilities, Item, OwnedSession, Quota, RunEvents, RunRequest, SessionSummary, Transcript } from '../../src/adapters/types.ts';

export interface FakeSession { id: string; cwd: string; title: string; group?: string; items: Item[]; file: string; model: string | null }
export interface FakeAdapter extends Adapter {
  sessions: Map<string, FakeSession>;
  calls: RunRequest[];
  reads: { id: string; end?: number; cut?: number }[];
  procs: Map<string, ChildProcess>;
  quotaCalls: number;
  /** find 故意慢一点（毫秒）：测「这一轮刚结束、下一轮还没起」的空档 */
  findDelay: number;
  /** 设了就让下一次 start 同步抛这个错（像 CLI 起不来）：测发送失败的收尾 */
  failStart: string | null;
  /** 造一个已经存在的会话（有文件） */
  seed(s: { id?: string; cwd: string; title?: string; group?: string; mtimeMs?: number; model?: string }): string;
  /** 进程起来、信号处理装好了 */
  up(id: string): Promise<void>;
  /** 让 slow / stubborn 的进程正常退出（等它起好再发信号） */
  finish(id: string): void;
}

// 脚本装好信号处理后打一个 up：测试等到它再发信号，不然 SIGINT 会在 node 还没装好处理函数时直接把它杀了
const UP = "process.stdout.write('up\\n');";
const SCRIPTS: Record<string, string> = {
  quick: `${UP} setTimeout(() => {}, 40)`,
  late: `${UP} setTimeout(() => {}, 300)`,
  slow: `process.on('SIGUSR2', () => process.exit(0)); ${UP} setTimeout(() => {}, 60000)`,
  stubborn: `process.on('SIGINT', () => {}); process.on('SIGUSR2', () => process.exit(0)); ${UP} setTimeout(() => {}, 60000)`,
  fail: 'process.exit(3)',
};

export function createFake(o: { dir: string; id?: string; name?: string; ultra?: boolean; quota?: boolean; panels?: boolean; available?: boolean }): FakeAdapter {
  fs.mkdirSync(o.dir, { recursive: true });
  const id = o.id ?? 'fake';
  const caps: Capabilities = { quota: !!o.quota, compact: true, ultra: !!o.ultra, panels: !!o.panels };
  const sessions = new Map<string, FakeSession>();
  const procs = new Map<string, ChildProcess>();
  const upWaiters = new Map<string, Promise<void>>();
  const writeFile = (s: FakeSession) => fs.writeFileSync(s.file, s.items.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const exists = (s: FakeSession) => fs.existsSync(s.file);

  const a: FakeAdapter = {
    id, name: o.name ?? 'Fake', caps, sessions, procs, calls: [], reads: [], quotaCalls: 0, findDelay: 0, failStart: null,
    available: () => o.available !== false,
    async models() {
      return { models: [{ id: 'fast', label: 'Fast' }, { id: 'smart', label: 'Smart' }], def: { model: 'fast', effort: 'high' } };
    },
    async list(own: (id: string) => OwnedSession | undefined): Promise<SessionSummary[]> {
      const out: SessionSummary[] = [];
      for (const s of sessions.values()) {
        if (!exists(s)) continue;
        out.push({ id: s.id, title: s.title, cwd: s.cwd, mtimeMs: fs.statSync(s.file).mtimeMs, ...(s.group ? { group: s.group } : {}) });
        void own;
      }
      return out;
    },
    async find(sid) {
      if (a.findDelay) await new Promise((r) => setTimeout(r, a.findDelay));
      const s = sessions.get(sid);
      return s && exists(s) ? s.file : null;
    },
    async read(sid, opt = {}): Promise<Transcript> {
      a.reads.push({ id: sid, end: opt.end, cut: opt.cut });
      const s = sessions.get(sid);
      if (!s || !exists(s)) throw Object.assign(new Error('ENOENT: no such session'), { code: 'ENOENT' });
      const mtimeMs = fs.statSync(s.file).mtimeMs;
      return { items: s.items, start: 0, title: s.title, cwd: s.cwd, model: s.model, effort: null, ctx: null, wrap: null, mtimeMs };
    },
    start(req: RunRequest, on: RunEvents) {
      a.calls.push(req);
      if (a.failStart) { const m = a.failStart; a.failStart = null; throw new Error(m); }
      const text = req.text;
      const mode = /^(slow|stubborn)/.exec(text)?.[1] ?? (text.startsWith('fail-ready') ? 'fail' : text.startsWith('late-ready') ? 'late' : 'quick');
      const sid = req.id ?? crypto.randomUUID();
      let s = sessions.get(sid);
      if (!s) {
        s = { id: sid, cwd: req.cwd, title: text.slice(0, 40), items: [], file: path.join(o.dir, sid + '.jsonl'), model: req.model ?? null };
        sessions.set(sid, s);
      }
      const sess = s;
      const proc = spawn(process.execPath, ['-e', SCRIPTS[mode]!], { stdio: ['ignore', 'pipe', 'ignore'], cwd: req.cwd });
      procs.set(sid, proc);
      proc.on('error', (e) => { if (!proc.pid) on.close(null, null, `起不来：${e.message}`); });   // cwd 不存在之类：spawn 本身失败
      upWaiters.set(sid, new Promise<void>((ok) => { proc.stdout!.once('data', () => ok()); proc.once('close', () => ok()); }));
      let ready: Promise<string>;
      if (mode === 'fail') ready = Promise.reject(new Error('起不来：boom'));
      else if (text.startsWith('late-ready') && !req.id) ready = new Promise((r) => setTimeout(() => r(sid), 120));
      else if (text.startsWith('close-first') && !req.id) ready = new Promise((r) => setTimeout(() => r(sid), 150));
      else if (text.startsWith('close-early') && !req.id) ready = new Promise(() => {});
      else ready = Promise.resolve(sid);
      ready.catch(() => {});

      if (mode !== 'fail' && !text.startsWith('close-early')) {
        setTimeout(() => {
          on.status('think'); on.status('write');
          on.text('hello', false); on.text('world', true);
          on.ctx({ used: 10, win: 1000, model: 'fast' }); on.thinking(5);
        }, 5);
      }
      proc.on('close', (code, signal) => {
        procs.delete(sid);
        if (mode === 'fail') return on.close(code, signal, '起不来：boom');
        if (text.startsWith('close-early') && !req.id) return on.close(1, null, '没有拿到会话 id');
        // 先把这一轮写进「会话文件」，再 close：和真适配器一样，close 时文件已经读完了
        sess.items.push({ r: 'u', t: text }, { r: 'a', t: 'hello\n\nworld' });
        sess.model = req.model ?? sess.model;
        writeFile(sess);
        on.close(code, signal, '');
      });
      return { proc, ready };
    },
    async refreshQuota(): Promise<Quota | null> {
      a.quotaCalls++;
      await new Promise((r) => setTimeout(r, 50));
      return { fh: { utilization: 0.5, resetsAt: null }, sd: null, at: Date.now() };
    },
    seed(s) {
      const sid = s.id ?? crypto.randomUUID();
      const sess: FakeSession = {
        id: sid, cwd: s.cwd, title: s.title ?? 'seed', group: s.group, items: [{ r: 'u', t: 'hi' }, { r: 'a', t: 'there' }],
        file: path.join(o.dir, sid + '.jsonl'), model: s.model ?? 'fast',
      };
      sessions.set(sid, sess);
      writeFile(sess);
      if (s.mtimeMs) fs.utimesSync(sess.file, s.mtimeMs / 1000, s.mtimeMs / 1000);
      return sid;
    },
    async up(sid) { await upWaiters.get(sid); },
    finish(sid) { const p = procs.get(sid); if (p) void upWaiters.get(sid)!.then(() => p.kill('SIGUSR2')); },
  };
  if (!o.quota) delete (a as { refreshQuota?: unknown }).refreshQuota;
  return a;
}
