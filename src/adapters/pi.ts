// pi（@earendil-works/pi-coding-agent）适配器：列会话、读会话、跑一轮。
// 会话文件 ~/.pi/agent/sessions/<cwd 编码>/<时间>_<uuid>.jsonl：第一行 {type:'session', id, cwd}，之后每行带 id / parentId，
//   是一棵树（/tree、重试会分叉），当前分支 = 从最后一行沿 parentId 往回走。
// 跑一轮：`pi --mode json -p --session-id <uuid>`，提示词走标准输入；标准输出逐字给 text_delta（实测 1.4.0）。
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EFFORTS } from './types.ts';
import { clientInstructions } from './client.ts';
import type {
  Adapter, AdapterHost, CreateAdapter, Effort, ImageRef, Item, ModelDef, ModelInfo, OwnedSession, PanelAccess, Quota, QuotaWindow, ReadOptions, RunEvents,
  RunHandle, RunRequest, SessionSummary, StatusKey, Transcript,
} from './types.ts';
import type { Obj } from '../lib/jsonl.ts';
import { UUID, arr, clip, expandHome, findBin, isObj, num, obj, readBuf, spawnJob, statusGate, str, tryJSON } from '../lib/jsonl.ts';

// 转盘放得下 4 个：config 的 models 没写就用这几个里 pi 现在真能用的；窗口大小取自 pi --list-models
const WANT: ModelDef[] = [
  { id: 'opencode-go/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' }, { id: 'opencode-go/glm-5.3', label: 'GLM-5.3' },
  { id: 'opencode-go/glm-5.3-flash', label: 'GLM-5.3-Flash' }, { id: 'opencode-go/kimi-k3', label: 'Kimi K3' },
];
// opencode-go 套餐额度：GET https://opencode.ai/zen/go/v1/usage，Bearer 是 pi auth.json 里 opencode-go 的 key；
// 回 { usage: { rolling, weekly, monthly } }，percent 0–100，resetsAt 是 ISO 时间。映射成和 Claude / Codex 一样的额度窗口
const GO_USAGE = 'https://opencode.ai/zen/go/v1/usage';
function goWin(v: unknown): QuotaWindow | null {
  if (!isObj(v) || typeof v.percent !== 'number' || !Number.isFinite(v.percent)) return null;
  const t = typeof v.resetsAt === 'string' ? Date.parse(v.resetsAt) : NaN;
  return { utilization: Math.min(1, Math.max(0, v.percent / 100)), resetsAt: Number.isFinite(t) ? Math.floor(t / 1000) : null };
}
function goQuota(j: unknown): Quota | null {
  const u = obj(obj(j).usage);
  const fh = goWin(u.rolling), sd = goWin(u.weekly), mo = goWin(u.monthly);
  return fh || sd || mo ? { fh, sd, mo, at: Date.now() } : null;
}
const SYS = clientInstructions();
const FILE = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
const CHUNK = 6 * 1024 * 1024;
const MAX_ITEMS = 600;
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const sizeOf = (s: string | undefined): number | null => {   // 「128K」「1M」→ 字数
  const m = /^([\d.]+)([KM]?)$/.exec(s || '');
  return m ? Math.round(Number(m[1]) * (m[2] === 'M' ? 1e6 : m[2] === 'K' ? 1e3 : 1)) : null;
};

// 命令行 @图片 会在消息里留一段 <file name="…"></file>，只是个路径，不显示
const clean = (t: unknown): string => String(t || '').replace(/<file name="[^"]*\.(?:png|jpe?g|gif|webp)">[^<]*<\/file>\n?/gi, '').trim();
const textBlocks = (c: unknown): string[] => (Array.isArray(c) ? c.map(obj).filter((x) => x.type === 'text').map((x) => str(x.text)) : []);
const textOf = (c: unknown): string => (typeof c === 'string' ? c : textBlocks(c).join('\n'));
const asst = (c: unknown): string => (Array.isArray(c) ? textBlocks(c).map((t) => t.trim()).filter(Boolean).join('\n\n') : String(c || '').trim());
const modelOf = (m: Obj): string | null => (str(m.provider) && str(m.model) ? str(m.provider) + '/' + str(m.model) : null);

// 工具调用 → (状态, 细节)
function tool(name: unknown, a: Obj): [StatusKey, string] {
  const n = String(name || ''), f = a.path ? path.basename(String(a.path)) : '';
  if (n === 'bash') return ['shell', clip(a.command)];
  if (n === 'read') return ['read', clip(f)];
  if (/^(edit|write)$/.test(n)) return ['edit', clip(f)];
  if (/web|fetch/i.test(n)) return ['web', clip(a.query || a.url)];
  if (/^(grep|find|ls)$/.test(n)) return ['search', clip(a.pattern || f)];
  if (/agent/i.test(n)) return ['sub', clip(a.description)];
  return ['work', clip(n)];
}

