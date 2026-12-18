// Claude 适配器：列表过滤和标题来源、读会话、跑一轮。全部用自己编的会话文件和假 claude，指到临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClaude } from '../../src/adapters/claude.ts';
import type { Adapter, Item, OwnedSession } from '../../src/adapters/types.ts';
import { PNG, fakeBin, fakeHost, pngB64, rm, runOnce, sleep, tmpDir } from './helpers.ts';
import type { FakeHost } from './helpers.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const jl = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

let root: string, home: string, appMeta: string, work: string, fake: string;
const projDir = (cwd: string) => path.join(home, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
function session(n: number, cwd: string, body: string): string {
  const f = path.join(projDir(cwd), id(n) + '.jsonl');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
  return f;
}
const user = (text: unknown, cwd: string, extra: Record<string, unknown> = {}, at = 0) =>
  ({ type: 'user', uuid: 'u' + Math.random(), timestamp: iso(at), cwd, entrypoint: 'cli', message: { role: 'user', content: text }, ...extra });
const asst = (content: unknown[], at: number, extra: Record<string, unknown> = {}, mid = 'm' + Math.random()) =>
  ({ type: 'assistant', uuid: 'a' + Math.random(), timestamp: iso(at), message: { id: mid, role: 'assistant', model: 'claude-sonnet-5-5', content,
    usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 25 }, ...extra } });

before(() => {
  root = tmpDir('claude');
  home = path.join(root, 'home');
  appMeta = path.join(root, 'app');
  work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  fake = fakeBin(root, 'claude', 'claude');
});
after(() => rm(root));

const make = (options: Record<string, unknown> = {}): { a: Adapter; host: FakeHost } => {
  const host = fakeHost({ home, appMeta, bin: fake, ...options });
  return { a: createClaude(host), host };
};
const noOwn = () => undefined;
const PANEL = { name: 'minipanel', url: 'http://127.0.0.1:41234/mcp/TOKENTOKENTOKENTOKENTOKENTOKEN12', tools: ['open_panel', 'read_panel'], instructions: '你手里有「面板」。\n第二行 "引号" 和 \\ 反斜杠' };


