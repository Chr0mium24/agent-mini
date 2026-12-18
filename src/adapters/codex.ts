// Codex CLI 适配器：列会话、读会话、跑一轮 `codex exec`。
//
// 会话文件格式（实测，codex-cli 0.178.0-alpha.5）：
//   ~/.codex/sessions/YYYY/MM/DD/rollout-<时间>-<uuid>.jsonl，每行 {timestamp, ordinal, type, payload}：
//     session_meta                      payload.id / cwd / originator / source / thread_source
//     turn_context                      payload.model / effort / cwd
//     event_msg  item_completed         payload.item.type = UserMessage | AgentMessage(phase commentary/final_answer) | Reasoning
//                                       | Extension(kind web.search) …
//     event_msg  token_count            payload.info.last_token_usage / total_token_usage / model_context_window，payload.rate_limits.primary/secondary
//     event_msg  task_started / task_complete
//     response_item                     message(role developer/user/assistant) / reasoning / custom_tool_call / custom_tool_call_output
//   标题在 ~/.codex/session_index.jsonl（{id, thread_name, updated_at}，追加写，后面的盖前面的）。
//   模型表在 ~/.codex/models_cache.json。
// 没能实测的（当时 CLI 没登录，跑不起来）：`codex exec --json` 的标准输出。事件名取自二进制里的字符串
//   （thread.started / turn.started / turn.completed / turn.failed / item.started|updated|completed / error），
//   所以这里**以会话文件为准**（边跑边读新增的行），标准输出只用来拿新会话的 id、报错，以及会话文件没出字时兜底。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EFFORTS } from './types.ts';
import { clientInstructions } from './client.ts';
import type {
  Adapter, AdapterHost, CreateAdapter, Effort, ImageRef, Item, ModelDef, ModelInfo, OwnedSession, Quota, QuotaWindow,
  ReadOptions, RunEvents, RunHandle, RunRequest, SessionSummary, StatusKey, Transcript,
} from './types.ts';
import type { Obj } from '../lib/jsonl.ts';
import { UUID, arr, clip, expandHome, findBin, isObj, num, obj, readBuf, spawnJob, statusGate, str, tryJSON } from '../lib/jsonl.ts';

const SYS = clientInstructions();
const ROLLOUT = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const SANDBOX = ['read-only', 'workspace-write', 'danger-full-access'];
const HEAD = 384 * 1024;
const CHUNK = 6 * 1024 * 1024;
const MAX_ITEMS = 600;
const MIME_EXT: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** -c 的值按 TOML 解析：JSON 字符串就是合法的 TOML 基本字符串（引号、反斜杠、换行、控制字符都转义了） */
const tomlStr = (s: string): string => JSON.stringify(s);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// 页面的转盘是 4 列 × 5 档：每个系列（Astra / Sol / Terra / Luna）取最新的一个；拿不到模型表时用这个兜底
const FALLBACK_MODELS: ModelDef[] = [
  { id: 'gpt-6.3-astra', label: 'Astra 6.3' }, { id: 'gpt-6.2-sol', label: 'Sol 6.2' },
  { id: 'gpt-6.1-terra', label: 'Terra 6.1' }, { id: 'gpt-6-luna', label: 'Luna 6' },
];
const SERIES = ['astra', 'sol', 'terra', 'luna'];