interface FileInfo { cwd: string | null; name: string | null; first: string | null; sub: boolean; size: number; mtimeMs: number }
const titleOf = (i: FileInfo): string => oneLine((!i.sub && i.name) || (i.first || '').slice(0, 60) || '');

// 服务商的报错多半是「402: {"message":"…","type":…}」：只留里面那句话
function niceErr(e: unknown): string {
  const s = String(e || '').trim(), m = /^(\d{3})?[:\s]*(\{.*\})$/s.exec(s);
  const d = m ? obj(tryJSON(m[2])) : {};
  const msg = str(d.message) || str(obj(d.error).message);
  return msg ? (m?.[1] ? m[1] + '：' : '') + msg : s || '出错了';
}

export const createPi: CreateAdapter = (host: AdapterHost): Adapter => {
  const opt = host.options;
  const HOME = os.homedir();
  const home = expandHome(str(opt.home) || path.join(HOME, '.pi', 'agent'));
  const bin = (): string | null => findBin('pi', str(opt.bin) || undefined,
    ['/opt/homebrew/bin/pi', '/usr/local/bin/pi', path.join(HOME, '.local', 'bin', 'pi')]);
  // config 里写的 models：[["provider/id", "显示名"], …]
  const want: ModelDef[] | null = Array.isArray(opt.models)
    ? opt.models.filter((m): m is [string, string] => Array.isArray(m) && typeof m[0] === 'string').map((m) => ({ id: m[0], label: String(m[1] ?? m[0]) }))
    : null;
  // pi 是 `env node` 脚本；被服务管理器拉起时 PATH 很短，可能找不到 node，它跑的命令也要用到 homebrew
  const envOf = (): NodeJS.ProcessEnv => {
    const exe = bin();
    const dirs = [...(exe ? [path.dirname(exe)] : []), path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.local', 'bin'),
      ...(process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':')];
    return { ...process.env, PATH: [...new Set(dirs)].join(':') };
  };

  // ---------- 额度（opencode-go 套餐） ----------
  const usageUrl = str(opt.quotaUrl) || GO_USAGE;
  // key 在 pi 的 auth.json 的 opencode-go 条目里；没有就看环境变量（pi 自己也认 OPENCODE_API_KEY）
  function goKey(): string | null {
    try {
      const k = str(obj(obj(tryJSON(fs.readFileSync(path.join(home, 'auth.json'), 'utf8')))['opencode-go']).key);
      if (k) return k;
    } catch { /* 没有 auth.json 或读不了 */ }
    return str(process.env.OPENCODE_API_KEY) || null;
  }
  // 主动问一次（就一个 GET，不花模型额度）；问不到就当没有
  async function refreshQuota(): Promise<Quota | null> {
    const key = goKey();
    if (!key) return null;
    try {
      const res = await fetch(usageUrl, { headers: { authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(15e3) });
      if (!res.ok) return null;
      return goQuota(await res.json());
    } catch { return null; }
  }

  // ---------- 模型 ----------
  // 各模型的上下文窗口：pi --list-models 里取，十分钟刷一次；记在本子里，重启后读会话不用先等它
  let win = new Map<string, number>(Object.entries(host.memo.get<Record<string, number>>('ctxWin') ?? {})), winAt = 0, loading: Promise<void> | null = null;
  function refresh(): Promise<void> | null {
    const exe = bin();
    if (!exe || loading || Date.now() - winAt < 600e3) return loading;
    loading = new Promise<void>((resolve) => {
      const p = execFile(exe, ['--offline', '--list-models'], { env: envOf(), timeout: 60e3, maxBuffer: 4e6 }, (e, out, err) => {
        const m = new Map<string, number>();
        for (const l of String((out || '') + '\n' + (err || '')).split('\n')) {
          const c = l.trim().split(/\s+/);
          const n = c.length >= 6 ? sizeOf(c[2]) : null;
          if (n) m.set(c[0] + '/' + c[1], n);
        }
        if (m.size) { win = m; host.memo.set('ctxWin', Object.fromEntries(m)); } else console.error('pi 模型表', e && e.message);
        winAt = Date.now(); loading = null; resolve();
      });
      p.stdin?.end();
    });
    return loading;
  }
  async function models(): Promise<ModelInfo> {
    const p = refresh();
    if (p && !win.size) await p;
    let list: ModelDef[];
    if (want) list = want.slice(0, 4);
    else {
      const ok = WANT.filter((m) => win.has(m.id));
      // 默认的那几个都没有：用 pi 自己报的前几个，总比放几个跑不起来的强
      list = (ok.length ? ok : win.size ? [...win.keys()].map((id) => ({ id, label: id.split('/').slice(1).join('/') || id })) : WANT).slice(0, 4);
    }
    const s = obj(tryJSON(await fsp.readFile(path.join(home, 'settings.json'), 'utf8').catch(() => '')));
    const d = str(s.defaultProvider) + '/' + str(s.defaultModel);
    const lvl = str(s.defaultThinkingLevel) as Effort;
    return { models: list, def: { model: list.some((m) => m.id === d) ? d : (list[0] && list[0].id) || null, effort: EFFORTS.includes(lvl) ? lvl : 'high' } };
  }

  // ---------- 找文件 ----------
  const fileOf = new Map<string, string>();
  async function walk(): Promise<{ id: string; file: string }[]> {
    const root = path.join(home, 'sessions'), out: { id: string; file: string }[] = [];
    const ls = (p: string) => fsp.readdir(p).catch(() => [] as string[]);
    for (const d of await ls(root)) for (const f of await ls(path.join(root, d))) {
      const m = FILE.exec(f);
      if (!m) continue;
      const file = path.join(root, d, f);
      fileOf.set(m[1], file);
      out.push({ id: m[1], file });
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
  // start 是同步的，续聊要在起进程前知道文件路径（--session-id 只在当前目录那一组里找，所以得给路径）
  function findSync(id: string): string | null {
    const hit = fileOf.get(id);
    if (hit && fs.existsSync(hit)) return hit;
    const root = path.join(home, 'sessions');
    try {
      for (const d of fs.readdirSync(root)) {
        for (const f of fs.readdirSync(path.join(root, d)).filter((x) => x.endsWith(`_${id}.jsonl`))) return path.join(root, d, f);
      }
    } catch { /* 没有会话目录 */ }
    return null;
  }

  // ---------- 会话摘要（只读文件头） ----------
  const infoCache = new Map<string, FileInfo>();
  async function fileInfo(file: string, st: fs.Stats): Promise<FileInfo> {
    const hit = infoCache.get(file);
    // 标题、目录都在文件头：读到过就不用因为文件变长再读
    if (hit && (hit.first || (hit.size === st.size && hit.mtimeMs === st.mtimeMs))) return hit;
    const info: FileInfo = { cwd: null, name: null, first: null, sub: false, size: st.size, mtimeMs: st.mtimeMs };
    const head = (await readBuf(file, 0, Math.min(st.size, 384 * 1024))).toString('utf8');
    for (const l of head.split('\n')) {
      if (!/^\{"type":"(session|session_info|message)"/.test(l)) continue;
      if (l.startsWith('{"type":"message"') && !l.slice(0, 260).includes('"role":"user"')) continue;
      const o = tryJSON(l);
      if (!isObj(o)) continue;
      if (o.type === 'session') info.cwd = str(o.cwd) || null;
      else if (o.type === 'session_info') {
        info.name = str(o.name) || null;
        if (/#[0-9a-f]{8}$/.test(str(o.name))) info.sub = true;   // 子代理开的会话
      } else {
        const c = obj(o.message).content;
        info.first = clean(textOf(c)) || (Array.isArray(c) && c.some((x) => obj(x).type === 'image') ? '图片' : null);
        if (info.first) break;
      }
    }
    infoCache.set(file, info);
    return info;
  }

  async function list(own: (id: string) => OwnedSession | undefined): Promise<SessionSummary[]> {
    const out: SessionSummary[] = [];
    for (const { id, file } of await walk()) {
      const st = await fsp.stat(file).catch(() => null);
      if (!st) continue;
      const i = await fileInfo(file, st).catch(() => null);
      if (!i || i.sub) continue;
      const mine = own(id);
      const title = titleOf(i) || oneLine((mine && mine.title) || '');
      if (!title) continue;
      out.push({ id, title, cwd: i.cwd || (mine && mine.cwd) || HOME, mtimeMs: Math.round(st.mtimeMs) });
    }
    return out;
  }

  // ---------- 读一个会话 ----------
  // 当前分支上有哪些行（别的分支、退回去重写之前的那些不显示）
  function branch(text: string): Set<string> {
    const up = new Map<string, string | null>();
    let leaf: string | null = null;
    for (const l of text.split('\n')) {
      if (!l) continue;
      const m = /^\{"type":"[a-z_]+","id":"([^"]+)","parentId":(?:null|"([^"]+)")/.exec(l);
      if (m) { up.set(m[1], m[2] || null); leaf = m[1]; continue; }
      const o = tryJSON(l);
      if (isObj(o) && str(o.id) && o.type !== 'session') { up.set(str(o.id), str(o.parentId) || null); leaf = str(o.id); }
    }
    const on = new Set<string>();
    for (let x = leaf; x && !on.has(x); x = up.get(x) ?? null) on.add(x);
    return on;
  }
  const imgMemo = new Map<string, ImageRef[]>();
  async function read(id: string, o: ReadOptions = {}): Promise<Transcript> {
    const res: Transcript = { items: [], start: 0, title: '', cwd: null, model: null, effort: null, ctx: null, wrap: null, mtimeMs: null };
    const file = await find(id);
    if (!file) return res;
    const st = await fsp.stat(file), info = await fileInfo(file, st);
    res.cwd = info.cwd;
    res.title = titleOf(info);
    res.mtimeMs = st.mtimeMs;
    // 每次都读整个文件，不按块读：当前分支要从最后一行沿 parentId 一路往回走，翻到更早的一页时，
    // 那一页的行也得知道自己在不在分支上，所以整份的 id / parentId 都要
    const whole = await readBuf(file, 0, st.size), on = branch(whole.toString('utf8'));
    const end = Math.min(o.end ?? st.size, whole.length);
    let start = Math.max(0, end - CHUNK);
    if (start > 0) { const i = whole.indexOf(10, start); start = i < 0 || i >= end ? end : i + 1; }
    res.start = start;
    const cut = o.cut ?? Infinity, items: Item[] = [];
    let pos = start, err: string | null = null, t0 = 0;
    for (const l of whole.subarray(start, end).toString('utf8').split('\n')) {
      const inRun = pos >= cut;
      pos += Buffer.byteLength(l) + 1;
      if (!l || (l.startsWith('{"type":"message"') && /"role":"(toolResult|system)"/.test(l.slice(0, 220)))) continue;
      const d = tryJSON(l);
      if (!isObj(d) || !on.has(str(d.id))) continue;
      if (d.type === 'model_change') { res.model = str(d.provider) + '/' + str(d.modelId); continue; }
      if (d.type === 'thinking_level_change') { res.effort = str(d.thinkingLevel) || null; continue; }
      if (d.type === 'session_info' && d.name) { res.title = str(d.name); continue; }
      if (d.type === 'compaction') { items.push({ r: 'x' }); res.ctx = null; continue; }
      if (d.type !== 'message' || !isObj(d.message)) continue;
      const m = d.message;
      if (m.role === 'user') {
        const it: Item = { r: 'u', t: clean(textOf(m.content)) };
        const pics = Array.isArray(m.content) ? m.content.map(obj).filter((x) => x.type === 'image' && x.data) : [];
        if (pics.length) {
          const k = id + ':' + str(d.id);
          if (!imgMemo.has(k)) {
            const a: ImageRef[] = [];
            for (const p of pics) { try { a.push(await host.putImage(Buffer.from(str(p.data), 'base64'), str(p.mimeType))); } catch { /* 类型不支持的跳过 */ } }
            imgMemo.set(k, a);
          }
          const im = imgMemo.get(k);
          if (im && im.length) it.im = im;
        }
        err = null;
        if (!it.t && !it.im) continue;
        const ts = Date.parse(str(d.timestamp));
        if (ts) it.ts = ts;
        t0 = ts || 0;
        items.push(it);
      } else if (m.role === 'assistant') {
        const md = modelOf(m);
        if (md) res.model = md;
        const total = num(obj(m.usage).totalTokens);
        if (total) res.ctx = { used: total, win: (md && win.get(md)) || null };
        err = m.stopReason === 'error' ? niceErr(m.errorMessage) : null;   // 自动重试成功的就不用报了
        const t = asst(m.content);
        if (!t || inRun) continue;
        const last = items[items.length - 1];
        if (last && last.r === 'a') last.t += '\n\n' + t; else items.push({ r: 'a', t });
        const te = Date.parse(str(d.timestamp));
        const now = items[items.length - 1];
        if (te && t0 && now.r === 'a') now.ms = Math.max(0, te - t0);   // 回复用时
      }
    }
    if (err && cut === Infinity && end === st.size) items.push({ r: 'e', t: err.split('\n')[0].slice(0, 300) });
    res.items = items.length > MAX_ITEMS ? items.slice(-MAX_ITEMS) : items;
    return res;
  }

  /** 面板：pi 的 MCP 服务器只从 mcp.json 读，给一轮临时挂一个要走扩展 API（pi.registerMcpServer）。
      所以每轮写一个一次性扩展文件用 --extension 带上（exposure: direct：8 个工具直接声明给模型，不走 codemode），跑完删掉 */
  function panelExt(panel: PanelAccess): { args: string[]; cleanup: () => void } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-panel-'));
    const file = path.join(dir, 'panel.js');
    fs.writeFileSync(file, `export default function (pi) {\n  pi.registerMcpServer(${JSON.stringify(panel.name)}, { url: ${JSON.stringify(panel.url)}, `
      + `exposure: 'direct', timeout: 120, description: 'agent-mini 的面板：给用户开的临时小应用' });\n}\n`);
    return {
      args: ['--extension', file],
      cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉就算了 */ } },
    };
  }

  // ---------- 跑一轮 ----------
  function start(req: RunRequest, on: RunEvents): RunHandle {
    const id = req.id ?? crypto.randomUUID();
    // 续聊用文件路径（--session-id 只在当前目录那一组里找）；新会话由这边定 id
    const file = req.id ? findSync(id) : null;
    const args = ['--mode', 'json', '-p', ...(file ? ['--session', file] : ['--session-id', id]),
      '--exclude-tools', 'ask_user_question'];   // 没有终端界面可弹问题，让它直接用文字问
    if (req.model && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,100}$/.test(req.model)) args.push('--model', req.model);
    if (EFFORTS.includes(req.effort as Effort)) args.push('--thinking', req.effort as string);
    for (const im of req.images) args.push('@' + im.path);
    let cleanPanel = (): void => {};
    let sys = SYS;
    if (req.panel) {
      const ext = panelExt(req.panel);
      cleanPanel = ext.cleanup;
      args.push(...ext.args);
      sys += `\n\n${req.panel.instructions}`;
    }
    args.push('--append-system-prompt', sys);

    let err = '', tok = 0, seg = true;
    const status = statusGate((k, d) => on.status(k, d));
    function ev(d: Obj) {
      const e = obj(d.assistantMessageEvent), m = obj(d.message);
      if (d.type === 'message_update') {
        if (e.type === 'thinking_start') status('think');
        else if (e.type === 'text_start') { seg = true; status('write'); }
        else if (e.type === 'text_delta' && e.delta) {
          const t = seg ? str(e.delta).replace(/^\s+/, '') : str(e.delta);
          if (t) { on.text(t, seg); seg = false; }
        }
      } else if (d.type === 'message_start' && m.role === 'assistant') { err = ''; status('think'); }
      else if (d.type === 'message_end' && m.role === 'assistant') {
        const u = obj(m.usage), md = modelOf(m);
        if (num(u.totalTokens)) on.ctx({ used: num(u.totalTokens), win: (md && win.get(md)) || null, model: md });
        if (num(u.reasoning)) on.thinking(tok += num(u.reasoning));
        if (m.stopReason === 'error') err = niceErr(m.errorMessage);
      } else if (d.type === 'tool_execution_start') status(...tool(d.toolName, obj(d.args)));
      else if (d.type === 'compaction_start') status('compact');
      else if (d.type === 'compaction_end' && d.result && !d.aborted) on.compacted();
    }
    const proc = spawnJob(bin() ?? (str(opt.bin) || 'pi'), args, {
      name: 'pi', cwd: req.cwd, env: envOf(), stdin: req.text && req.text.trim() ? req.text : '（见图片）', tail: 4000,
      onLine(line) { const d = tryJSON(line); if (isObj(d)) ev(d); },
      onEnd({ code, sig, stderr, fail }) {
        cleanPanel();
        const s = stderr.split('\n').filter((l) => l.trim() && !/^Warning:/.test(l)).join('\n').trim();
        on.close(code, sig, fail || (err || (code ? s.slice(-600) || `退出码 ${code}` : '')).slice(0, 600));
        void refreshQuota().then((q) => { if (q) on.quota(q); });   // 这一轮用掉的额度顺手更新（问不到就算了）
      },
    });
    return { proc, ready: Promise.resolve(id) };
  }

  return {
    id: 'pi',
    name: 'pi',
    // 配了 opencode-go 的 key 才报额度：没配的后端页面不画额度圈
    caps: { get quota() { return goKey() !== null; }, compact: false, ultra: false, panels: true },
    available: () => bin() !== null && fs.existsSync(home),
    models,
    list,
    find,
    read,
    start,
    refreshQuota,
  };
};
