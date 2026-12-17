// 假的 claude：只演测试要用到的那一小部分。输出格式照真实 `claude -p --output-format stream-json` 的样子，
// 会话文件写进 $CLAUDE_CONFIG_DIR/projects/<cwd 编码>/<id>.jsonl。
// 提示词里的关键词决定演什么（多数用例只有默认那一种）：
//   fail      标准错误写一句话，退出码 3，没有 result
//   iserror   result 带 is_error，退出码 1
//   code      什么都不说，退出码 2
//   compact   演一遍压缩（status compacting + compact_boundary）
//   hang      不结束，等着被杀（测停止）
// 环境变量 FAKE_DUMP = 文件路径：把收到的参数、环境、输入的那条消息记进去，测试拿来核对。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
let raw = '';
for await (const c of process.stdin) raw += c;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || '/', '.claude');

if (process.env.FAKE_DUMP) {
  const env = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|AGENT)/.test(k)) env[k] = process.env[k];
  fs.writeFileSync(process.env.FAKE_DUMP, JSON.stringify({ args, env, raw, cwd: process.cwd() }));
}

// 额度探测：--no-session-persistence 的那条
if (args.includes('--no-session-persistence')) {
  if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
  out({ type: 'system', subtype: 'init' });
  if (process.env.FAKE_NO_QUOTA !== '1') {
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
      five_hour: { utilization: 0.31, resetsAt: 1900000000, extra: 'x' }, seven_day: { utilization: 0.07, resetsAt: 1900500000 } } } });
  }
  await wait(60000);   // 拿到数之后应该被杀掉，不会等到这里
  process.exit(0);
}

let msg = {};
try { msg = JSON.parse(raw.split('\n')[0]).message; } catch {}
const blocks = Array.isArray(msg.content) ? msg.content : [];
const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const id = val('--session-id') || val('--resume');
const model = val('--model') || 'claude-opus-5-5';
const cwd = process.cwd();
const file = path.join(home, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl');
fs.mkdirSync(path.dirname(file), { recursive: true });
const rec = (o) => fs.appendFileSync(file, JSON.stringify({ sessionId: id, cwd, entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT,
  uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), ...o }) + '\n');
const asst = (content, extra = {}) => ({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID().slice(0, 8), model, role: 'assistant',
  content, usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 7 }, ...extra } });
const ev = (e) => out({ type: 'stream_event', event: e });

rec({ type: 'user', message: { role: 'user', content: blocks.length ? blocks : text } });
process.on('SIGINT', () => process.exit(130));

if (/\bfail\b/.test(text)) { process.stderr.write('boom: something broke\n'); process.exit(3); }
if (/\bcode\b/.test(text)) process.exit(2);
if (/\bhang\b/.test(text)) { out({ type: 'system', subtype: 'init' }); await wait(60000); process.exit(0); }
if (/\biserror\b/.test(text)) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Prompt is too long' });
  process.exit(1);
}

out({ type: 'system', subtype: 'init', session_id: id });
if (/\bcompact\b/.test(text)) {
  out({ type: 'system', subtype: 'status', status: 'compacting' });
  await wait(30);
  out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 190000, post_tokens: 12345 } });
  rec({ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted',
    compactMetadata: { trigger: 'manual', preTokens: 190000, postTokens: 12345 } });
}
// 思考 → 写字（两段，中间夹一个工具）→ 收尾
ev({ type: 'message_start' });
ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
out({ type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: 40 });
out({ type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: 25 });
ev({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } });
ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world' } });
out(asst([{ type: 'text', text: 'Hello world' }], { stop_reason: null }));
ev({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name: 'Bash', input: {} } });
out(asst([{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls -la', description: 'List files' } }], { stop_reason: 'tool_use' }));
ev({ type: 'content_block_start', index: 3, content_block: { type: 'text', text: '' } });
ev({ type: 'content_block_start', index: 4, content_block: { type: 'text', text: '' } });   // 空块：不该留空行
ev({ type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: 'Second part' } });
// 子任务里的事件要忽略
out({ type: 'stream_event', parent_tool_use_id: 'tu0', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'SUBAGENT' } } });
rec(asst([{ type: 'text', text: 'Hello world' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }], { stop_reason: 'tool_use' }));
rec(asst([{ type: 'text', text: 'Second part' }], { stop_reason: 'end_turn' }));
out(asst([{ type: 'text', text: 'Second part' }], { stop_reason: 'end_turn' }));
out({ type: 'rate_limit_event',
  rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1900000000 }, seven_day: null } } });
out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } });   // 没带窗口：不该把额度清空
out({ type: 'result', subtype: 'success', is_error: false, result: 'Second part', modelUsage: { [model]: { contextWindow: 200000 } } });
process.exit(0);
