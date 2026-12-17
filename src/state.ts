// state.json：从网页新建的会话、各后端的额度、适配器的小本子、分享登记。
// 这些丢了不致命（会话文件归 CLI 管），所以写盘走「隔一会儿合并写一次」，退出时 flush。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { OwnedSession, Quota } from './adapters/types.ts';
import type { ShareRecord, State, StateData } from './contracts.ts';

/** 数据目录：0700。已经存在而且别人读得到的，只提醒，不替用户改权限（可能被指到了别的目录） */
export function ensureDataDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const st = fs.statSync(dir);
    if (st.mode & 0o077) console.warn(`数据目录 ${dir} 别的用户也读得到（里面有登录口令），建议 chmod 700`);
  } catch { /* 刚建好又被删了之类，后面写文件时自然会报 */ }
}

const tmpName = (file: string) => `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
/** 先写临时文件再改名：写到一半进程没了，也不会留下半个文件；0600，因为里面有口令或会话标题 */
export function writeFileAtomicSync(file: string, data: string): void {
  const tmp = tmpName(file);
  try { fs.writeFileSync(tmp, data, { mode: 0o600 }); fs.renameSync(tmp, file); }
  catch (e) { try { fs.unlinkSync(tmp); } catch { /* 没写出来 */ } throw e; }
}
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = tmpName(file);
  try { await fsp.writeFile(tmp, data, { mode: 0o600 }); await fsp.rename(tmp, file); }
  catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// 文件是自己写的，但可能被手改或旧版本留下：只留形状对的条目，别让一个坏条目让整个服务起不来
function cleanMine(v: unknown): Record<string, OwnedSession> {
  const out: Record<string, OwnedSession> = {};
  if (!isObj(v)) return out;
  for (const [id, m] of Object.entries(v)) {
    if (isObj(m) && typeof m.b === 'string' && typeof m.cwd === 'string' && typeof m.title === 'string' && num(m.at)) {
      out[id] = { b: m.b, cwd: m.cwd, title: m.title, at: m.at };
    }
  }
  return out;
}
function cleanQuota(v: unknown): Record<string, Quota> {
  const out: Record<string, Quota> = {};
  if (!isObj(v)) return out;
  for (const [b, q] of Object.entries(v)) if (isObj(q) && num(q.at)) out[b] = q as unknown as Quota;
  return out;
}
function cleanMemo(v: unknown): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  if (!isObj(v)) return out;
  for (const [b, m] of Object.entries(v)) if (isObj(m)) out[b] = m;
  return out;
}
function cleanShares(v: unknown): Record<string, ShareRecord> {
  const out: Record<string, ShareRecord> = {};
  if (!isObj(v)) return out;
  // 分享记录里除了 id / at / n 还可能有 share.ts 自己加的字段（如内容哈希），整条原样留着
  for (const [t, r] of Object.entries(v)) if (isObj(r) && typeof r.id === 'string' && num(r.at) && num(r.n)) out[t] = r as unknown as ShareRecord;
  return out;
}

export function createState(dataDir: string, o: { delayMs?: number } = {}): State {
  const file = path.join(dataDir, 'state.json');
  const delay = o.delayMs ?? 300;
  const data: StateData = { mine: {}, quota: {}, memo: {}, shares: {} };
  let text: string | null = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* 第一次启动 */ }
  if (text !== null) {
    try {
      const raw: unknown = JSON.parse(text);
      if (!isObj(raw)) throw new Error('不是对象');
      data.mine = cleanMine(raw.mine); data.quota = cleanQuota(raw.quota);
      data.memo = cleanMemo(raw.memo); data.shares = cleanShares(raw.shares);
    } catch (e) {
      // 坏了的文件挪开留着，别直接盖掉
      const bad = `${file}.bad-${Date.now()}`;
      console.warn(`state.json 读不了（${(e as Error).message}），已改名为 ${path.basename(bad)}，从空白开始`);
      try { fs.renameSync(file, bad); } catch { /* 挪不动就算了，下次写盘会盖掉 */ }
    }
  }

  let timer: NodeJS.Timeout | null = null;
  let dirty = false;
  let chain: Promise<void> = Promise.resolve();   // 写盘排队：两次写不会抢同一个文件
  const write = () => {
    dirty = false;
    chain = chain.then(() => writeFileAtomic(file, JSON.stringify(data))).catch((e) => console.warn('state.json 写不进去：', (e as Error).message));
    return chain;
  };
  return {
    data,
    save() {
      dirty = true;
      if (timer) return;
      timer = setTimeout(() => { timer = null; if (dirty) void write(); }, delay);
    },
    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (dirty) await write(); else await chain;
    },
  };
}
