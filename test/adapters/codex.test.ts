// Codex 适配器：列表过滤和标题来源、读会话、跑一轮。全部用自己编的会话文件和假 codex，指到临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createCodex } from '../../src/adapters/codex.ts';
import type { Adapter, Item, OwnedSession } from '../../src/adapters/types.ts';
import { PNG, fakeBin, fakeHost, pngB64, rm, runOnce, statuses, tmpDir } from './helpers.ts';
import type { FakeHost } from './helpers.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const id = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
const jl = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

let root: string, home: string, work: string, fake: string, ord = 0;
function session(n: number, body: string, day = '01'): string {
  const dir = path.join(home, 'sessions', '2026', '12', day);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `rollout-2026-12-${day}T10-00-00-${id(n)}.jsonl`);
  fs.writeFileSync(f, body);
  return f;
}
const line = (type: string, payload: unknown, at = 0) => ({ timestamp: iso(at), ordinal: ord++, type, payload });
const meta = (n: number, cwd: string | null, extra: Record<string, unknown> = {}) => line('session_meta',
  { id: id(n), ...(cwd ? { cwd } : {}), originator: 'codex_exec', source: 'exec', ...extra });
const ev = (payload: unknown, at = 0) => line('event_msg', payload, at);
const done = (item: unknown, at = 0) => ev({ type: 'item_completed', item }, at);
const userEv = (text: string, at = 0, extra: unknown[] = []) => done({ type: 'UserMessage', content: [{ type: 'text', text }, ...extra] }, at);
const agentEv = (text: string, at = 0) => done({ type: 'AgentMessage', content: [{ type: 'text', text }] }, at);
const tokens = (total: number, reasoning: number, last: number) => ev({ type: 'token_count', info: {
  last_token_usage: { total_tokens: total, reasoning_output_tokens: last }, total_token_usage: { reasoning_output_tokens: reasoning },
    model_context_window: 200000 },
  rate_limits: { primary: { used_percent: 12.5, window_minutes: 300, resets_at: 1900000000 },
    secondary: { used_percent: 3, window_minutes: 10080, resets_at: 1900500000 } } });

before(() => {
  root = tmpDir('codex');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fake = fakeBin(root, 'codex', 'codex');
});
after(() => rm(root));

const make = (options: Record<string, unknown> = {}): { a: Adapter; host: FakeHost } => {
  const host = fakeHost({ home, bin: fake, ...options });
  return { a: createCodex(host), host };
};
const noOwn = () => undefined;
const PANEL = { name: 'minipanel', url: 'http://127.0.0.1:41234/mcp/TOKENTOKENTOKENTOKENTOKENTOKEN12', tools: ['open_panel', 'read_panel'], instructions: '你手里有「面板」。\n第二行 "引号" 和 \\ 反斜杠' };


