// 假的 pi：`--offline --list-models` 打一张表；`--mode json -p …` 演一轮并往会话文件里写树状的行。提示词里的关键词：
//   fail    最后一条助手消息 stopReason=error，退出码 1
//   stderr  标准错误写两行（第一行是 Warning:），退出码 2
//   code    什么都不做，退出码 7
//   hang    不结束，等着被杀
// FAKE_DUMP = 文件路径：记下参数、环境、提示词。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
if (args.includes('--list-models')) {
  console.log('provider  model  context  max-out  thinking  images');
  console.log('demo      alpha  128K     16K      yes       no');
  console.log('demo      beta   1M       64K      yes       yes');
  process.exit(0);
}
let prompt = '';
for await (const c of process.stdin) prompt += c;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const home = process.env.FAKE_PI_HOME;
const exts = args.flatMap((a, i) => (a === '--extension' && args[i + 1] ? [fs.readFileSync(args[i + 1], 'utf8')] : []));
if (process.env.FAKE_DUMP) fs.writeFileSync(process.env.FAKE_DUMP, JSON.stringify({ args, raw: prompt, path: process.env.PATH, cwd: process.cwd(), exts }));
const val = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
process.on('SIGINT', () => process.exit(130));
if (/\bstderr\b/.test(prompt)) { process.stderr.write('Warning: something minor\nreal problem\n'); process.exit(2); }
if (/\bcode\b/.test(prompt)) process.exit(7);
if (/\bhang\b/.test(prompt)) { out({ type: 'agent_start' }); await wait(60000); process.exit(0); }

let file = val('--session'), id = val('--session-id');
const cwd = process.cwd();
if (!file) {
  const dir = path.join(home, 'sessions', '--work--');
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, `2026-12-15T00-00-00-000Z_${id}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd }) + '\n');
}
// 接在文件里最后一行后面
let parent = null;
for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l) continue; const o = JSON.parse(l); if (o.type !== 'session') parent = o.id; }
const put = (o) => { const e = { id: crypto.randomUUID().slice(0, 8), parentId: parent, timestamp: new Date().toISOString(),
  ...o }; parent = e.id; fs.appendFileSync(file, JSON.stringify(e) + '\n'); };
const model = (val('--model') || 'demo/alpha').split('/');
const asst = (text, extra = {}) => ({ type: 'message', message: { role: 'assistant', provider: model[0], model: model[1],
  content: [{ type: 'text', text }], usage: { totalTokens: 4000 }, stopReason: 'stop', ...extra } });

put({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: prompt }] } });
out({ type: 'agent_start' });
out({ type: 'message_start', message: { role: 'assistant' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'text_start' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '\n\n  Hello' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: ' there' } });
out({ type: 'tool_execution_start', toolName: 'bash', args: { command: 'echo hi' } });
await wait(20);
out({ type: 'message_end', message: { role: 'assistant', provider: model[0], model: model[1], usage: { totalTokens: 4000, reasoning: 50 } } });
put(asst('Hello there', { stopReason: 'toolUse' }));
if (/\bfail\b/.test(prompt)) {
  out({ type: 'message_start', message: { role: 'assistant' } });
  out({ type: 'message_end',
    message: { role: 'assistant', provider: model[0], model: model[1], stopReason: 'error', errorMessage: 'quota exceeded\nsecond line' } });
  put(asst('', { stopReason: 'error', errorMessage: 'quota exceeded\nsecond line' }));
  process.exit(1);
}
out({ type: 'message_start', message: { role: 'assistant' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'text_start' } });
out({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Second block' } });
out({ type: 'compaction_start' });
out({ type: 'compaction_end', result: { ok: true } });
out({ type: 'message_end', message: { role: 'assistant', provider: model[0], model: model[1], usage: { totalTokens: 5000, reasoning: 30 } } });
put(asst('Second block', { usage: { totalTokens: 5000 } }));
process.exit(0);
