// 三个适配器共用的小工具：外部 JSON 的收窄、读文件片段、按行切标准输出、起子进程、找可执行文件、状态去重。
// 只放被两家以上用到的；某一家独有的留在它自己的文件里。
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusKey } from '../adapters/types.ts';

// ---------- 外部 JSON：不信任形状，用 unknown 进、小函数收窄 ----------
export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export function tryJSON(s: string): unknown { try { return JSON.parse(s); } catch { return null; } }
export const obj = (v: unknown): Obj => (isObj(v) ? v : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 一行里的人话：折叠空白，太长截断（状态后面跟的「在干什么」） */
export function clip(t: unknown, n = 90): string {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const expandHome = (p: string): string => p.replace(/^~(?=\/|$)/, os.homedir());

// ---------- 读文件片段 ----------
export async function readBuf(file: string, start: number, end: number): Promise<Buffer> {
  const fh = await fsp.open(file, 'r');
  try {
    const len = Math.max(0, end - start);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/** 标准输出按行切。按字节拼好再解码：多字节字符被切在两个 chunk 之间也不会变成乱码 */
export function lineSplitter(onLine: (line: string) => void) {
  let parts: Buffer[] = [];
  return {
    push(chunk: Buffer) {
      let c = chunk, i: number;
      while ((i = c.indexOf(10)) >= 0) {
        parts.push(c.subarray(0, i));
        c = c.subarray(i + 1);
        const line = Buffer.concat(parts).toString('utf8');
        parts = [];
        onLine(line);
      }
      if (c.length) parts.push(c);
    },
    /** 进程结束时把没带换行的最后一行也交出去 */
    end() {
      if (!parts.length) return;
      const line = Buffer.concat(parts).toString('utf8');
      parts = [];
      onLine(line);
    },
  };
}

// ---------- 找可执行文件 ----------
const isExe = (p: string): boolean => {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
};
/**
 * 配置里写了就只认配置（写错了就是找不到，别悄悄换一个）；没写依次试 extra，再找 PATH。
 * 配置里不带斜杠的（如 "claude"）当命令名去 PATH 里找。
 */
export function findBin(name: string, explicit: string | undefined, extra: string[]): string | null {
  const onPath = (n: string): string | null => {
    for (const d of (process.env.PATH || '').split(path.delimiter)) {
      if (d && isExe(path.join(d, n))) return path.join(d, n);
    }
    return null;
  };
  if (explicit) {
    const p = expandHome(explicit);
    return p.includes('/') ? (isExe(p) ? p : null) : onPath(p);
  }
  for (const p of extra) if (isExe(p)) return p;
  return onPath(name);
}

// ---------- 状态去重 ----------
/** 同样的 (状态, 细节) 不重复报；状态没变但细节清掉了要报一次 */
export function statusGate(emit: (key: StatusKey, detail?: string) => void) {
  let key: StatusKey | null = null, detail = '';
  return (k: StatusKey, d = ''): void => {
    if (k === key && d === detail) return;
    key = k; detail = d;
    emit(k, d || undefined);
  };
}

// ---------- 起子进程 ----------
export interface JobEnd {
  code: number | null;
  sig: NodeJS.Signals | null;
  /** 标准错误的最后 tail 个字符 */
  stderr: string;
  /** 起不来（找不到、没权限、文件夹没了）或 stdin 备不好时的人话；没事是 '' */
  fail: string;
}
export interface JobOpts {
  /** 给人看的 CLI 名字，报错里用 */
  name: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 写进标准输入的内容；是 Promise 的话等它好了再写，它 reject 就杀掉进程、把理由当 fail */
  stdin: string | Promise<string>;
  tail?: number;
  onLine(line: string): void;
  /** 进程结束（或根本没起来）后调一次，且只一次。不要在里面抛：没调到 on.close 主体就一直等着 */
  onEnd(e: JobEnd): void | Promise<void>;
}
/**
 * spawn 找不到文件不会抛，而是先后触发 'error' 和 'close'（code 是负的 errno）：
 * 这里把它收成「起不来」的 fail，和正常结束走同一个 onEnd，进程不会因为没人接的 'error' 崩掉。
 */
export function spawnJob(exe: string, args: string[], o: JobOpts): ChildProcess {
  const proc = spawn(exe, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const tail = o.tail ?? 4000;
  let stderr = '', fail = '', ended = false;
  const split = lineSplitter((l) => {
    try { o.onLine(l); } catch (e) { console.error(`${o.name} 处理一行出错`, e); }
  });
  const end = (code: number | null, sig: NodeJS.Signals | null): void => {
    if (ended) return;
    ended = true;
    split.end();
    Promise.resolve().then(() => o.onEnd({ code, sig, stderr, fail })).catch((e) => console.error(`${o.name} 收尾出错`, e));
  };
  proc.stdout.on('data', (c: Buffer) => split.push(c));
  proc.stderr.on('data', (c: Buffer) => { stderr = (stderr + c).slice(-tail); });
  proc.on('error', (e: NodeJS.ErrnoException) => {
    if (proc.pid !== undefined) return;   // 起来以后的 error（kill 不了之类）不是「起不来」
    if (e.code === 'ENOENT') fail = fs.existsSync(o.cwd) ? `没找到 ${o.name}（${exe}），请先装好，或在配置里写明路径` : `文件夹不在了：${o.cwd}`;
    else if (e.code === 'EACCES') fail = `没有权限运行 ${exe}`;
    else fail = `${o.name} 起不来：${e.message}`;
    end(null, null);
  });
  proc.on('close', (code, sig) => end(code, sig));
  proc.stdin.on('error', () => {});   // 进程提前退了再写会 EPIPE
  Promise.resolve(o.stdin).then(
    (s) => { proc.stdin.end(s); },
    (e) => { fail = e instanceof Error ? e.message : String(e); proc.kill('SIGKILL'); },
  );
  return proc;
}