describe('codex 列表', () => {
  it('过滤规则、标题来源', async () => {
    const cwd = '/home/me/proj';
    session(1, jl(meta(1, cwd), userEv('  first   prompt  ')));                                           // 首条提示词
    session(2, jl(meta(2, cwd), userEv('indexed prompt')));                                               // 标题在 session_index 里
    session(3, jl(meta(3, cwd, { source: { subagent: 'review' } }), userEv('by subagent')));              // 子代理的：不列
    session(4, jl(meta(4, cwd, { source: 'exec', thread_source: 'guardian_review' }), userEv('by guardian')));
    session(5, jl(meta(5, cwd), ev({ type: 'task_started' })));                                           // 一句话都没有：不列
    session(6, jl(meta(6, null), userEv('no cwd at all')));                                               // 没有 cwd：落在 home
    session(7, jl(meta(7, cwd), line('response_item', { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }, { type: 'input_text', text: 'old style prompt' }] })));   // 老格式
    session(8, jl(meta(8, cwd)));                                                                         // 从网页新建但还没内容：靠自己记的标题
    session(9, jl(meta(9, cwd), userEv('x'.repeat(100))));                                                 // 标题最多 60 个字
    fs.writeFileSync(path.join(home, 'session_index.jsonl'), jl(
      { id: id(2), thread_name: 'Old name' }, { id: id(2), thread_name: 'Renamed  later' }, { id: id(1), thread_name: '' }) + 'not json\n');
    fs.mkdirSync(path.join(home, 'sessions', '2026', '12', 'bad'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', '2026', '12', 'bad', 'notes.txt'), 'x');
    const mine: Record<string, OwnedSession> = { [id(8)]: { b: 'codex', cwd: '/home/me/new', title: 'Brand new', at: 1 } };
    const { a } = make();
    const got = new Map((await a.list((x) => mine[x])).map((x) => [x.id, x]));
    assert.deepEqual([...got.keys()].sort(), [1, 2, 6, 7, 8, 9].map(id));
    assert.equal(got.get(id(1))!.title, 'first prompt');
    assert.equal(got.get(id(1))!.cwd, cwd);
    assert.equal(got.get(id(2))!.title, 'Renamed later');
    assert.equal(got.get(id(6))!.cwd, os.homedir());
    assert.equal(got.get(id(7))!.title, 'old style prompt');
    assert.equal(got.get(id(8))!.title, 'Brand new');
    assert.equal(got.get(id(9))!.title.length, 60);
    assert.ok(!(await a.list(noOwn)).some((x) => x.id === id(8)));
    assert.equal(got.get(id(1))!.group, undefined);
  });

  it('图片开头的会话：<image> 包裹标签不是文字，标题取真正的文字 / 「图片」', async () => {
    const cwd = '/home/me/proj';
    const picWrap = (text?: string) => line('response_item', { type: 'message', role: 'user', content: [
      { type: 'input_text', text: '<image name=[Image #1] path="/tmp/a.png">' }, { type: 'input_image' }, { type: 'input_text', text: '</image>' },
      ...(text ? [{ type: 'input_text', text }] : [])] });
    const { a } = make();
    session(10, jl(meta(10, cwd), picWrap('看看这张图')));
    session(11, jl(meta(11, cwd), picWrap()));
    const got = new Map((await a.list(noOwn)).map((x) => [x.id, x.title]));
    assert.equal(got.get(id(10)), '看看这张图');
    assert.equal(got.get(id(11)), '图片');
  });

  it('find / available / caps', async () => {
    const { a } = make();
    assert.ok((await a.find(id(1)))!.endsWith(`-${id(1)}.jsonl`));
    assert.equal(await a.find(id(999)), null);
    assert.equal(a.available(), true);
    assert.equal(make({ bin: path.join(root, 'nope') }).a.available(), false);
    assert.equal(make({ home: path.join(root, 'no-home') }).a.available(), false);
    assert.deepEqual(a.caps, { quota: true, compact: false, ultra: false, panels: true });
  });

  it('models：没有表时兜底；有表时每个系列取最新的、按固定顺序；默认值来自 config.toml', async () => {
    const empty = tmpDir('codex-empty');
    try {
      const m0 = await make({ home: empty }).a.models();
      assert.equal(m0.models.length, 4);
      assert.deepEqual(m0.def, { model: null, effort: null });
      fs.writeFileSync(path.join(empty, 'models_cache.json'), JSON.stringify({ models: [
        { slug: 'gpt-6-luna', priority: 4, visibility: 'list' }, { slug: 'gpt-6.2-sol', priority: 2, visibility: 'list' },
        { slug: 'gpt-6.1-sol', priority: 7, visibility: 'list' }, { slug: 'gpt-6.3-astra', priority: 1, visibility: 'list' },
        { slug: 'gpt-6.9-hidden', priority: 0, visibility: 'hide' }, { slug: 'other', priority: 3, visibility: 'list' },
      ] }));
      fs.writeFileSync(path.join(empty, 'config.toml'), 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "xhigh"\n[projects]\nmodel = "ignored"\n');
      const mm1 = await make({ home: empty }).a.models();
      assert.deepEqual(mm1.models,
        [{ id: 'gpt-6.3-astra', label: 'Astra 6.3' }, { id: 'gpt-6.2-sol', label: 'Sol 6.2' }, { id: 'gpt-6-luna', label: 'Luna 6' }]);
      assert.deepEqual(mm1.def, { model: 'gpt-6.2-sol', effort: 'xhigh' });
    } finally { rm(empty); }
  });
});

describe('codex 读会话', () => {
  const cwd = '/home/me/reader';
  it('用户 / 回复 / 压缩 / 报错 / 图片 / 用时 / 额度', async () => {
    const { a, host } = make();
    const pic = path.join(root, 'local.png');
    fs.writeFileSync(pic, PNG);
    session(20, jl(
      meta(20, cwd),
      line('turn_context', { model: 'gpt-6.1-terra', effort: 'medium' }),
      ev({ type: 'task_started' }),
      line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] }),
      userEv('hello codex', 0),
      done({ type: 'Reasoning' }, 500),
      agentEv('working on it', 1500),
      line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'working on it' }] }, 1500),   // 同一句话再出现一次：不算
      tokens(5000, 300, 100),
      agentEv('all done', 4000),
      userEv('look', 10000, [{ type: 'input_image', image_url: `data:image/png;base64,${pngB64}` }, { type: 'input_image', path: pic },
        { type: 'input_image', image_url: 'data:image/heic;base64,AAAA' }]),
      agentEv('nice', 12000),
      line('compacted', { message: 'x' }),
      ev({ type: 'stream_error', message: 'stream disconnected\nsecond line' }),
      userEv('after', 20000),
      agentEv('bye', 20500),
    ));
    const r = await a.read(id(20));
    assert.deepEqual(r.items.map((x) => `${x.r}:${x.r === 'x' ? '' : x.t}`),
      ['u:hello codex', 'a:working on it\n\nall done', 'u:look', 'a:nice', 'x:', 'e:stream disconnected', 'u:after', 'a:bye']);
    assert.deepEqual(r.items[4], { r: 'x' });
    assert.equal((r.items[1] as { ms: number }).ms, 4000);   // 从用户那条到最后一条回复
    assert.equal((r.items[3] as { ms: number }).ms, 2000);
    assert.equal((r.items[7] as { ms: number }).ms, 500);
    assert.equal((r.items[0] as { ts: number }).ts, T0);
    const im = (r.items[2] as { im: { s: string }[] }).im;
    assert.equal(im.length, 2);   // data URL 和本地路径各一张，heic 入不了库
    assert.deepEqual(host.images.get(im[0].s), PNG);
    assert.equal(r.model, 'gpt-6.1-terra');
    assert.equal(r.effort, 'medium');
    assert.deepEqual(r.ctx, { used: 5000, win: 200000 });
    assert.deepEqual(r.quota?.fh, { utilization: 0.125, resetsAt: 1900000000 });
    assert.deepEqual(r.quota?.sd, { utilization: 0.03, resetsAt: 1900500000 });
    assert.equal(r.cwd, cwd);
    assert.equal(r.title, 'hello codex');
    assert.equal(r.start, 0);
    assert.ok(r.mtimeMs && r.mtimeMs > 0);
  });

  it('老格式（只有 response_item）也能读；ContextCompaction 算压缩；报错只在没被 cut 的部分显示', async () => {
    const { a } = make();
    const user = (t: string) => line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: t }] });
    const bot = (t: string) => line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t }] });
    session(21, jl(meta(21, cwd), user('# AGENTS.md instructions for /x'), user('old q'), bot('old a'), done({ type: 'ContextCompaction' }),
      ev({ type: 'error', message: 'late failure' })));
    const r = await a.read(id(21));
    assert.deepEqual(r.items.map((x) => x.r), ['u', 'a', 'x', 'e']);
    assert.equal((r.items[0] as { t: string }).t, 'old q');
    assert.equal((r.items[3] as { t: string }).t, 'late failure');
    const f = (await a.find(id(21)))!;
    const text = fs.readFileSync(f, 'utf8');
    const cut = Buffer.byteLength(text.slice(0, text.lastIndexOf('\n', text.indexOf('old a')) + 1));   // 从「old a」那一行开头起算
    const r2 = await a.read(id(21), { cut });
    assert.deepEqual(r2.items.map((x) => x.r), ['u', 'x']);   // cut 之后的回复不要；报错也是 cut 之后的，但压缩分界留着（它不是回复文字）
  });

  it('不存在的会话：空结果', async () => {
    const r = await make().a.read(id(998));
    assert.deepEqual([r.items, r.start, r.title, r.mtimeMs], [[], 0, '', null]);
  });

  it('最多 600 条', async () => {
    const { a } = make();
    let body = jl(meta(22, cwd));
    for (let i = 0; i < 400; i++) body += jl(userEv('q' + i, i * 10), agentEv('a' + i, i * 10 + 5));
    session(22, body);
    const r = await a.read(id(22));
    assert.equal(r.items.length, 600);
    assert.equal((r.items[599] as { t: string }).t, 'a399');
  });

  it('翻页：end + start 往前翻拼起来不丢不重；cut 之后的回复文字不要', async () => {
    const { a } = make();
    const pad = (n: number) => `a${n} ` + 'z'.repeat(100 * 1024);
    const f = session(23, '');
    const fd = fs.openSync(f, 'w');
    fs.writeSync(fd, jl(meta(23, cwd)));
    for (let i = 0; i < 160; i++) fs.writeSync(fd, jl(userEv('q' + i, i * 10), agentEv(pad(i), i * 10 + 5)));
    fs.closeSync(fd);
    const pages: Item[][] = [];
    let end: number | undefined, start = -1, guard = 0;
    while (start !== 0 && guard++ < 10) {
      const r = await a.read(id(23), { end });
      assert.ok(r.items.length > 0 && r.items.length < 600);
      if (end !== undefined) assert.ok(r.start < end);
      pages.unshift(r.items);
      start = r.start; end = r.start;
    }
    assert.equal(start, 0);
    assert.ok(pages.length >= 3);
    const all = pages.flat();
    assert.equal(all.length, 320);
    all.forEach((x, i) => {
      const n = Math.floor(i / 2);
      if (x.r === 'u') assert.equal(x.t, 'q' + n); else if (x.r === 'a') assert.ok(x.t.startsWith(`a${n} `));
      else assert.fail('不该有别的');
    });
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    const off = Buffer.byteLength(lines.slice(0, 1 + 2 * 100 + 1).join('\n') + '\n');   // 第 100 轮的用户那行之后
    const cutRes = await a.read(id(23), { cut: off });
    assert.equal(cutRes.items[cutRes.items.length - 1].r, 'u');
    assert.ok(cutRes.items.filter((x) => x.r === 'a').every((x) => Number(/^a(\d+) /.exec((x as { t: string }).t)![1]) < 100));
  });
});

