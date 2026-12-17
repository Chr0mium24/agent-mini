// 适配器测试共用的小东西：临时目录、假 CLI 的包装脚本、假的主体（host）、把一轮的事件收集起来。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, AdapterHost, ImageRef, RunEvents, RunRequest } from '../../src/adapters/types.ts';

export const FAKES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fakes');
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `agent-mini-${prefix}-`));
}
export const rm = (dir: string) => fs.rmSync(dir, { recursive: true, force: true });

/** 在 dir 里放一个叫 name 的小脚本，转去跑 test/fakes/<fake>.mjs；返回它的路径（不依赖仓库里文件的可执行位） */
export function fakeBin(dir: string, name: string, fake: string): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, `#!/bin/sh\nexec "${process.execPath}" "${path.join(FAKES, fake + '.mjs')}" "$@"\n`, { mode: 0o755 });
  return p;
}

// 1×1 的 PNG：图片相关的用例够用了
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const pngB64 = PNG.toString('base64');

export interface FakeHost extends AdapterHost { images: Map<string, Buffer>; memoData: Map<string, unknown> }
/** 假主体：图片只认 png / jpeg / webp / gif（和真的一样，其他类型抛错），按内容 sha1 记下来 */
export function fakeHost(options: Record<string, unknown> = {}): FakeHost {
  const images = new Map<string, Buffer>(), memoData = new Map<string, unknown>();
  return {
    options, images, memoData,
    async putImage(buf: Buffer, mime: string): Promise<ImageRef> {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(mime)) throw new Error('type');
      const s = crypto.createHash('sha1').update(buf).digest('hex');
      images.set(s, buf);
      return { s, w: 1, h: 1 };
    },
    memo: { get: <T>(k: string) => memoData.get(k) as T | undefined, set: (k: string, v: unknown) => { memoData.set(k, v); } },
  };
}

export type Ev =
  | { e: 'status'; k: string; d?: string }
  | { e: 'text'; t: string; nb: boolean }
  | { e: 'ctx'; used: number; win: number | null; model: string | null }
  | { e: 'thinking'; n: number }
  | { e: 'quota'; fh: unknown; sd: unknown; mo?: unknown }
  | { e: 'compacted'; used?: number }
  | { e: 'close'; code: number | null; sig: string | null; err: string };
export interface RunResult { ev: Ev[]; id: string | null; closes: number; close: Extract<Ev, { e: 'close' }>; idError: Error | null }

/** 跑一轮：收集所有事件，close 来了就返回；之后再等一会儿，好看出 close 有没有被调第二次（result.closes 是等完之后的次数） */
export async function runOnce(a: Adapter, req: RunRequest, opt: { onStart?: (h: ReturnType<Adapter['start']>) => void } = {}): Promise<RunResult> {
  const ev: Ev[] = [];
  let closes = 0, resolveClose!: () => void;
  const closed = new Promise<void>((r) => { resolveClose = r; });
  const on: RunEvents = {
    status: (k, d) => { ev.push(d === undefined ? { e: 'status', k } : { e: 'status', k, d }); },
    text: (t, nb) => { ev.push({ e: 'text', t, nb }); },
    ctx: (u) => { ev.push({ e: 'ctx', used: u.used, win: u.win, model: u.model }); },
    thinking: (n) => { ev.push({ e: 'thinking', n }); },
    quota: (q) => { ev.push({ e: 'quota', fh: q.fh, sd: q.sd, ...(q.mo !== undefined ? { mo: q.mo } : {}) }); },
    compacted: (used) => { ev.push(used === undefined ? { e: 'compacted' } : { e: 'compacted', used }); },
    close: (code, sig, err) => { closes++; ev.push({ e: 'close', code, sig, err }); resolveClose(); },
  };
  const h = a.start(req, on);
  opt.onStart?.(h);
  let id: string | null = null, idError: Error | null = null;
  h.ready.then((x) => { id = x; }, (e) => { idError = e; });
  await closed;
  await sleep(250);   // 看 close 会不会再来一次
  const close = ev.find((x): x is Extract<Ev, { e: 'close' }> => x.e === 'close')!;
  return { ev, id, closes, close, idError };
}

/** 状态事件缩成 "key" 或 "key:细节" */
export const statuses = (ev: Ev[]): string[] => ev.flatMap((x) => (x.e === 'status' ? [x.d ? `${x.k}:${x.d}` : x.k] : []));
