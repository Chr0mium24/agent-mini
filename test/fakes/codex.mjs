// 假的 codex：只演 `codex exec [resume] --json … -` 这一种。会话文件按真实格式往 $CODEX_HOME/sessions 里一行行写，
// 标准输出打 thread.started / turn.completed 这几个事件。提示词（从标准输入来）里的关键词决定演什么：
//   fail        标准输出 turn.failed（Not logged in），退出码 1
//   stderr      标准错误写两行，退出码 4
//   code        什么都不做，退出码 5
//   stdoutonly  不写会话文件，只在标准输出里给一条 agent_message
//   noid        不打 thread.started（让适配器自己从会话文件里认新会话）
//   hang        不结束，等着被杀
// FAKE_DUMP = 文件路径：记下参数、环境、提示词。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
let prompt = '';
for await (const c of process.stdin) prompt += c;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const home = process.env.CODEX_HOME;
if (process.env.FAKE_DUMP) fs.writeFileSync(process.env.FAKE_DUMP, JSON.stringify({ args, raw: prompt, env: { CODEX_HOME: home }, cwd: process.cwd() }));

const resume = args[1] === 'resume';
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
const cwd = resume ? process.cwd() : val('-C');
const id = resume ? args[args.length - 2] : (process.env.FAKE_ID || crypto.randomUUID());
const model = val('-m') || 'gpt-6-luna';

process.on('SIGINT', () => { out({ type: 'turn.failed', error: { message: 'interrupted' } }); process.exit(130); });
if (/\bfail\b/.test(prompt)) { out({ type: 'thread.started', thread_id: id }); out({ type: 'turn.failed',
  error: { message: 'Not logged in' } }); process.exit(1); }
if (/\bstderr\b/.test(prompt)) { process.stderr.write('Reading additional input from stdin...\nsomething exploded\n'); process.exit(4); }
if (/\bcode\b/.test(prompt)) process.exit(5);
if (/\bhang\b/.test(prompt)) { out({ type: 'thread.started', thread_id: id }); await wait(60000); process.exit(0); }
if (/\bstdoutonly\b/.test(prompt)) {
  out({ type: 'thread.started', thread_id: id });
  out({ type: 'item.completed', item: { type: 'agent_message', text: 'from stdout' } });
  out({ type: 'turn.completed', usage: {} });
  process.exit(0);
}

const root = path.join(home, 'sessions');
let file;
if (resume) {
  for (const f of fs.readdirSync(root, { recursive: true })) if (String(f).endsWith(`-${id}.jsonl`)) file = path.join(root, String(f));
}
if (!file) {
  const dir = path.join(root, '2026', '12', '15');
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, `rollout-2026-12-15T00-00-00-${id}.jsonl`);
}
let ord = 0;
const put = (type, payload, extra = {}) => fs.appendFileSync(file,
  JSON.stringify({ timestamp: new Date().toISOString(), ordinal: ord++, type, payload, ...extra }) + '\n');
const ev = (payload) => put('event_msg', payload);
const done = (item) => ev({ type: 'item_completed', item });
const usage = (total, reasoning, last) => ({ type: 'token_count', info: {
  last_token_usage: { total_tokens: total, reasoning_output_tokens: last }, total_token_usage: { reasoning_output_tokens: reasoning },
    model_context_window: 200000 },
  rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1900000000 },
    secondary: { used_percent: 3, window_minutes: 10080, resets_at: 1900500000 }, plan_type: 'x' } });

if (!/\bnoid\b/.test(prompt)) out({ type: 'thread.started', thread_id: id });
out({ type: 'turn.started' });
if (!resume) put('session_meta', { id, cwd, originator: 'codex_exec', source: 'exec', timestamp: new Date().toISOString() });
const effort = args.map((a) => /^model_reasoning_effort="(.+)"$/.exec(a)?.[1]).find(Boolean);
put('turn_context', { model, effort, cwd });
await wait(20);
ev({ type: 'task_started' });
done({ type: 'UserMessage', content: [{ type: 'text', text: prompt }] });
put('response_item', { type: 'reasoning' });
put('response_item', { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}' });
await wait(20);
done({ type: 'CommandExecution', command: ['ls', '-la'] });
ev(usage(5000, 1060, 40));
await wait(20);
done({ type: 'AgentMessage', content: [{ type: 'text', text: 'first message' }] });
done({ type: 'AgentMessage', content: [{ type: 'text', text: 'second message' }] });
ev(usage(6000, 1100, 40));
done({ type: 'ContextCompaction' });
ev({ type: 'task_complete' });
await wait(20);
out({ type: 'turn.completed', usage: {} });
process.exit(0);
