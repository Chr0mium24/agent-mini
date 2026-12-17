// 面板的 MCP 服务：一个只绑 127.0.0.1 的 HTTP 服务（MCP 的 streamable HTTP，JSON-RPC，最少实现 initialize / tools/list / tools/call）。
// 地址里带口令：/mcp/<口令>。口令是每一轮现发的、绑定「哪个会话」，这一轮跑完就作废；不认识的口令一律同一个 404。
// 服务只给本机的 CLI 子进程用：Host 必须是 127.0.0.1 / localhost 加本服务的端口（防 DNS 重绑定），带 Origin 的（浏览器发的）一律拒绝。
import crypto from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ToolDef } from './schema.ts';

export interface TokenRec {
  /** 后端 id */
  b: string;
  /** 会话 id；新会话要等适配器报出来才有 */
  id: string | null;
  cwd: string;
  /** 这一轮开始的时间 */
  at: number;
}
export interface McpHandlers {
  tools: ToolDef[];
  instructions(rec: TokenRec): Promise<string>;
  call(rec: TokenRec, name: string, args: unknown): Promise<{ text: string; isError: boolean }>;
}
export interface Issued { url: string; rec: TokenRec; revoke(): void }
export interface Mcp {
  /** 开始监听（随机端口，只绑 127.0.0.1）；已经在听就直接返回端口 */
  listen(): Promise<number>;
  close(): Promise<void>;
  /** 发一个这一轮用的口令；服务没起就抛错 */
  issue(rec: TokenRec): Issued;
  /** 现在有效的口令数（测试用） */
  live(): number;
}

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 2e6;
const TOKEN_TTL = 6 * 3600e3;   // 一轮再长也不会超过：兜底，防哪一轮没收到「结束」口令一直挂着
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface RpcOk { jsonrpc: '2.0'; id: unknown; result: unknown }
interface RpcErr { jsonrpc: '2.0'; id: unknown; error: { code: number; message: string } }
const ok = (id: unknown, result: unknown): RpcOk => ({ jsonrpc: '2.0', id, result });
const err = (id: unknown, code: number, message: string): RpcErr => ({ jsonrpc: '2.0', id, error: { code, message } });

export function createMcp(h: McpHandlers): Mcp {
  const tokens = new Map<string, TokenRec>();   // sha256(口令) → 记录
  let server: http.Server | null = null;
  let port = 0;
  let starting: Promise<number> | null = null;
  let sweeper: NodeJS.Timeout | null = null;

  async function rpc(rec: TokenRec, m: unknown): Promise<RpcOk | RpcErr | null> {
    if (!isObj(m) || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return err(isObj(m) ? m.id ?? null : null, -32600, 'Invalid Request');
    const id = m.id;
    if (id === undefined || id === null) return null;   // 通知（如 notifications/initialized）不回话
    const p = isObj(m.params) ? m.params : {};
    switch (m.method) {
      case 'initialize': {
        const want = typeof p.protocolVersion === 'string' ? p.protocolVersion : '';
        return ok(id, {
          protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'agent-mini-panel', version: '1' },
          instructions: await h.instructions(rec),
        });
      }
      case 'ping': return ok(id, {});
      case 'tools/list': return ok(id, { tools: h.tools });
      case 'tools/call': {
        const name = typeof p.name === 'string' ? p.name : '';
        if (!name) return err(id, -32602, 'name 是必须的');
        const r = await h.call(rec, name, p.arguments ?? {});
        return ok(id, { content: [{ type: 'text', text: r.text }], isError: r.isError });
      }
      default: return err(id, -32601, `Method not found: ${m.method.slice(0, 40)}`);
    }
  }

  function readBody(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let n = 0, over = false;
      req.on('data', (c: Buffer) => { n += c.length; if (n > MAX_BODY) { over = true; chunks.length = 0; } else if (!over) chunks.push(c); });
      req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(null));
    });
  }
  const reply = (res: ServerResponse, code: number, body?: unknown, extra: Record<string, string> = {}) => {
    const buf = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    res.writeHead(code, { ...(buf ? { 'Content-Type': 'application/json', 'Content-Length': buf.length } : {}), 'Cache-Control': 'no-store', ...extra });
    res.end(buf);
  };

  async function onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(res, 403);
    if (req.headers.origin) return reply(res, 403);   // 浏览器发的：这个服务只给本机的 CLI 用
    const m = /^\/mcp\/([A-Za-z0-9_-]{20,64})$/.exec((req.url || '').split('?')[0]!);
    const rec = m ? tokens.get(sha(m[1]!)) : undefined;
    if (!rec) { req.resume(); return reply(res, 404); }
    if (req.method !== 'POST') { req.resume(); return reply(res, 405, undefined, { Allow: 'POST' }); }
    const raw = await readBody(req);
    if (raw === null) return reply(res, 413);
    let msg: unknown;
    try { msg = JSON.parse(raw); } catch { return reply(res, 400, err(null, -32700, 'Parse error')); }
    if (Array.isArray(msg)) {   // 老版本允许批量
      const out = (await Promise.all(msg.map((x) => rpc(rec, x)))).filter((x) => x !== null);
      return out.length ? reply(res, 200, out) : reply(res, 202);
    }
    const out = await rpc(rec, msg);
    return out ? reply(res, 200, out) : reply(res, 202);
  }

  function listen(): Promise<number> {
    if (server) return Promise.resolve(port);
    starting ??= new Promise<number>((resolve, reject) => {
      const s = http.createServer((req, res) => {
        res.on('error', () => {}); req.on('error', () => {});
        onRequest(req, res).catch((e) => { console.error('panel mcp', e); if (!res.headersSent) reply(res, 500); else res.destroy(); });
      });
      s.once('error', (e) => { starting = null; reject(e); });
      s.listen(0, '127.0.0.1', () => {
        server = s; port = (s.address() as { port: number }).port;
        s.on('error', (e) => console.error('panel mcp server', e));
        sweeper = setInterval(() => { const now = Date.now(); for (const [k, r] of tokens) if (now - r.at > TOKEN_TTL) tokens.delete(k); }, 600e3);
        sweeper.unref();
        resolve(port);
      });
    });
    return starting;
  }
  async function close(): Promise<void> {
    if (sweeper) clearInterval(sweeper);
    sweeper = null; tokens.clear();
    const s = server;
    server = null; starting = null; port = 0;
    if (s) await new Promise<void>((done) => { s.close(() => done()); s.closeAllConnections(); });
  }
  function issue(rec: TokenRec): Issued {
    if (!server) throw new Error('面板的 MCP 服务还没起来');
    const token = crypto.randomBytes(24).toString('base64url');
    const key = sha(token);
    tokens.set(key, rec);
    return { url: `http://127.0.0.1:${port}/mcp/${token}`, rec, revoke: () => { tokens.delete(key); } };
  }
  return { listen, close, issue, live: () => tokens.size };
}