// ---------- 一行里的人话 ----------
// 用户消息：优先用 event_msg/item_completed 的 UserMessage（干净）；老文件没有就用 response_item 的 user 消息，
// 去掉 <environment_context>、# AGENTS.md instructions 之类的注入块
interface UserPart { t: string; parts: unknown[]; ev: boolean }
// Codex 在 response_item 里把图片包成单独的文字块：「<image name=[Image #1] path="…">」、input_image、「</image>」。
// 这两个标签不是用户说的话，要丢掉；否则图片开头（或带图）的会话标题会带上「</image>」、首页显示成「</image> …」
const IMG_TAG = /^\s*<\/?image\b[^>]*>\s*$/;
function userOf(o: Obj): UserPart | null {
  const p = obj(o.payload);
  if (o.type === 'event_msg' && p.type === 'item_completed' && isObj(p.item) && p.item.type === 'UserMessage') {
    const c = arr(p.item.content).map(obj);
    return { t: c.filter((x) => x.type === 'text' && !IMG_TAG.test(str(x.text))).map((x) => str(x.text)).join('\n').trim(), parts: c.filter((x) => x.type !== 'text'), ev: true };
  }
  if (o.type === 'response_item' && p.type === 'message' && p.role === 'user') {
    const c = arr(p.content).map(obj);
    const injected = /^\s*(<[a-z_]+[\s>]|# AGENTS\.md instructions)/;
    const t = c.filter((x) => x.type === 'input_text' && !injected.test(str(x.text)) && !IMG_TAG.test(str(x.text))).map((x) => str(x.text)).join('\n').trim();
    return { t, parts: c.filter((x) => x.type === 'input_image'), ev: false };
  }
  return null;
}
function agentOf(o: Obj): { t: string; ev: boolean } | null {
  const p = obj(o.payload);
  if (o.type === 'event_msg' && p.type === 'item_completed' && isObj(p.item) && p.item.type === 'AgentMessage') {
    return { t: arr(p.item.content).map((x) => str(obj(x).text)).join('').trim(), ev: true };
  }
  if (o.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
    return { t: arr(p.content).map(obj).filter((x) => x.type === 'output_text').map((x) => str(x.text)).join('').trim(), ev: false };
  }
  return null;
}
// token_count → 上下文用量 + 额度（utilization 0–1、resetsAt 秒）
function usageOf(p: Obj): { ctx?: { used: number; win: number | null }; reasoning?: number; quota?: Quota } {
  const out: ReturnType<typeof usageOf> = {};
  const info = obj(p.info);
  if (isObj(info.last_token_usage)) {
    const u = info.last_token_usage;
    out.ctx = { used: num(u.total_tokens) || (num(u.input_tokens) + num(u.output_tokens)), win: num(info.model_context_window) || null };
    out.reasoning = num(obj(info.total_token_usage).reasoning_output_tokens);
  }
  const rl = obj(p.rate_limits);
  if (isObj(rl.primary) || isObj(rl.secondary)) {
    const w = (x: unknown): QuotaWindow | null => (isObj(x) ? { utilization: num(x.used_percent) / 100, resetsAt: num(x.resets_at) || null } : null);
    const all = [rl.primary, rl.secondary].filter(isObj);
    const fh = all.find((x) => x.window_minutes === 300) || (isObj(rl.primary) ? rl.primary : undefined);
    const sd = all.find((x) => x.window_minutes === 10080) || (isObj(rl.secondary) ? rl.secondary : undefined);
    out.quota = { fh: w(fh), sd: w(sd !== fh ? sd : null), at: Date.now() };
  }
  return out;
}

function toolStatus(name: string, input = ''): StatusKey {
  const s = String(name || '') + ' ' + String(input || '').slice(0, 4000);
  if (/web__run|web_search|search_query|open_page/.test(s)) return 'web';
  if (/apply_patch|file_change/.test(s)) return 'edit';
  if (/exec_command|unified_exec|local_shell|shell|command_execution|write_stdin/.test(s)) return 'shell';
  if (/spawn_agent|send_input|wait_agent|collab|sub_agent/.test(s)) return 'sub';
  if (/view_image|read_file/.test(s)) return 'read';
  if (/tool_search|grep|find_in_page/.test(s)) return 'search';
  return 'work';
}
function niceErr(s: unknown): string {
  const t = String(s || '').split('\n').filter((l) => l.trim() && !/^Reading additional input from stdin/.test(l)).join('\n').trim();
  if (/Not logged in|codex login|CODEX_API_KEY/i.test(t)) return 'Codex CLI 还没登录：在这台电脑的终端里跑一次 codex login';
  return t.replace(/^Error:\s*/, '').slice(-600);
}

interface FileInfo { cwd: string | null; first: string | null; sub: boolean }

export const createCodex: CreateAdapter = (host: AdapterHost): Adapter => {
  const opt = host.options;
  const HOME = os.homedir();
  const home = expandHome(str(opt.home) || process.env.CODEX_HOME || path.join(HOME, '.codex'));
  const sandbox = str(opt.sandbox) === 'bypass' || SANDBOX.includes(str(opt.sandbox)) ? str(opt.sandbox) : 'workspace-write';
  const bin = (): string | null => findBin('codex', str(opt.bin) || undefined, [
    path.join(HOME, '.local', 'bin', 'codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
  ]);

  // ---------- 模型表 ----------
  let modelsHit: { mtimeMs: number; v: ModelInfo } | null = null;
  async function models(): Promise<ModelInfo> {
    const f = path.join(home, 'models_cache.json');
    let st: fs.Stats;
    try { st = await fsp.stat(f); } catch { return { models: FALLBACK_MODELS, def: { model: null, effort: null } }; }
    if (modelsHit && modelsHit.mtimeMs === st.mtimeMs) return modelsHit.v;
    const d = obj(tryJSON(await fsp.readFile(f, 'utf8').catch(() => '')));
    const seen = new Map<string, ModelDef>();
    const all = arr(d.models).map(obj).sort((a, b) => (num(a.priority) || 99) - (num(b.priority) || 99));
    for (const m of all) {
      if (m.visibility !== 'list') continue;
      const mm = /^gpt-([\d.]+)-([a-z]+)$/.exec(str(m.slug));
      if (!mm) continue;
      if (!seen.has(mm[2])) seen.set(mm[2], { id: str(m.slug), label: mm[2][0].toUpperCase() + mm[2].slice(1) + ' ' + mm[1] });
    }
    const list = [...seen.entries()].sort((a, b) => (SERIES.indexOf(a[0]) + 9) % 9 - (SERIES.indexOf(b[0]) + 9) % 9).map((x) => x[1]).slice(0, 4);
    // config.toml 顶层的默认模型 / 强度
    let def: ModelInfo['def'] = { model: null, effort: null };
    try {
      const t = (await fsp.readFile(path.join(home, 'config.toml'), 'utf8')).split(/^\[/m)[0];
      const eff = (/^model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(t) || [])[1];
      def = { model: (/^model\s*=\s*"([^"]+)"/m.exec(t) || [])[1] || null, effort: EFFORTS.includes(eff as Effort) ? (eff as Effort) : null };
    } catch { /* 没有 config.toml */ }
    const v: ModelInfo = { models: list.length ? list : FALLBACK_MODELS, def };
    modelsHit = { mtimeMs: st.mtimeMs, v };
    return v;
  }

  // ---------- 找文件 ----------
  const fileOf = new Map<string, string>();
  async function walk(): Promise<{ id: string; file: string }[]> {
    const out: { id: string; file: string }[] = [], root = path.join(home, 'sessions');
    const ls = (p: string) => fsp.readdir(p).catch(() => [] as string[]);
    for (const y of await ls(root)) for (const m of await ls(path.join(root, y))) for (const d of await ls(path.join(root, y, m))) {
      for (const f of await ls(path.join(root, y, m, d))) {
        const mm = ROLLOUT.exec(f);
        if (!mm) continue;
        const file = path.join(root, y, m, d, f);
        fileOf.set(mm[1], file);
        out.push({ id: mm[1], file });
      }
    }
    return out;
  }
  async function find(id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;   // 乱七八糟的 id 不值得去翻一遍目录
    const hit = fileOf.get(id);
    if (hit) { try { await fsp.access(hit); return hit; } catch { fileOf.delete(id); } }
    await walk();
    return fileOf.get(id) || null;
  }

  // ---------- 会话摘要（只读文件头） ----------
  const infoCache = new Map<string, { mtimeMs: number; size: number; info: FileInfo }>();
  async function fileInfo(file: string, st: fs.Stats): Promise<FileInfo> {
    const hit = infoCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.info;
    const info: FileInfo = { cwd: null, first: null, sub: false };
    const head = (await readBuf(file, 0, Math.min(st.size, HEAD))).toString('utf8');
    for (const l of head.split('\n')) {
      if (!l) continue;
      if (l.includes('"type":"session_meta"') || l.includes('"type": "session_meta"')) {
        const o = tryJSON(l);
        if (isObj(o) && isObj(o.payload)) {
          const p = o.payload;
          info.cwd = str(p.cwd) || null;
          // 子代理 / 审查开的线程不是用户的会话
          info.sub = isObj(p.source) || /sub_?agent|review|guardian/i.test(String(p.thread_source || ''));
        } else {   // 第一行太长被截断了：只抠 cwd
          const m = l.match(/"cwd":\s*"((?:[^"\\]|\\.)*)"/);
          if (m) info.cwd = str(tryJSON('"' + m[1] + '"')) || null;
        }
        continue;
      }
      if (info.first || l.length > 200000 || (!l.includes('user') && !l.includes('UserMessage'))) continue;
      const o = tryJSON(l);
      if (!isObj(o)) continue;
      const u = userOf(o);
      if (u && (u.t || u.parts.length)) info.first = u.t || '图片';
    }
    infoCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, info });
    return info;
  }
  let titlesHit: { mtimeMs: number; m: Map<string, string> } | null = null;
  async function titles(): Promise<Map<string, string>> {
    const f = path.join(home, 'session_index.jsonl');
    let st: fs.Stats;
    try { st = await fsp.stat(f); } catch { return new Map(); }
    if (titlesHit && titlesHit.mtimeMs === st.mtimeMs) return titlesHit.m;
    const m = new Map<string, string>();
    for (const l of (await fsp.readFile(f, 'utf8')).split('\n')) {
      const o = l ? tryJSON(l) : null;
      if (isObj(o) && str(o.id) && str(o.thread_name)) m.set(str(o.id), str(o.thread_name));   // 追加写，后面的盖前面的
    }
    titlesHit = { mtimeMs: st.mtimeMs, m };
    return m;
  }

  async function list(own: (id: string) => OwnedSession | undefined): Promise<SessionSummary[]> {
    const tt = await titles(), out: SessionSummary[] = [];
    for (const { id, file } of await walk()) {
      let st: fs.Stats;
      try { st = await fsp.stat(file); } catch { continue; }
      const info = await fileInfo(file, st);
      if (info.sub) continue;
      const mine = own(id);
      const title = oneLine(tt.get(id) || (info.first || '').slice(0, 60) || (mine && mine.title) || '');
      if (!title) continue;   // 一句话都没有的空会话
      out.push({ id, title, cwd: info.cwd || (mine && mine.cwd) || HOME, mtimeMs: Math.round(st.mtimeMs) });
    }
    return out;
  }

  // ---------- 读一个会话 ----------
  const imgMemo = new Map<string, ImageRef[]>();   // file:ordinal → 已入库的图
  async function imgsOf(key: string, parts: unknown[]): Promise<ImageRef[]> {
    if (!parts.length) return [];
    const hit = imgMemo.get(key);
    if (hit) return hit;
    const out: ImageRef[] = [];
    for (const p of parts.map(obj)) {
      try {
        const url = p.image_url || p.url || obj(p.image).url || '';
        const m = /^data:(image\/[a-z+]+);base64,(.+)$/s.exec(typeof url === 'string' ? url : '');
        if (m) { out.push(await host.putImage(Buffer.from(m[2], 'base64'), m[1])); continue; }
        const fp = str(p.path || p.file_path || p.local_path);
        const mime = fp && MIME_EXT[path.extname(fp).slice(1).toLowerCase()];
        if (mime) out.push(await host.putImage(await fsp.readFile(fp), mime));
      } catch { /* 读不出来或类型不支持的跳过 */ }
    }
    imgMemo.set(key, out);
    return out;
  }
  async function read(id: string, o: ReadOptions = {}): Promise<Transcript> {
    const file = await find(id);
    const res: Transcript = { items: [], start: 0, title: '', cwd: null, model: null, effort: null, ctx: null, wrap: null, mtimeMs: null, quota: null };
    if (!file) return res;
    const st = await fsp.stat(file);
    const info = await fileInfo(file, st);
    res.cwd = info.cwd;
    res.mtimeMs = st.mtimeMs;
    res.title = oneLine((await titles()).get(id) || (info.first || '').slice(0, 60) || '');
    const end = Math.min(o.end ?? st.size, st.size), start = Math.max(0, end - CHUNK);
    const buf = await readBuf(file, start, end);
    let first = 0;
    if (start > 0) { const i = buf.indexOf(10); first = i < 0 ? buf.length : i + 1; }
    res.start = start + first;
    const cut = o.cut ?? Infinity;
    const text = buf.subarray(first).toString('utf8');
    // 这个文件有没有 item_completed 事件：有就只认它（response_item 里同一句话还会再出现一次）
    const ev = text.includes('"UserMessage"') || text.includes('"AgentMessage"');
    const items: Item[] = [];
    let pos = start + first, t0 = 0;
    for (const l of text.split('\n')) {
      const inRun = pos >= cut;
      pos += Buffer.byteLength(l) + 1;
      if (!l) continue;
      // 工具输出、系统提示这些大行不用解析
      if (l.length > 300000 && !l.includes('"UserMessage"') && !l.includes('"role":"user"') && !l.includes('"role": "user"')) continue;
      if (!/"(event_msg|response_item|turn_context|compacted)"/.test(l.slice(0, 120))) continue;
      const d = tryJSON(l);
      if (!isObj(d)) continue;
      const p = obj(d.payload);
      if (d.type === 'turn_context') { if (str(p.model)) res.model = str(p.model); if (str(p.effort)) res.effort = str(p.effort); continue; }
      if (d.type === 'compacted') { items.push({ r: 'x' }); continue; }
      if (d.type === 'event_msg' && p.type === 'token_count') {
        const u = usageOf(p);
        if (u.ctx) res.ctx = u.ctx;
        if (u.quota) res.quota = u.quota;
        continue;
      }
      if (d.type === 'event_msg' && p.type === 'item_completed' && obj(p.item).type === 'ContextCompaction') { items.push({ r: 'x' }); continue; }
      if (d.type === 'event_msg' && (p.type === 'error' || p.type === 'stream_error') && p.message && !inRun) {
        items.push({ r: 'e', t: String(p.message).split('\n')[0].slice(0, 300) });
        continue;
      }
      const u = userOf(d);
      if (u) {
        if (u.ev !== ev) continue;
        const im = await imgsOf(file + ':' + (d.ordinal ?? pos), u.parts);
        if (!u.t && !im.length) continue;
        const it: Item = { r: 'u', t: u.t };
        if (im.length) it.im = im;
        const ts = Date.parse(str(d.timestamp));
        if (ts) it.ts = ts;
        t0 = ts || 0;
        items.push(it);
        continue;
      }
      const a = agentOf(d);
      if (a) {
        if (a.ev !== ev || !a.t || inRun) continue;
        const last = items[items.length - 1];
        if (last && last.r === 'a') last.t += '\n\n' + a.t; else items.push({ r: 'a', t: a.t });
        const te = Date.parse(str(d.timestamp));
        const now = items[items.length - 1];
        if (te && t0 && now.r === 'a') now.ms = Math.max(0, te - t0);   // 回复用时
      }
    }
    res.items = items.length > MAX_ITEMS ? items.slice(-MAX_ITEMS) : items;
    return res;
  }

  // ---------- 跑一轮 ----------
  function start(req: RunRequest, on: RunEvents): RunHandle {
    const isNew = !req.id;
    let id = req.id;
    const model = /^[a-z0-9][a-z0-9.-]{0,60}$/.test(req.model ?? '') ? req.model : undefined;   // 不合格的不传，让 codex 用它自己 config.toml 里的
    const effort = EFFORTS.includes(req.effort as Effort) ? req.effort : undefined;
    const args = ['exec'];
    if (!isNew) args.push('resume');
    args.push('--json', '--skip-git-repo-check');
    if (model) args.push('-m', model);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    // 前端说明（choices、预览语法、面板叫法）走 developer_instructions；有面板时把面板说明接在后面
    args.push('-c', `developer_instructions=${tomlStr(req.panel ? `${SYS}\n\n${req.panel.instructions}` : SYS)}`);
    // 面板：-c 逐项给出 MCP 服务器（streamable HTTP，口令在地址里；工具直接放行，exec 里没人能批）
    if (req.panel) {
      const { name, url } = req.panel, k = `mcp_servers.${name}`;
      args.push('-c', `${k}.url=${tomlStr(url)}`, '-c', `${k}.default_tools_approval_mode="approve"`,
        '-c', `${k}.startup_timeout_sec=15`, '-c', `${k}.tool_timeout_sec=120`);
    }
    if (sandbox === 'bypass') args.push('--dangerously-bypass-approvals-and-sandbox');
    else args.push('-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"');   // exec 非交互，本来就没人批；resume 没有 -s，所以统一用 -c
    for (const im of req.images) args.push('--image=' + im.path);   // 用 = 绑住：-i 在 exec 里是「后面全吃掉」的可变参数
    if (isNew) args.push('-C', req.cwd); else args.push(req.id as string);
    args.push('-');   // 提示词走标准输入

    let file: string | null = null, off = isNew ? 0 : req.startOff;
    let err = '', textSeen = false, tokBase: number | null = null, tokLast = -1, curModel: string | null = model ?? null;
    const outTexts: string[] = [];   // 标准输出里的 agent_message，会话文件没出字时兜底
    let resolveId!: (s: string) => void, rejectId!: (e: Error) => void, idDone = false;
    const ready = new Promise<string>((r, j) => { resolveId = r; rejectId = j; });
    ready.catch(() => {});
    const gotId = (x: string) => { if (idDone || !x) return; idDone = true; id = x; resolveId(x); };
    const spawnedAt = Date.now();
    const status = statusGate((k, d) => on.status(k, d));

    // --- 会话文件：边跑边读新增的行
    function onLine(d: Obj) {
      const p = obj(d.payload);
      if (d.type === 'turn_context') { if (str(p.model)) curModel = str(p.model); return; }
      if (d.type === 'compacted') { on.compacted(); return; }
      if (d.type === 'response_item') {
        const pt = str(p.type);
        if (pt === 'reasoning') status('think');
        else if (/_call$/.test(pt)) {
          const input = typeof p.input === 'string' ? p.input : JSON.stringify(p.arguments || p.action || '');
          status(toolStatus(str(p.name) + ' ' + pt, input));
        }
        return;
      }
      if (d.type !== 'event_msg') return;
      if (p.type === 'task_started') status('think');
      else if (p.type === 'token_count') {
        const u = usageOf(p);
        if (u.ctx) on.ctx({ used: u.ctx.used, win: u.ctx.win, model: curModel });
        if (u.reasoning != null) {
          const last = num(obj(obj(p.info).last_token_usage).reasoning_output_tokens);
          if (tokBase == null) tokBase = u.reasoning - last;
          const n = Math.max(0, u.reasoning - tokBase);
          if (n !== tokLast) { tokLast = n; on.thinking(n); }
        }
        if (u.quota) on.quota(u.quota);
      } else if ((p.type === 'error' || p.type === 'stream_error') && p.message) err = String(p.message);
      else if (p.type === 'item_completed' && isObj(p.item)) {
        const it = p.item, k = str(it.type);
        if (k === 'AgentMessage') {
          const t = arr(it.content).map((x) => str(obj(x).text)).join('').trim();
          if (t) { textSeen = true; status('write'); on.text(t, true); }   // exec 不逐字下发：一条消息一次给全
        } else if (k === 'Reasoning') status('think');
        else if (k === 'ContextCompaction') on.compacted();
        else if (k === 'Extension' && /web/.test(str(it.kind))) status('web', clip(it.query));
        else if (k === 'WebSearch') status('web', clip(it.query));
        else if (k === 'CommandExecution') status('shell', clip(Array.isArray(it.command) ? it.command.join(' ') : it.command));
        else if (k === 'FileChange') status('edit');
        else if (k === 'CollabAgentToolCall') status('sub');
        else if (k === 'McpToolCall' || k === 'DynamicToolCall') status('work', clip(it.tool || it.name || ''));
      }
    }
    let rest = '', reading = false;
    async function pump() {
      if (reading) return;
      reading = true;
      try {
        if (!file) {
          if (id) file = await find(id);
          if (!file) return;
        }
        const st = await fsp.stat(file).catch(() => null);
        if (!st || st.size <= off) return;
        const buf = await readBuf(file, off, st.size);
        off += buf.length;
        rest += buf.toString('utf8');
        let i: number;
        while ((i = rest.indexOf('\n')) >= 0) {
          const l = rest.slice(0, i);
          rest = rest.slice(i + 1);
          if (!l || (l.length > 300000 && !l.includes('"AgentMessage"'))) continue;
          const d = tryJSON(l);
          if (isObj(d)) { try { onLine(d); } catch (e) { console.error('codex 处理会话文件一行出错', e); } }
        }
      } catch (e) { console.error('codex 读会话文件出错', e); } finally { reading = false; }
    }
    const timer = setInterval(pump, 250);

    // --- 标准输出（--json）：新会话的 id、报错、兜底
    function onOut(d: Obj) {
      const t = str(d.type);
      if (t === 'thread.started') gotId(str(d.thread_id) || str(obj(d.thread).id));
      else if (t === 'turn.failed') err = str(obj(d.error).message) || str(d.error) || err || '这一轮失败了';
      else if (t === 'error') err = str(d.message) || str(obj(d.error).message) || err;
      else if (/^item\./.test(t) && isObj(d.item)) {
        const it = d.item, k = str(it.type) || str(it.item_type);
        if (k === 'agent_message') { if (t === 'item.completed' && it.text) outTexts.push(String(it.text).trim()); }
        else if (file) return;   // 会话文件已经在读了，状态以它为准
        else if (k === 'reasoning') status('think');
        else if (k === 'command_execution') status('shell', clip(it.command));
        else if (k === 'web_search') status('web', clip(it.query));
        else if (k) status(toolStatus(k));
      }
    }

    const stdin = req.text && req.text.trim() ? req.text : '（见图片）';
    const proc = spawnJob(bin() ?? (str(opt.bin) || 'codex'), args, {
      name: 'codex', cwd: req.cwd, env: { ...process.env, CODEX_HOME: home }, stdin, tail: 3000,
      onLine(line) { const d = tryJSON(line); if (isObj(d)) onOut(d); },
      async onEnd({ code, sig, stderr, fail }) {
        clearInterval(timer);
        if (probe) clearInterval(probe);
        const msg = fail || (err ? niceErr(err) : code ? niceErr(stderr) || `退出码 ${code}` : '');
        try {
          if (!fail) {
            if (isNew) await probeOnce();   // 跑得快的一轮没等到定时探测就退了：最后找一次
            await pump(); await sleep(150); await pump();   // 进程退了，文件里可能还有最后几行
            if (!textSeen) for (const t of outTexts) if (t) on.text(t, true);
          }
        } finally {
          if (!idDone) { idDone = true; rejectId(new Error(msg || 'Codex 没起来')); }
          try { on.close(code, sig, msg); } catch (e) { console.error('codex on.close', e); }
        }
      },
    });

    // 新会话：id 是 Codex 自己起的。标准输出没给的话，找「开跑之后新出现、cwd 对得上」的会话文件
    let probe: NodeJS.Timeout | null = null;
    async function probeOnce() {
      if (idDone) return;
      try {
        const real = await fsp.realpath(req.cwd).catch(() => req.cwd);
        for (const { id: x, file: f } of await walk()) {
          const st = await fsp.stat(f).catch(() => null);
          if (!st || st.birthtimeMs < spawnedAt - 2000) continue;
          const info = await fileInfo(f, st);
          if (info.cwd === req.cwd || info.cwd === real) { gotId(x); break; }
        }
      } catch (e) { console.error('codex 找新会话出错', e); }
    }
    if (isNew) probe = setInterval(probeOnce, 700);
    else gotId(id as string);   // 续聊：id 已知，文件在 pump 里按需找
    return { proc, ready };
  }

  return {
    id: 'codex',
    name: 'Codex',
    caps: { quota: true, compact: false, ultra: false, panels: true },
    available: () => bin() !== null && fs.existsSync(home),
    models,
    list,
    find,
    read,
    start,
  };
};