describe('claude 列表', () => {
  it('第一句就带大图的会话也要列出来', async () => {
    const cwd = '/home/me/pics';
    const img = (kb: number) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(kb * 1024) } });
    session(40, cwd, jl(user([img(100), { type: 'text', text: 'small pic' }], cwd), asst([{ type: 'text', text: 'ok' }], 1)));   // 行长过了短行上限，但还在文件头里
    session(41, cwd, jl(user([img(600), { type: 'text', text: 'big pic' }], cwd), asst([{ type: 'text', text: 'ok' }], 1)));     // 一行就超过文件头
    session(42, cwd, jl(user([img(600)], cwd)));                                                                                  // 只有图没有字
    session(43, cwd, jl(user([img(600), { type: 'text', text: 'sdk pic' }], cwd, { entrypoint: 'sdk-cli' })));                    // 程序起的照样不列
    session(44, cwd, jl(user([img(600), { type: 'text', text: 'titled pic' }], cwd), { type: 'ai-title', aiTitle: 'AI pic title' }));   // 有标题，cwd 只在那行长的里
    const got = new Map((await make().a.list(noOwn)).map((x) => [x.id, x]));
    assert.equal(got.get(id(44))?.title, 'AI pic title');
    assert.equal(got.get(id(40))?.title, 'small pic');
    assert.equal(got.get(id(41))?.title, 'big pic');
    assert.equal(got.get(id(41))?.cwd, cwd);
    assert.equal(got.get(id(42))?.title, '图片');
    assert.equal(got.has(id(43)), false);
    for (const n of [40, 41, 42, 43, 44]) fs.rmSync(path.join(projDir(cwd), id(n) + '.jsonl'));
  });
  it('过滤规则、标题来源、桌面 App 归组', async () => {
    const cwd = '/home/me/proj';
    const long = 'x'.repeat(300 * 1024);
    session(1, cwd, jl(user('  first   prompt\nwith\tspaces  ', cwd)));                                   // 首条提示词，空白折叠
    session(2, cwd, jl(user('prompt two', cwd), { type: 'ai-title', aiTitle: 'AI picked' }));              // ai-title
    // 改名追加在文件尾：超过头部 256KB 之后只有尾部扫描能看到
    session(3, cwd, jl(user('prompt three', cwd), { type: 'ai-title', aiTitle: 'old ai' },
      asst([{ type: 'text', text: long }], 1)) + jl({ type: 'custom-title', customTitle: 'Renamed late' }));
    session(4, cwd, jl(user('by sdk', cwd, { entrypoint: 'sdk-cli' })));                                   // 程序起的：不列
    session(5, cwd, jl(user('by ui', cwd, { entrypoint: 'claudecodeui' })));                                // 第三方界面起的：不列
    session(6, cwd, jl({ type: 'mode', mode: 'x' }));                                                      // 空会话
    session(7, '/home/me/.config/Claude/x', jl(user('in claude config', '/home/me/.config/Claude/x')));    // 桌面 App 自己的目录：不列
    session(8, '/home/me/Library/Application Support/Claude/w', jl(user('in app support', '/home/me/Library/Application Support/Claude/w')));
    session(9, cwd, jl({ type: 'user', uuid: 'x', timestamp: iso(0), entrypoint: 'cli', message: { role: 'user', content: 'no cwd line' } }));   // 没有 cwd
    session(10, cwd, jl(user('app one', cwd)));                                                             // 桌面 App 的，标题听 App 的
    session(11, cwd, jl(user('archived', cwd)));                                                            // App 里归档了：不列
    session(12, cwd, jl(user('old id', cwd)));                                                              // App 里「接着聊」前的旧 id：不列
    session(13, cwd, jl(user('<system-reminder>only injected</system-reminder>', cwd)));                   // 只有注入的提示：空
    session(14, cwd, jl(user('<command-name>/review</command-name><command-args>this PR</command-args>', cwd)));   // 斜杠命令当标题
    session(15, cwd, jl(user('own sdk', cwd, { entrypoint: 'sdk-cli' })));                                  // 从网页新建的，不受过滤管
    session(16, cwd, jl({ type: 'mode', mode: 'x' }));                                                      // 从网页新建但还没写内容
    session(17, '/home/me/.config/Claude/y', jl(user('app in config dir', '/home/me/.config/Claude/y')));  // App 的会话 cwd 在 App 目录里也列
    fs.mkdirSync(path.join(appMeta, 'acct', 'org'), { recursive: true });
    const meta = (n: number, o: Record<string, unknown>) => fs.writeFileSync(path.join(appMeta, 'acct', 'org', `local_${n}.json`),
      JSON.stringify({ cliSessionId: id(n), ...o }));
    meta(10, { title: 'Desktop title', isArchived: false, cwd, model: 'claude-opus-5-5', effort: 'high' });
    meta(11, { title: 'Archived', isArchived: true });
    meta(17, { title: 'Config dir app', isArchived: false });
    meta(99, { cliSessionId: id(99), title: 'Newer', priorCliSessionIds: [id(12)] });
    fs.writeFileSync(path.join(appMeta, 'acct', 'org', 'notes.txt'), 'ignore');
    fs.writeFileSync(path.join(appMeta, 'acct', 'org', 'bad.json'), '{not json');
    fs.writeFileSync(path.join(projDir(cwd), 'readme.md'), 'ignore');

    const mine: Record<string, OwnedSession> = {
      [id(15)]: { b: 'claude', cwd, title: 'own title', at: 1 },
      [id(16)]: { b: 'claude', cwd: '/home/me/new', title: 'Brand new chat', at: 2 },
    };
    const { a } = make();
    const got = new Map((await a.list((x) => mine[x])).map((x) => [x.id, x]));
    const shown = [...got.keys()].sort();
    assert.deepEqual(shown, [1, 2, 3, 10, 14, 15, 16, 17].map(id));
    assert.equal(got.get(id(1))!.title, 'first prompt with spaces');
    assert.equal(got.get(id(1))!.cwd, cwd);
    assert.equal(got.get(id(1))!.group, undefined);
    assert.equal(got.get(id(2))!.title, 'AI picked');
    assert.equal(got.get(id(3))!.title, 'Renamed late');
    assert.equal(got.get(id(10))!.title, 'Desktop title');
    assert.equal(got.get(id(10))!.group, 'Claude App');
    assert.equal(got.get(id(14))!.title, '/review this PR');
    assert.equal(got.get(id(15))!.title, 'own title');   // 自己记的标题排在首条提示词前面（桌面标题、改名更靠前）
    assert.equal(got.get(id(16))!.title, 'Brand new chat');
    assert.equal(got.get(id(16))!.cwd, '/home/me/new');
    assert.equal(got.get(id(17))!.group, 'Claude App');
    assert.ok(got.get(id(1))!.mtimeMs > 0);
    // 不带 own 时：自己新建的那两个按规则被过滤
    const plain = (await a.list(noOwn)).map((x) => x.id);
    assert.ok(!plain.includes(id(15)) && !plain.includes(id(16)));
  });

  it('排序时间用最后一条消息的时间，不被桌面 App 追加的记账记录刷新', async () => {
    const cwd = '/home/me/clock';
    const f = session(50, cwd, jl(user('hi', cwd, {}, 5000), asst([{ type: 'text', text: 'ok' }], 6000),
      { type: 'cost-state', sessionId: id(50), totalCostUSD: 1 },
      { type: 'api-request-route', provider: 'anthropic', sessionId: id(50) },
      { type: 'last-prompt', sessionId: id(50), lastPrompt: 'hi' }));
    const now = Date.now() / 1000;
    fs.utimesSync(f, now, now);   // 文件刚被 App 写过
    const { a } = make();
    const got = (await a.list(noOwn)).find((x) => x.id === id(50));
    assert.equal(got!.mtimeMs, T0 + 6000);
    assert.equal((await a.read(id(50))).mtimeMs, T0 + 6000);
    fs.rmSync(f);
  });

  it('find：按 id 找文件；不是 UUID 或不存在返回 null', async () => {
    const { a } = make();
    assert.equal(await a.find(id(1)), path.join(projDir('/home/me/proj'), id(1) + '.jsonl'));
    assert.equal(await a.find(id(777)), null);
    assert.equal(await a.find('../../etc/passwd'), null);
  });

  it('available / models / caps', async () => {
    assert.equal(make().a.available(), true);
    assert.equal(make({ bin: path.join(root, 'nope') }).a.available(), false);
    const m = await make().a.models();
    assert.equal(m.models.length, 4);
    assert.deepEqual(m.def, { model: 'claude-opus-5-5', effort: 'high' });
    assert.deepEqual((await make({ model: 'claude-haiku-5-5', effort: 'low' }).a.models()).def, { model: 'claude-haiku-5-5', effort: 'low' });
    assert.deepEqual(make().a.caps, { quota: true, compact: true, ultra: true, panels: true });
  });
});