describe('codex 跑一轮', () => {
  const run = (a: Adapter, text: string, extra: Record<string, unknown> = {}) =>
    runOnce(a, { id: null, cwd: work, text, images: [], startOff: 0, ...extra });

  it('新会话：id 从 thread.started 来；事件顺序；每条消息都是新的一段', async () => {
    const dump = path.join(root, 'dump-new.json');
    process.env.FAKE_DUMP = dump;
    const pic = path.join(root, 'in.png');
    fs.writeFileSync(pic, PNG);
    const { a } = make();
    const r = await run(a, 'say hi', { model: 'gpt-6-luna', effort: 'low', images: [{ path: pic, mime: 'image/png' }] });
    delete process.env.FAKE_DUMP;
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
    assert.equal(r.closes, 1);
    assert.deepEqual(r.close, { e: 'close', code: 0, sig: null, err: '' });
    assert.deepEqual(r.ev.filter((x) => x.e === 'text'), [{ e: 'text', t: 'first message', nb: true }, { e: 'text', t: 'second message', nb: true }]);
    assert.deepEqual(statuses(r.ev), ['think', 'shell', 'shell:ls -la', 'write']);
    assert.deepEqual(r.ev.filter((x) => x.e === 'thinking').map((x) => (x as { n: number }).n), [40, 80]);
    assert.deepEqual(r.ev.filter((x) => x.e === 'ctx'), [
      { e: 'ctx', used: 5000, win: 200000, model: 'gpt-6-luna' }, { e: 'ctx', used: 6000, win: 200000, model: 'gpt-6-luna' }]);
    const qs = r.ev.filter((x) => x.e === 'quota') as { fh: unknown }[];
    assert.equal(qs.length, 2);
    assert.deepEqual(qs[0].fh, { utilization: 0.125, resetsAt: 1900000000 });
    assert.equal(r.ev.filter((x) => x.e === 'compacted').length, 1);
    const order = r.ev.map((x) => x.e);
    assert.ok(order.indexOf('status') < order.indexOf('text') && order.lastIndexOf('compacted') < order.indexOf('close'));
    assert.equal(order[order.length - 1], 'close');
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.deepEqual(d.args.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
    assert.ok(d.args.includes('-m') && d.args[d.args.indexOf('-m') + 1] === 'gpt-6-luna');
    assert.ok(d.args.includes('model_reasoning_effort="low"'));
    assert.ok(d.args.includes('sandbox_mode="workspace-write"') && d.args.includes('approval_policy="never"'));
    assert.ok(d.args.includes(`--image=${pic}`));
    assert.equal(d.args[d.args.indexOf('-C') + 1], work);
    assert.equal(d.args[d.args.length - 1], '-');
    assert.equal(d.raw, 'say hi');
    assert.equal(d.env.CODEX_HOME, home);
    const t = await a.read(r.id!);
    assert.deepEqual(t.items.map((x) => x.r), ['u', 'a', 'x']);
    assert.equal((t.items[1] as { t: string }).t, 'first message\n\nsecond message');
    assert.equal(t.model, 'gpt-6-luna');
    assert.equal(t.effort, 'low');
    assert.ok((await a.list(noOwn)).some((x) => x.id === r.id && x.cwd === work));
  });

  it('developer_instructions 一直带客户端说明（含「预览」语法），有面板时追加面板说明；面板的 -c MCP 配置只在有面板时给', async () => {
    const dump = path.join(root, 'dump-panel.json');
    process.env.FAKE_DUMP = dump;
    const { a } = make();
    await run(a, 'no panel');
    const plain = JSON.parse(fs.readFileSync(dump, 'utf8'));
    const plainCs = plain.args.flatMap((x: string, i: number) => (plain.args[i - 1] === '-c' ? [x] : []));
    assert.ok(!plainCs.some((x: string) => x.startsWith('mcp_servers.')));
    const plainDi = plainCs.find((x: string) => x.startsWith('developer_instructions='))!;
    const plainSys = JSON.parse(plainDi.slice('developer_instructions='.length));
    assert.ok(plainSys.includes('预览'), '客户端说明一直在');
    assert.ok(!plainSys.includes(PANEL.instructions));
    await run(a, 'with panel', { panel: PANEL });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8')) as { args: string[] };
    const cs = d.args.flatMap((x, i) => (d.args[i - 1] === '-c' ? [x] : []));
    assert.ok(cs.includes(`mcp_servers.minipanel.url=${JSON.stringify(PANEL.url)}`));
    assert.ok(cs.includes('mcp_servers.minipanel.default_tools_approval_mode="approve"'));
    assert.ok(cs.includes('mcp_servers.minipanel.tool_timeout_sec=120'));
    const di = cs.find((x) => x.startsWith('developer_instructions='))!;
    const sys = JSON.parse(di.slice('developer_instructions='.length));
    assert.ok(sys.includes('预览') && sys.endsWith(`\n\n${PANEL.instructions}`), '值是 TOML 能读的字符串：引号、反斜杠、换行都转义了');
    assert.ok(cs.includes('sandbox_mode="workspace-write"'), '沙箱设置不被面板改动');
    assert.equal(d.args[d.args.length - 1], '-');
    assert.equal(d.args.indexOf('-C') > d.args.indexOf('exec'), true);
  });

  it('续聊：exec resume <id>；从 startOff 往后读，只报这一轮的事件', async () => {
    const dump = path.join(root, 'dump-resume.json');
    const { a } = make({ sandbox: 'read-only' });
    const first = await run(a, 'one');
    const file = (await a.find(first.id!))!;
    process.env.FAKE_DUMP = dump;
    const r = await runOnce(a, { id: first.id, cwd: work, text: 'two', images: [], startOff: fs.statSync(file).size });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.deepEqual(d.args.slice(0, 4), ['exec', 'resume', '--json', '--skip-git-repo-check']);
    assert.equal(d.args[d.args.length - 2], first.id);
    assert.ok(d.args.includes('sandbox_mode="read-only"'));
    assert.ok(!d.args.includes('-C'));
    assert.equal(r.id, first.id);
    assert.equal(r.close.code, 0);
    assert.equal(r.ev.filter((x) => x.e === 'text').length, 2);   // 不会把上一轮的再报一遍
    assert.deepEqual(r.ev.filter((x) => x.e === 'thinking').map((x) => (x as { n: number }).n), [40, 80]);
    assert.deepEqual((await a.read(first.id!)).items.map((x) => x.r), ['u', 'a', 'x', 'u', 'a', 'x']);
  });

  it('标准输出没给 id：从「开跑后新出现、cwd 对得上」的会话文件认出来', async () => {
    const { a } = make();
    const cwd = path.join(root, 'w-noid');
    fs.mkdirSync(cwd);
    const r = await run(a, 'noid please', { cwd });
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
    assert.equal(r.close.code, 0);
    assert.equal((await a.read(r.id!)).items.length, 3);
  });

  it('会话文件没出字时，用标准输出里的 agent_message 兜底', async () => {
    const { a } = make();
    const r = await run(a, 'stdoutonly');
    assert.deepEqual(r.ev.filter((x) => x.e === 'text'), [{ e: 'text', t: 'from stdout', nb: true }]);
    assert.equal(r.close.code, 0);
  });

  it('出错：没登录给提示；标准错误里取有用的；否则「退出码 N」', async () => {
    const { a } = make();
    const f = await run(a, 'please fail');
    assert.deepEqual([f.close.code, f.close.err], [1, 'Codex CLI 还没登录：在这台电脑的终端里跑一次 codex login']);
    // 没起来的两轮用各自的空文件夹：认新会话是按「cwd 对得上」找的，别让上一个用例的会话文件被认成它
    const fresh = (n: string) => { const d = path.join(root, n); fs.mkdirSync(d); return d; };
    const s = await run(a, 'stderr', { cwd: fresh('w-stderr') });
    assert.deepEqual([s.close.code, s.close.err], [4, 'something exploded']);
    assert.ok(s.idError);   // 新会话没起来：ready 拒绝，不会一直悬着
    const c = await run(a, 'code', { cwd: fresh('w-code') });
    assert.deepEqual([c.close.code, c.close.err], [5, '退出码 5']);
    assert.equal(f.closes + s.closes + c.closes, 3);
  });

  it('被停掉：带信号、close 一次', async () => {
    const { a } = make();
    const r = await runOnce(a, { id: null, cwd: work, text: 'hang', images: [], startOff: 0 },
      { onStart: (h) => { setTimeout(() => h.proc.kill('SIGTERM'), 500); } });
    assert.deepEqual([r.close.code, r.close.sig, r.closes], [null, 'SIGTERM', 1]);
  });

  it('bin 不存在：不崩，close 一次带人话报错；新会话 ready 拒绝，续聊 ready 已给出', async () => {
    const { a } = make({ bin: path.join(root, 'no-such-codex') });
    const n = await run(a, 'hi');
    assert.equal(n.closes, 1);
    assert.equal(n.close.code, null);
    assert.match(n.close.err, /没找到 codex/);
    assert.match(n.idError!.message, /没找到 codex/);
    const r = await runOnce(a, { id: id(20), cwd: work, text: 'hi', images: [], startOff: 0 });
    assert.equal(r.closes, 1);
    assert.equal(r.id, id(20));
    assert.match(r.close.err, /没找到 codex/);
  });
});
