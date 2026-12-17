// 面板测试共用：起一个带面板的假后端、当「CLI」去调 MCP 工具、造会话
import fs from 'node:fs';
import http from 'node:http';
import type { PanelAccess } from '../../src/adapters/types.ts';
import { HOME, startServer } from '../fakes/harness.ts';
import type { Harness, StartOpts } from '../fakes/harness.ts';

export const cwd = `${HOME}/proj`;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const startPanels = (o: StartOpts = {}): Promise<Harness> => startServer({ ...o, fake: { panels: true, ...o.fake } });

export interface Rpc { status: number; body: Record<string, unknown> | null; headers: http.IncomingHttpHeaders }
/** 往 MCP 地址发一条 JSON-RPC（用 url 里的地址；headers 可以改 Host / 加 Origin 之类） */
export function rpc(url: string, msg: unknown, headers: Record<string, string> = {}, method = 'POST'): Promise<Rpc> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = typeof msg === 'string' ? msg : JSON.stringify(msg);
    const r = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        let body: Record<string, unknown> | null = null;
        try { body = t ? JSON.parse(t) as Record<string, unknown> : null; } catch { /* 不是 JSON */ }
        resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
      });
    });
    r.on('error', reject);
    r.end(method === 'POST' ? payload : undefined);
  });
}

let nextId = 1;
export interface ToolRes { text: string; isError: boolean }
/** 像 CLI 那样调一个工具 */
export async function callTool(access: PanelAccess, name: string, args: unknown = {}): Promise<ToolRes> {
  const r = await rpc(access.url, { jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } });
  const res = r.body?.result as { content: { text: string }[]; isError: boolean } | undefined;
  if (!res) throw new Error('没有 result：' + JSON.stringify(r.body) + ' status=' + r.status);
  return { text: res.content[0]!.text, isError: res.isError };
}

export interface Live { id: string; access: PanelAccess; call(name: string, args?: unknown): Promise<ToolRes>; finish(): Promise<void> }
/** 起一轮「一直在跑」的会话：拿到这一轮的 MCP 入口，测试把自己当成 CLI */
export async function liveSession(h: Harness, text = 'slow 开面板', extra: Record<string, unknown> = {}): Promise<Live> {
  const before = h.fake.calls.length;
  const r = await h.send({ cwd, text, b: 'fake', ...extra });
  const id = String(r.id);
  const req = h.fake.calls[before]!;
  if (!req.panel) throw new Error('这一轮没有带 panel');
  return {
    id, access: req.panel,
    call: (name, args) => callTool(req.panel!, name, args),
    async finish() {
      h.fake.finish(id);
      const s = await h.sse(`/api/stream?id=${id}`);
      await s.wait((e) => e.k === 'end' || e.k === 'idle');
      s.close();
    },
  };
}

export const opt = (id: string, label = id) => ({ id, label });
export const choiceItem = (id = 'i1', fid = 'f1') => ({ id, title: `项 ${id}`, fields: [{ id: fid, type: 'choice', options: [opt('a'), opt('b'), opt('c')], value: 'b' }] });
export const openArgs = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: '测试', about: '测试用', submit: '提交', items: [choiceItem()], ...extra });

/** 关掉服务但保留数据目录（harness.close 会连数据目录一起删）：测「重启」用 */
export async function closeKeepData(h: Harness): Promise<void> {
  h.app.runs.stopAll();
  for (const p of h.fake.procs.values()) p.kill('SIGKILL');
  await new Promise((ok) => setTimeout(ok, 80));
  await h.app.close();
  fs.rmSync(h.publicDir, { recursive: true, force: true });
}