describe('claude 读会话', () => {
  const cwd = '/home/me/reader';
  it('用户 / 回复 / 压缩 / 报错 / 图片 / 用时 / 选项', async () => {
    const { a, host } = make();
    host.memoData.set('ctxWin', { 'claude-sonnet-5-5': 200000 });
    const img = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngB64 } };
    const heic = { type: 'image', source: { type: 'base64', media_type: 'image/heic', data: pngB64 } };
    session(50, cwd, jl(
      user('first question', cwd, {}, 0),
      asst([{ type: 'text', text: 'part A' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }], 1000, { stop_reason: 'tool_use' }, 'msg1'),
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }], cwd, {}, 3000),
      asst([{ type: 'text', text: 'part B' }], 5000, { stop_reason: 'end_turn' }, 'msg2'),
      user([{ type: 'text', text: '<system-reminder>injected</system-reminder>' }, img, { type: 'text', text: 'look at this' }], cwd, { uuid: 'img1' }, 60000),
      asst([{ type: 'text', text: '(no content)' }], 61000, { stop_reason: 'end_turn' }, 'msg3'),
      user([heic, { type: 'text', text: 'heic one' }], cwd, {}, 70000),
      asst([{ type: 'text', text: 'ok' }], 72000, { stop_reason: 'end_turn' }, 'msg4'),
      user('side', cwd, { isSidechain: true }, 73000),
      user('meta', cwd, { isMeta: true }, 73100),
      user('notice', cwd, { origin: { kind: 'task-notification' } }, 73200),
      { type: 'attachment', timestamp: iso(80000), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'queued msg' } },
      asst([{ type: 'text', text: 'final' }, { type: 'tool_use', id: 't2', name: 'mcp__x__wrap_up',
        input: { ask: 'Pick one', actions: [{ label: 'A' }, { label: 'B' }] } }], 84000, { stop_reason: 'end_turn' }, 'msg5'),
    ));
    const r = await a.read(id(50));
    const brief = r.items.map((x) => `${x.r}:${x.r === 'x' ? '' : x.t}`);
    assert.deepEqual(brief, ['u:first question', 'a:part A\n\npart B', 'u:look at this', 'u:heic one', 'a:ok', 'u:queued msg', 'a:final']);
    // 回复用时：从用户那条到最后一次输出（中间的工具时间算在里面）
    assert.equal((r.items[1] as { ms: number }).ms, 5000);
    assert.equal((r.items[4] as { ms: number }).ms, 2000);
    assert.equal((r.items[6] as { ms: number }).ms, 4000);
    assert.equal((r.items[0] as { ts: number }).ts, T0);
    const im = (r.items[2] as { im?: { s: string }[] }).im!;
    assert.equal(im.length, 1);
    assert.deepEqual(host.images.get(im[0].s), PNG);
    assert.equal((r.items[3] as { im?: unknown }).im, undefined);   // heic 入不了库：只剩文字
    assert.deepEqual(r.wrap, { q: 'Pick one', opts: ['A', 'B'] });
    assert.equal(r.model, 'claude-sonnet-5-5');
    assert.deepEqual(r.ctx, { used: 175, win: 200000 });
    assert.equal(r.cwd, cwd);
    assert.equal(r.start, 0);
    assert.equal(r.title, 'first question');
    assert.ok(r.mtimeMs && r.mtimeMs > 0);
  });

  it('压缩分界不带文字、/compact 命令放回分界前、本地命令失败变报错、wrap 之后有人说话就作废', async () => {
    const { a } = make();
    session(51, cwd, jl(
      user('hello', cwd, {}, 0),
      asst([{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 'q', name: 'AskUserQuestion',
        input: { questions: [{ question: 'Which?', options: [{ label: 'X' }, { label: 'Y' }] }] } }], 1000, { stop_reason: 'end_turn' }),
      { type: 'system', subtype: 'compact_boundary', timestamp: iso(2000), compactMetadata: { postTokens: 4321 } },
      user('<command-name>/compact</command-name><command-args>keep it</command-args>', cwd, {}, 2100),
      { type: 'system', subtype: 'local_command', timestamp: iso(2200), commandOutcome: { kind: 'failed' }, commandRun: { command: 'compact' },
        content: '<local-command-stderr>Error during compaction: no room</local-command-stderr>' },
      { type: 'system', subtype: 'local_command', timestamp: iso(2300), commandOutcome: { kind: 'failed' }, commandRun: { command: 'foo' }, content: '' },
    ));
    const r = await a.read(id(51));
    assert.deepEqual(r.items.map((x) => (x as { r: string }).r), ['u', 'a', 'u', 'x', 'e', 'e']);
    assert.deepEqual(r.items[3], { r: 'x' });
    assert.equal((r.items[2] as { t: string }).t, '/compact keep it');
    assert.deepEqual(r.items[4], { r: 'e', t: '压缩失败：no room' });
    assert.deepEqual(r.items[5], { r: 'e', t: '/foo 失败' });
    assert.deepEqual(r.ctx, { used: 4321, win: null });
    assert.equal(r.wrap, null);   // 选项之后出现了用户消息（那条 /compact）：作废
  });

  it('wrap 之后又有人说话，选项作废', async () => {
    const { a } = make();
    session(52, cwd, jl(
      user('q', cwd, {}, 0),
      asst([{ type: 'text', text: 'pick' }, { type: 'tool_use', id: 'q', name: 'x_wrap_up', input: { ask: 'Go?', actions: [{ label: 'Yes' }] } }],
        1000, { stop_reason: 'end_turn' }),
      user('Yes', cwd, {}, 2000),
      asst([{ type: 'text', text: 'done' }], 3000, { stop_reason: 'end_turn' }),
    ));
    assert.equal((await a.read(id(52))).wrap, null);
  });

  it('不存在的会话：空结果；app 元数据给模型 / 强度 / 标题', async () => {
    const { a } = make();
    const none = await a.read(id(888));
    assert.deepEqual([none.items, none.start, none.title, none.mtimeMs], [[], 0, '', null]);
    const r = await a.read(id(10));
    assert.equal(r.title, 'Desktop title');
    assert.equal(r.model, 'claude-opus-5-5');
    assert.equal(r.effort, 'high');
  });

  it('跳过超长的工具输出行，但带图的用户消息要留', async () => {
    const { a } = make();
    const big = 'y'.repeat(450000);
    session(53, cwd, jl(
      user('before', cwd, {}, 0),
      user([{ type: 'tool_result', tool_use_id: 'z', content: big }], cwd, {}, 100),
      user([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngB64 } }, { type: 'text', text: 'pic ' + big }], cwd, {}, 200),
      asst([{ type: 'text', text: 'after' }], 300, { stop_reason: 'end_turn' }),
    ));
    const r = await a.read(id(53));
    assert.deepEqual(r.items.map((x) => x.r), ['u', 'u', 'a']);
  });

  it('最多 600 条，取最后的', async () => {
    const { a } = make();
    let body = '';
    for (let i = 0; i < 400; i++) body += jl(user('q' + i, cwd, {}, i * 10), asst([{ type: 'text', text: 'a' + i }], i * 10 + 5, { stop_reason: 'end_turn' }));
    session(54, cwd, body);
    const r = await a.read(id(54));
    assert.equal(r.items.length, 600);
    assert.equal((r.items[599] as { t: string }).t, 'a399');
    assert.equal((r.items[0] as { t: string }).t, 'q100');
  });

  it('翻页：end + start 往前翻，拼起来不丢不重；cut 之后的回复文字不要', async () => {
    const { a } = make();
    // 每条回复 ~100KB，总共 ~16MB：一页（6MB）装不下，要翻 3 页
    const pad = (n: number) => `a${n} ` + 'z'.repeat(100 * 1024);
    const f = session(55, cwd, '');
    const fd = fs.openSync(f, 'w');
    for (let i = 0; i < 160; i++) fs.writeSync(fd,
      jl(user('q' + i, cwd, {}, i * 10), asst([{ type: 'text', text: pad(i) }], i * 10 + 5, { stop_reason: 'end_turn' })));
    fs.closeSync(fd);
    const size = fs.statSync(f).size;
    assert.ok(size > 12 * 1024 * 1024);
    const pages: Item[][] = [];
    let end: number | undefined, start = -1, guard = 0;
    while (start !== 0 && guard++ < 10) {
      const r = await a.read(id(55), { end });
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
      assert.ok(x.r !== 'x' && x.r !== 'e');
      if (x.r === 'u') assert.equal(x.t, 'q' + n); else if (x.r === 'a') assert.ok(x.t.startsWith(`a${n} `));
    });
    // cut：第 100 轮的回复开始之后的回复文字不要，用户消息还在
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    const off = Buffer.byteLength(lines.slice(0, 2 * 100 + 1).join('\n') + '\n');   // 第 100 轮的用户那行之后
    const cutRes = await a.read(id(55), { cut: off });
    const last = cutRes.items[cutRes.items.length - 1];
    assert.equal(last.r, 'u');
    assert.equal((last as { t: string }).t, 'q159');
    assert.ok(cutRes.items.filter((x) => x.r === 'a').every((x) => Number(/^a(\d+) /.exec((x as { t: string }).t)![1]) < 100));
  });
});

