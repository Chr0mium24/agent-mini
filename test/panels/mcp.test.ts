// 面板的 MCP 服务：协议、口令（每轮一次性、绑会话）、只收本机的请求
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startServer } from '../fakes/harness.ts';
import type { Harness } from '../fakes/harness.ts';
import { TOOL_NAMES } from '../../src/panels/schema.ts';
import { callTool, cwd, liveSession, openArgs, rpc, startPanels } from './helpers.ts';

describe('MCP 协议', () => {
  let h: Harness;
  before(async () => { h = await startPanels(); });
  after(() => h.close());

  it('initialize / tools/list / ping / 通知 / 未知方法', async () => {
    const s = await liveSession(h);
    const url = s.access.url;
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[A-Za-z0-9_-]{32}$/);
    assert.equal(s.access.name, 'minipanel');
    const init = await rpc(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    assert.equal(init.status, 200);
    const r = init.body!.result as { protocolVersion: string; capabilities: { tools: object }; serverInfo: { name: string }; instructions: string };
    assert.equal(r.protocolVersion, '2025-03-26');
    assert.ok(r.capabilities.tools);
    assert.equal(r.serverInfo.name, 'agent-mini-panel');
    assert.match(r.instructions, /面板/);
    assert.equal(init.body!.id, 1);
    // 不认识的协议版本：回我们支持的最新的
    const init2 = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    assert.equal((init2.body!.result as { protocolVersion: string }).protocolVersion, '2025-06-18');
    // 通知：202、没有内容
    const note = await rpc(url, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(note.status, 202);
    assert.equal(note.body, null);
    const list = await rpc(url, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
    const tools = (list.body!.result as { tools: { name: string; description: string; inputSchema: { type: string } }[] }).tools;
    assert.deepEqual(tools.map((t) => t.name), TOOL_NAMES);
    assert.deepEqual(tools.map((t) => t.name).sort(),
      ['close_panel', 'open_html', 'open_panel', 'open_saved', 'read_panel', 'read_saved', 'update_html', 'update_panel']);
    assert.ok(tools.every((t) => t.description && t.inputSchema.type === 'object'));
    assert.deepEqual((await rpc(url, { jsonrpc: '2.0', id: 4, method: 'ping' })).body!.result, {});
    const bad = await rpc(url, { jsonrpc: '2.0', id: 5, method: 'resources/list' });
    assert.equal((bad.body!.error as { code: number }).code, -32601);
    assert.equal(bad.body!.id, 5);
    await s.finish();
  });

  it('坏请求：不是 JSON、不是 JSON-RPC、批量、tools/call 缺名字', async () => {
    const s = await liveSession(h);
    const url = s.access.url;
    const p = await rpc(url, '{oops');
    assert.equal(p.status, 400);
    assert.equal((p.body!.error as { code: number }).code, -32700);
    const inv = await rpc(url, { id: 1, method: 'ping' });
    assert.equal((inv.body!.error as { code: number }).code, -32600);
    const batch = await rpc(url, [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
    assert.equal(batch.status, 200);
    assert.deepEqual((batch.body as unknown as { id: number }[]).map((x) => x.id), [1, 2]);
    const noName = await rpc(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} });
    assert.equal((noName.body!.error as { code: number }).code, -32602);
    // 不存在的工具、参数不是对象：是「工具出错」（isError），让模型看见原因，不是协议错误
    const t1 = await s.call('nope', {});
    assert.deepEqual([t1.isError, t1.text], [true, '没有这个工具']);
    const t2 = await callTool(s.access, 'read_panel', 'str');
    assert.equal(t2.isError, true);
    // 不要原型上的名字当工具
    assert.equal((await s.call('constructor', {})).isError, true);
    await s.finish();
  });

  it('只收 POST、只收本机的 Host、浏览器（带 Origin）的一律拒绝', async () => {
    const s = await liveSession(h);
    const url = s.access.url, port = new URL(url).port;
    assert.equal((await rpc(url, '', {}, 'GET')).status, 405);
    assert.equal((await rpc(url, '', {}, 'DELETE')).status, 405);
    const msg = { jsonrpc: '2.0', id: 1, method: 'ping' };
    assert.equal((await rpc(url, msg, { host: `evil.example:${port}` })).status, 403, 'DNS 重绑定：Host 不对');
    assert.equal((await rpc(url, msg, { host: `localhost:${port}` })).status, 200, 'localhost 也认');
    assert.equal((await rpc(url, msg, { origin: 'http://evil.example' })).status, 403);
    await s.finish();
  });

  it('口令：不认识的 404；一轮结束就作废；下一轮是新口令；口令不能当别的路径用', async () => {
    const s = await liveSession(h);
    const url = s.access.url, base = url.slice(0, url.lastIndexOf('/') + 1);
    assert.equal((await rpc(base + 'A'.repeat(32), { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await rpc(base + 'short', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await rpc(new URL(url).origin + '/', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await rpc(url + '/x', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await rpc(url, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200);
    const live = h.app.panels.liveTokens();
    assert.ok(live >= 1);
    await s.finish();
    assert.equal((await rpc(url, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404, '这一轮完了，口令作废');
    assert.equal(h.app.panels.liveTokens(), live - 1);
    // 同一个会话再发一条：新的一轮，新的口令
    const s2 = await liveSession(h, 'slow 第二轮', { id: s.id });
    assert.notEqual(s2.access.url, url);
    assert.equal((await rpc(url, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await rpc(s2.access.url, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200);
    await s2.finish();
  });

  it('口令绑定会话：A 的口令只能动 A 的面板', async () => {
    const a = await liveSession(h, 'slow A'), b = await liveSession(h, 'slow B');
    assert.equal((await a.call('open_panel', openArgs('pa'))).isError, false);
    assert.equal((await b.call('open_panel', openArgs('pb'))).isError, false);
    assert.equal((await a.call('read_panel', { source: 'pb' })).isError, true, 'A 看不到 B 的面板');
    assert.match((await a.call('read_panel', {})).text, /pa/);
    assert.ok(!(await a.call('read_panel', {})).text.includes('pb'));
    await a.finish(); await b.finish();
  });

  it('没有 panels 能力的后端：这一轮不带面板入口，也不起口令', async () => {
    const h2 = await startServer();   // 假后端 caps.panels = false
    try {
      await h2.send({ cwd, text: 'slow 没面板', b: 'fake' });
      assert.equal(h2.fake.calls[0]!.panel, undefined);
      assert.equal(h2.app.panels.liveTokens(), 0);
    } finally { await h2.close(); }
  });

  it('适配器起不来：口令也要收回', async () => {
    const r = await h.send({ cwd, text: 'fail-ready 起不来', b: 'fake' });
    assert.ok(r.error);
    await new Promise((ok) => setTimeout(ok, 300));
    assert.equal(h.app.panels.liveTokens(), 0);
  });
});