describe('claude 跑一轮', () => {
  const run = (a: Adapter, text: string, extra: Record<string, unknown> = {}) =>
    runOnce(a, { id: null, cwd: work, text, images: [], startOff: 0, ...extra });

  it('新会话：事件顺序、newBlock、状态、会话文件', async () => {
    const dump = path.join(root, 'dump-new.json');
    process.env.FAKE_DUMP = dump;
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'sdk-cli';
    const { a, host } = make();
    const r = await run(a, 'say hi', { model: 'claude-sonnet-5-5', effort: 'low' });
    delete process.env.FAKE_DUMP; delete process.env.CLAUDECODE; delete process.env.CLAUDE_CODE_ENTRYPOINT;
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
    assert.equal(r.closes, 1);
    assert.deepEqual(r.close, { e: 'close', code: 0, sig: null, err: '' });
    const texts = r.ev.filter((x) => x.e === 'text');
    // 空的文字块不出字；第二个有字的块第一段标 newBlock，主体负责补空行
    assert.deepEqual(texts, [{ e: 'text', t: 'Hello ', nb: true }, { e: 'text', t: 'world', nb: false }, { e: 'text', t: 'Second part', nb: true }]);
    const kinds = r.ev.map((x) => (x.e === 'status' ? `s:${x.k}${x.d ? ':' + x.d : ''}` : x.e));
    assert.deepEqual(kinds.filter((k) => k !== 'ctx' && k !== 'quota'),
      ['s:think', 'thinking', 'thinking', 's:write', 'text', 'text', 's:shell', 's:shell:List files', 's:write', 'text', 'close']);
    assert.deepEqual(r.ev.filter((x) => x.e === 'thinking').map((x) => (x as { n: number }).n), [40, 65]);
    const ctx = r.ev.find((x) => x.e === 'ctx') as { used: number; win: number | null; model: string };
    assert.deepEqual([ctx.used, ctx.win, ctx.model], [337, null, 'claude-sonnet-5-5']);   // 第一次还不知道窗口：跑完才会报
    const qs = r.ev.filter((x) => x.e === 'quota') as { fh: { utilization: number } }[];
    assert.equal(qs.length, 1);   // 没带窗口的那条不算
    assert.deepEqual(qs[0].fh, { utilization: 0.5, resetsAt: 1900000000 });
    assert.deepEqual(host.memoData.get('ctxWin'), { 'claude-sonnet-5-5': 200000 });
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.equal(d.args[d.args.indexOf('--session-id') + 1], r.id);
    assert.ok(!d.args.includes('--resume'));
    assert.equal(d.args[d.args.indexOf('--model') + 1], 'claude-sonnet-5-5');
    assert.equal(d.args[d.args.indexOf('--effort') + 1], 'low');
    assert.equal(d.args[d.args.indexOf('--permission-mode') + 1], 'auto');
    assert.equal(d.args[d.args.indexOf('--settings') + 1], '{"ultracode":false}');
    assert.equal(d.env.CLAUDE_CODE_ENTRYPOINT, 'agent-mini');
    assert.equal(d.env.CLAUDECODE, undefined);
    assert.equal(d.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS, '1800000');
    assert.equal(d.env.CLAUDE_CONFIG_DIR, home);
    assert.equal(fs.realpathSync(d.cwd), fs.realpathSync(work));
    assert.deepEqual(JSON.parse(d.raw), { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'say hi' }] } });
    // 会话文件写出来了，读得回来；网页起的会话 entrypoint 是 agent-mini，没人认领也不被当成 SDK 会话过滤
    const t = await a.read(r.id!);
    assert.deepEqual(t.items.map((x) => x.r), ['u', 'a']);
    assert.equal((t.items[1] as { t: string }).t, 'Hello world\n\nSecond part');
    assert.equal(t.ctx?.win, 200000);
    assert.ok((await a.list(noOwn)).some((x) => x.id === r.id));
  });

  it('面板：这一轮带 MCP 配置（HTTP、口令在地址里）、放行这些工具、说明追加进系统提示；不带 panel 就一样都没有', async () => {
    const dump = path.join(root, 'dump-panel.json');
    process.env.FAKE_DUMP = dump;
    const { a } = make();
    await run(a, 'no panel');
    const plain = JSON.parse(fs.readFileSync(dump, 'utf8'));
    for (const f of ['--mcp-config', '--allowedTools', '--strict-mcp-config']) assert.ok(!plain.args.includes(f), f);
    const plainSys = plain.args[plain.args.indexOf('--append-system-prompt') + 1] as string;
    assert.ok(plainSys.includes('预览'), '客户端说明一直在');
    assert.ok(!plainSys.includes(PANEL.instructions), '没有面板就不追加面板说明');
    await run(a, 'with panel', { panel: PANEL });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.deepEqual(JSON.parse(d.args[d.args.indexOf('--mcp-config') + 1]), { mcpServers: { minipanel: { type: 'http', url: PANEL.url } } });
    assert.equal(d.args[d.args.indexOf('--allowedTools') + 1], 'mcp__minipanel__open_panel,mcp__minipanel__read_panel');
    const sys = d.args[d.args.indexOf('--append-system-prompt') + 1] as string;
    assert.ok(sys.includes('minimal web client'), '原来的系统提示还在');
    assert.ok(sys.endsWith(PANEL.instructions), '面板说明追加在后面');
    assert.ok(!d.args.includes('--strict-mcp-config'), '用户自己配的 MCP 照旧能用');
    // 权限模式不被面板改动
    assert.equal(d.args[d.args.indexOf('--permission-mode') + 1], 'auto');
    // 可变参数后面紧跟的都是选项，不会吞掉别的
    for (const f of ['--mcp-config', '--allowedTools']) assert.ok(d.args[d.args.indexOf(f) + 2].startsWith('--'), f);
  });

  it('续聊：--resume；ultra、权限模式、默认模型；坏的模型名换成默认', async () => {
    const dump = path.join(root, 'dump-resume.json');
    process.env.FAKE_DUMP = dump;
    const { a } = make({ permissionMode: 'plan', model: 'claude-haiku-5-5', effort: 'medium' });
    const first = await run(a, 'one');
    const r = await runOnce(a, { id: first.id, cwd: work, text: 'two', images: [], startOff: 1, ultra: true, model: '--evil', effort: 'bogus' as never });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.equal(d.args[d.args.indexOf('--resume') + 1], first.id);
    assert.ok(!d.args.includes('--session-id'));
    assert.equal(d.args[d.args.indexOf('--model') + 1], 'claude-haiku-5-5');
    assert.equal(d.args[d.args.indexOf('--effort') + 1], 'medium');
    assert.equal(d.args[d.args.indexOf('--permission-mode') + 1], 'plan');
    assert.equal(d.args[d.args.indexOf('--settings') + 1], '{"ultracode":true}');
    assert.equal(r.id, first.id);
    assert.equal(r.close.code, 0);
    assert.deepEqual((await a.read(first.id!)).items.map((x) => x.r), ['u', 'a', 'u', 'a']);
  });

  it('压缩：状态 compact + compacted(用量)', async () => {
    const { a } = make();
    const r = await run(a, 'please compact');
    assert.ok(r.ev.some((x) => x.e === 'status' && x.k === 'compact'));
    assert.deepEqual(r.ev.find((x) => x.e === 'compacted'), { e: 'compacted', used: 12345 });
    assert.deepEqual((await a.read(r.id!)).items.map((x) => x.r), ['u', 'x', 'a']);
  });

  it('图片：路径读成 base64 块，放在文字前面', async () => {
    const dump = path.join(root, 'dump-img.json');
    process.env.FAKE_DUMP = dump;
    const p = path.join(root, 'pic.png');
    fs.writeFileSync(p, PNG);
    const { a } = make();
    const r = await run(a, 'what is this', { images: [{ path: p, mime: 'image/png' }] });
    delete process.env.FAKE_DUMP;
    assert.equal(r.close.code, 0);
    const msg = JSON.parse(JSON.parse(fs.readFileSync(dump, 'utf8')).raw);
    assert.deepEqual(msg.message.content,
      [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngB64 } }, { type: 'text', text: 'what is this' }]);
  });

  it('图片文件读不出来：杀掉进程，close 里说明白', async () => {
    const { a } = make();
    const r = await run(a, 'what is this', { images: [{ path: path.join(root, 'gone.png'), mime: 'image/png' }] });
    assert.equal(r.closes, 1);
    assert.equal(r.close.err, '图片读不出来，重新选一下');
  });

  it('退出码非 0：错误取 result 的文字，否则取标准错误，再否则「退出码 N」', async () => {
    const { a } = make();
    const f = await run(a, 'please fail');
    assert.deepEqual([f.close.code, f.close.err, f.closes], [3, 'boom: something broke', 1]);
    const e = await run(a, 'iserror');
    assert.deepEqual([e.close.code, e.close.err], [1, 'Prompt is too long']);
    const c = await run(a, 'code');
    assert.deepEqual([c.close.code, c.close.err], [2, '退出码 2']);
  });

  it('被停掉：code 为 null、带信号，没有报错文字', async () => {
    const { a } = make();
    const r = await runOnce(a, { id: null, cwd: work, text: 'hang', images: [], startOff: 0 },
      { onStart: (h) => { setTimeout(() => h.proc.kill('SIGTERM'), 400); } });
    assert.deepEqual([r.close.code, r.close.sig, r.close.err], [null, 'SIGTERM', '']);
  });

  it('bin 不存在：不崩，close 一次带人话报错，ready 已 resolve', async () => {
    const { a } = make({ bin: path.join(root, 'no-such-claude') });
    assert.equal(a.available(), false);
    const r = await run(a, 'hi');
    assert.equal(r.closes, 1);
    assert.equal(r.close.code, null);
    assert.match(r.close.err, /没找到 claude/);
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
  });

  it('工作目录不在了：报文件夹不在了', async () => {
    const { a } = make();
    const r = await runOnce(a, { id: null, cwd: path.join(root, 'gone-dir'), text: 'hi', images: [], startOff: 0 });
    assert.equal(r.closes, 1);
    assert.match(r.close.err, /文件夹不在了/);
  });

  it('refreshQuota：拿到数就返回并停掉进程', async () => {
    const pidFile = path.join(root, 'ping.pid');
    process.env.FAKE_PIDFILE = pidFile;
    const dump = path.join(root, 'dump-ping.json');
    process.env.FAKE_DUMP = dump;
    const { a } = make();
    const t0 = Date.now();
    const q = await a.refreshQuota!();
    delete process.env.FAKE_PIDFILE; delete process.env.FAKE_DUMP;
    assert.ok(Date.now() - t0 < 5000);
    assert.deepEqual(q && [q.fh, q.sd], [{ utilization: 0.31, resetsAt: 1900000000 }, { utilization: 0.07, resetsAt: 1900500000 }]);
    assert.ok(q!.at > 0);
    await sleep(300);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);   // 进程已经没了
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.deepEqual(d.args.slice(0, 3), ['-p', '--model', 'haiku']);
    assert.equal(d.env.CLAUDE_CODE_ENTRYPOINT, 'agent-mini');
    assert.equal(await make({ bin: path.join(root, 'nope') }).a.refreshQuota!(), null);
  });
});
