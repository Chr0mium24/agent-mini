// pi 适配器：列表过滤和标题来源、读会话（树状分支）、跑一轮。全部用自己编的会话文件和假 pi，指到临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createPi } from '../../src/adapters/pi.ts';
import type { Adapter, Item, OwnedSession } from '../../src/adapters/types.ts';
import { PNG, fakeBin, fakeHost, pngB64, rm, runOnce, sleep, statuses, tmpDir } from './helpers.ts';
import type { FakeHost } from './helpers.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const id = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const jl = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

let root: string, home: string, work: string, fake: string, goKeyEnv: string | undefined;
function session(n: number, body: string, dir = '--home-me-proj--'): string {
  const d = path.join(home, 'sessions', dir);
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, `2026-12-01T10-00-00-000Z_${id(n)}.jsonl`);
  fs.writeFileSync(f, body);
  return f;
}
const head = (n: number, cwd: string | null) => ({ type: 'session', version: 3, id: id(n), timestamp: iso(0), ...(cwd ? { cwd } : {}) });
const node = (type: string, eid: string, parent: string | null, extra: Record<string,
  unknown>) => ({ type, id: eid, parentId: parent, timestamp: iso(0), ...extra });
const msg = (eid: string, parent: string | null, message: Record<string, unknown>,
  at = 0) => ({ ...node('message', eid, parent, { message }), timestamp: iso(at) });
const u = (eid: string, parent: string | null, text: string, at = 0, extra: unknown[] = []) => msg(eid, parent,
  { role: 'user', content: [{ type: 'text', text }, ...extra] }, at);
const a = (eid: string, parent: string | null, text: string, at = 0, extra: Record<string, unknown> = {}) =>
  msg(eid, parent,
    { role: 'assistant', provider: 'demo', model: 'alpha', content: [{ type: 'text', text }], usage: { totalTokens: 1000 }, stopReason: 'stop', ...extra },
    at);

before(() => {
  root = tmpDir('pi');
  home = path.join(root, 'home');
  work = path.join(root, 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fake = fakeBin(root, 'pi', 'pi');
  process.env.FAKE_PI_HOME = home;
  goKeyEnv = process.env.OPENCODE_API_KEY; delete process.env.OPENCODE_API_KEY;   // 额度用例自己写 auth.json，别让外壳的 key 混进来
});
after(() => { delete process.env.FAKE_PI_HOME; if (goKeyEnv !== undefined) process.env.OPENCODE_API_KEY = goKeyEnv; rm(root); });

const make = (options: Record<string, unknown> = {}): { a: Adapter; host: FakeHost } => {
  const host = fakeHost({ home, bin: fake, ...options });
  return { a: createPi(host), host };
};
const noOwn = () => undefined;

describe('pi 列表和模型', () => {
  it('过滤规则、标题来源', async () => {
    const cwd = '/home/me/proj';
    session(1, jl(head(1, cwd), u('e1', null, '  first   prompt  ')));                                         // 首条提示词
    session(2, jl(head(2, cwd), node('session_info', 'e0', null, { name: 'Given name' }), u('e1', 'e0', 'ignored prompt')));   // 会话名
    session(3, jl(head(3, cwd), node('session_info', 'e0', null, { name: 'helper #abcdef01' }), u('e1', 'e0', 'by subagent')));   // 子代理开的：不列
    session(4, jl(head(4, cwd), u('e1', null, '<file name="/x/a.png"></file>\nwhat is it')));                  // @图片 留下的路径不进标题
    session(5, jl(head(5, cwd), msg('e1', null, { role: 'user', content: [{ type: 'image', data: pngB64, mimeType: 'image/png' }] })));   // 只有图
    session(6, jl(head(6, cwd)));                                                                              // 空
    session(7, jl(head(7, null), u('e1', null, 'no cwd')));                                                    // 没有 cwd：落在 home
    session(8, jl(head(8, cwd)));                                                                              // 从网页新建，还没内容
    session(9, jl(head(9, cwd), msg('e1', null, { role: 'toolResult', content: [{ type: 'text', text: 'x' }] }), u('e2', 'e1', 'after tool result')));
    fs.mkdirSync(path.join(home, 'sessions', 'empty'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', 'empty', 'notes.txt'), 'x');
    const mine: Record<string, OwnedSession> = { [id(8)]: { b: 'pi', cwd: '/home/me/new', title: 'Brand new', at: 1 } };
    const { a: p } = make();
    const got = new Map((await p.list((x) => mine[x])).map((x) => [x.id, x]));
    assert.deepEqual([...got.keys()].sort(), [1, 2, 4, 5, 7, 8, 9].map(id));
    assert.equal(got.get(id(1))!.title, 'first prompt');
    assert.equal(got.get(id(1))!.cwd, cwd);
    assert.equal(got.get(id(2))!.title, 'Given name');
    assert.equal(got.get(id(4))!.title, 'what is it');
    assert.equal(got.get(id(5))!.title, '图片');
    assert.equal(got.get(id(7))!.cwd, os.homedir());
    assert.equal(got.get(id(8))!.title, 'Brand new');
    assert.equal(got.get(id(8))!.cwd, cwd);
    assert.ok(!(await p.list(noOwn)).some((x) => x.id === id(8)));
  });

  it('find / available / caps', async () => {
    const { a: p } = make();
    assert.ok((await p.find(id(1)))!.endsWith(`_${id(1)}.jsonl`));
    assert.equal(await p.find(id(999)), null);
    assert.equal(p.available(), true);
    assert.equal(make({ bin: path.join(root, 'nope') }).a.available(), false);
    assert.equal(make({ home: path.join(root, 'no-home') }).a.available(), false);
    assert.deepEqual(p.caps, { quota: false, compact: false, ultra: false, panels: true });
  });

  it('models：默认挑 pi 里真有的；一个都没有就用 pi 自己报的；config 写了就照它；默认值来自 settings.json', async () => {
    const m0 = await make().a.models();
    assert.deepEqual(m0.models, [{ id: 'demo/alpha', label: 'alpha' }, { id: 'demo/beta', label: 'beta' }]);
    assert.deepEqual(m0.def, { model: 'demo/alpha', effort: 'high' });
    fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ defaultProvider: 'demo', defaultModel: 'beta', defaultThinkingLevel: 'low' }));
    const { a: p, host } = make({ models: [['demo/beta', 'Beta!'], ['x/y', 'Why'], 'junk'] });
    const mm1 = await p.models();
    assert.deepEqual(mm1.models, [{ id: 'demo/beta', label: 'Beta!' }, { id: 'x/y', label: 'Why' }]);
    assert.deepEqual(mm1.def, { model: 'demo/beta', effort: 'low' });
    assert.deepEqual(host.memoData.get('ctxWin'), { 'demo/alpha': 128000, 'demo/beta': 1000000 });
    fs.rmSync(path.join(home, 'settings.json'));
  });
});

describe('pi 读会话', () => {
  const cwd = '/home/me/reader';
  it('只取当前分支；回复用时；压缩；图片；报错', async () => {
    const { a: p, host } = make();
    await p.models();   // 取一次窗口大小
    session(20, jl(
      head(20, cwd),
      node('model_change', 'e1', null, { provider: 'demo', modelId: 'beta' }),
      node('thinking_level_change', 'e2', 'e1', { thinkingLevel: 'medium' }),
      u('e3', 'e2', 'Q1', 0),
      a('e4', 'e3', 'A1', 2000, { usage: { totalTokens: 1000 } }),
      u('e5', 'e4', 'Q2 old branch', 5000),
      a('e6', 'e5', 'A2 old', 6000),
      msg('e7', 'e4', { role: 'toolResult', content: [{ type: 'text', text: 'big output' }] }, 6500),
      { id: 'e8', parentId: 'e4', type: 'message', timestamp: iso(7000), message: { role: 'user', content: [{ type: 'text',
        text: '<file name="a.png">x</file>\nQ2 new branch' }, { type: 'image', data: pngB64, mimeType: 'image/png' }] } },   // 键序不同：走慢路径
      a('e9', 'e8', 'A2 new', 10000, { usage: { totalTokens: 2000 } }),
      node('compaction', 'e10', 'e9', { summary: 's' }),
      u('e11', 'e10', 'Q3', 20000),
      a('e12', 'e11', 'part one', 21000, { stopReason: 'toolUse' }),
      a('e13', 'e12', 'part two', 24000, { usage: { totalTokens: 3000 }, stopReason: 'error', errorMessage: 'rate limited\nmore' }),
    ));
    const r = await p.read(id(20));
    assert.deepEqual(r.items.map((x) => `${x.r}:${x.r === 'x' ? '' : x.t}`),
      ['u:Q1', 'a:A1', 'u:Q2 new branch', 'a:A2 new', 'x:', 'u:Q3', 'a:part one\n\npart two', 'e:rate limited']);
    assert.deepEqual(r.items[4], { r: 'x' });
    assert.equal((r.items[1] as { ms: number }).ms, 2000);
    assert.equal((r.items[3] as { ms: number }).ms, 3000);
    assert.equal((r.items[6] as { ms: number }).ms, 4000);   // 从用户那条到最后一段
    assert.equal((r.items[0] as { ts: number }).ts, T0);
    const im = (r.items[2] as { im: { s: string }[] }).im;
    assert.deepEqual(host.images.get(im[0].s), PNG);
    assert.equal(r.model, 'demo/alpha');
    assert.equal(r.effort, 'medium');
    assert.deepEqual(r.ctx, { used: 3000, win: 128000 });
    assert.equal(r.cwd, cwd);
    assert.equal(r.title, 'Q1');
    assert.equal(r.start, 0);
    // 报错只在读到文件末尾、没有 cut 时显示（正在跑的那一轮由主体自己报）
    const cutRes = await p.read(id(20), { cut: fs.statSync((await p.find(id(20)))!).size });
    assert.ok(!cutRes.items.some((x) => x.r === 'e'));
  });

  it('服务商报错是「402: {JSON}」时只留里面那句话', async () => {
    const { a: p } = make();
    session(29, jl(head(29, cwd), u('e1', null, 'Q', 0), a('e2', 'e1', '', 1000,
      { stopReason: 'error', errorMessage: '402: {"message":"Add credits","type":"api_error"}' })));
    assert.deepEqual((await p.read(id(29))).items.at(-1), { r: 'e', t: '402：Add credits' });
  });

  it('自动重试成功的不报错；压缩后上下文用量清空；会话名覆盖标题', async () => {
    const { a: p } = make();
    session(21, jl(
      head(21, cwd), u('e1', null, 'Q', 0), a('e2', 'e1', 'x', 1000, { stopReason: 'error', errorMessage: 'transient' }),
      a('e3', 'e2', 'retry ok', 2000), node('session_info', 'e4', 'e3', { name: 'Renamed' }),
    ));
    const r = await p.read(id(21));
    assert.deepEqual(r.items.map((x) => x.r), ['u', 'a']);
    assert.equal(r.title, 'Renamed');
    session(22, jl(head(22, cwd), u('e1', null, 'Q'), a('e2', 'e1', 'A', 100), node('compaction', 'e3', 'e2', {})));
    assert.equal((await p.read(id(22))).ctx, null);
  });

  it('不存在的会话：空结果', async () => {
    const r = await make().a.read(id(998));
    assert.deepEqual([r.items, r.start, r.title, r.mtimeMs], [[], 0, '', null]);
  });

  it('最多 600 条', async () => {
    const { a: p } = make();
    let body = jl(head(23, cwd)), prev: string | null = null;
    for (let i = 0; i < 400; i++) {
      body += jl(u('u' + i, prev, 'q' + i, i * 10), a('a' + i, 'u' + i, 'a' + i, i * 10 + 5));
      prev = 'a' + i;
    }
    session(23, body);
    const r = await p.read(id(23));
    assert.equal(r.items.length, 600);
    assert.equal((r.items[599] as { t: string }).t, 'a399');
  });

  it('翻页：end + start 往前翻拼起来不丢不重（每页都认得整棵树）；cut 之后的回复文字不要', async () => {
    const { a: p } = make();
    const f = session(24, '');
    const fd = fs.openSync(f, 'w');
    fs.writeSync(fd, jl(head(24, cwd)));
    let prev: string | null = null;
    // 先写一条被放弃的旁支放在中间：它的行在别的页里也不能出现
    for (let i = 0; i < 160; i++) {
      fs.writeSync(fd, jl(u('u' + i, prev, 'q' + i, i * 10), a('a' + i, 'u' + i, `a${i} ` + 'z'.repeat(100 * 1024), i * 10 + 5)));
      prev = 'a' + i;
      if (i === 40) fs.writeSync(fd, jl(u('dead', 'a40', 'dead branch'), a('dead2', 'dead', 'dead answer'))), prev = 'a40';
    }
    fs.closeSync(fd);
    const pages: Item[][] = [];
    let end: number | undefined, start = -1, guard = 0;
    while (start !== 0 && guard++ < 10) {
      const r = await p.read(id(24), { end });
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
    const text = fs.readFileSync(f, 'utf8');
    const cut = Buffer.byteLength(text.slice(0, text.lastIndexOf('\n', text.indexOf('"id":"a100"')) + 1));   // 第 100 条回复那一行的开头
    const cutRes = await p.read(id(24), { cut });
    assert.ok(cutRes.items.filter((x) => x.r === 'a').every((x) => Number(/^a(\d+) /.exec((x as { t: string }).t)![1]) < 100));
    assert.equal(cutRes.items[cutRes.items.length - 1].r, 'u');
  });
});

describe('pi 跑一轮', () => {
  const run = (p: Adapter, text: string, extra: Record<string, unknown> = {}) =>
    runOnce(p, { id: null, cwd: work, text, images: [], startOff: 0, ...extra });

  it('新会话：id 立刻给；事件顺序；newBlock 按 text_start；会话文件', async () => {
    const dump = path.join(root, 'dump-new.json');
    process.env.FAKE_DUMP = dump;
    const pic = path.join(root, 'in.png');
    fs.writeFileSync(pic, PNG);
    const { a: p } = make();
    await p.models();
    const r = await run(p, 'say hi', { model: 'demo/alpha', effort: 'high', images: [{ path: pic, mime: 'image/png' }] });
    delete process.env.FAKE_DUMP;
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
    assert.deepEqual(r.close, { e: 'close', code: 0, sig: null, err: '' });
    assert.equal(r.closes, 1);
    // 开头的空白不要；每个 text_start 之后的第一段标 newBlock
    assert.deepEqual(r.ev.filter((x) => x.e === 'text'), [
      { e: 'text', t: 'Hello', nb: true }, { e: 'text', t: ' there', nb: false }, { e: 'text', t: 'Second block', nb: true }]);
    assert.deepEqual(statuses(r.ev), ['think', 'write', 'shell:echo hi', 'think', 'write', 'compact']);
    assert.deepEqual(r.ev.filter((x) => x.e === 'ctx'), [
      { e: 'ctx', used: 4000, win: 128000, model: 'demo/alpha' }, { e: 'ctx', used: 5000, win: 128000, model: 'demo/alpha' }]);
    assert.deepEqual(r.ev.filter((x) => x.e === 'thinking').map((x) => (x as { n: number }).n), [50, 80]);
    assert.equal(r.ev.filter((x) => x.e === 'compacted').length, 1);
    assert.equal(r.ev[r.ev.length - 1].e, 'close');
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.deepEqual(d.args.slice(0, 3), ['--mode', 'json', '-p']);
    assert.equal(d.args[d.args.indexOf('--session-id') + 1], r.id);
    assert.ok(!d.args.includes('--session'));
    assert.deepEqual(d.args.slice(d.args.indexOf('--exclude-tools'), d.args.indexOf('--exclude-tools') + 2), ['--exclude-tools', 'ask_user_question']);
    assert.equal(d.args[d.args.indexOf('--model') + 1], 'demo/alpha');
    assert.equal(d.args[d.args.indexOf('--thinking') + 1], 'high');
    assert.ok(d.args.includes('@' + pic));
    assert.ok(!d.args.includes('--extension'));   // 没有面板就不带扩展
    const plainSys = d.args[d.args.indexOf('--append-system-prompt') + 1];
    assert.ok(plainSys.includes('预览'), '客户端说明一直在');
    assert.equal(d.raw, 'say hi');
    assert.equal(d.path.split(':')[0], path.dirname(fake));
    const t = await p.read(r.id!);
    assert.deepEqual(t.items.map((x) => x.r), ['u', 'a']);
    assert.equal((t.items[1] as { t: string }).t, 'Hello there\n\nSecond block');
    assert.equal(t.cwd && fs.realpathSync(t.cwd), fs.realpathSync(work));
  });

  it('面板：追加说明，带一次性扩展（注册 direct 的 MCP 服务器），跑完删掉临时文件', async () => {
    const dump = path.join(root, 'dump-panel.json');
    process.env.FAKE_DUMP = dump;
    const { a: p } = make();
    const url = 'http://127.0.0.1:4567/mcp/tok_abcdefghijklmnopqrstuvwxyz';
    const r = await run(p, 'hi', { panel: { name: 'minipanel', url, tools: ['open_panel'], instructions: '面板说明' } });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.ok(d.args[d.args.indexOf('--append-system-prompt') + 1].endsWith('\n\n面板说明'));   // 客户端说明在前，面板说明接在后面
    const ext = d.args[d.args.indexOf('--extension') + 1];
    assert.ok(ext, '带上了 --extension');
    assert.match(d.exts[0], /pi\.registerMcpServer\("minipanel", \{ url: "http:\/\/127\.0\.0\.1:4567\/mcp\/tok_abcdefghijklmnopqrstuvwxyz", exposure: 'direct'/);
    assert.equal(fs.existsSync(ext), false, '跑完把扩展文件删了');
    assert.equal(r.close.code, 0);
  });

  it('续聊：用文件路径 --session', async () => {
    const dump = path.join(root, 'dump-resume.json');
    const { a: p } = make();
    const first = await run(p, 'one');
    process.env.FAKE_DUMP = dump;
    const r = await runOnce(p, { id: first.id, cwd: work, text: 'two', images: [], startOff: 1, model: '--evil' });
    delete process.env.FAKE_DUMP;
    const d = JSON.parse(fs.readFileSync(dump, 'utf8'));
    assert.equal(d.args[d.args.indexOf('--session') + 1], await p.find(first.id!));
    assert.ok(!d.args.includes('--session-id') && !d.args.includes('--model'));
    assert.equal(r.id, first.id);
    assert.equal(r.close.code, 0);
    assert.deepEqual((await p.read(first.id!)).items.map((x) => x.r), ['u', 'a', 'u', 'a']);
  });

  it('出错：助手消息报错的原文；标准错误里去掉 Warning；否则「退出码 N」', async () => {
    const { a: p } = make();
    const f = await run(p, 'please fail');
    assert.deepEqual([f.close.code, f.close.err], [1, 'quota exceeded\nsecond line']);
    assert.equal((await p.read(f.id!)).items.at(-1)!.r, 'e');
    const s = await run(p, 'stderr');
    assert.deepEqual([s.close.code, s.close.err], [2, 'real problem']);
    const c = await run(p, 'code');
    assert.deepEqual([c.close.code, c.close.err], [7, '退出码 7']);
    assert.equal(f.closes + s.closes + c.closes, 3);
  });

  it('被停掉：带信号、close 一次', async () => {
    const { a: p } = make();
    const r = await runOnce(p, { id: null, cwd: work, text: 'hang', images: [], startOff: 0 },
      { onStart: (h) => { setTimeout(() => h.proc.kill('SIGTERM'), 400); } });
    assert.deepEqual([r.close.code, r.close.sig, r.closes], [null, 'SIGTERM', 1]);
  });

  it('bin 不存在：不崩，close 一次带人话报错，ready 已 resolve', async () => {
    const { a: p } = make({ bin: path.join(root, 'no-such-pi') });
    const r = await run(p, 'hi');
    assert.equal(r.closes, 1);
    assert.equal(r.close.code, null);
    assert.match(r.close.err, /没找到 pi/);
    assert.match(r.id!, /^[0-9a-f-]{36}$/);
    assert.equal(r.idError, null);
  });
});

describe('pi 额度（opencode-go 套餐）', () => {
  const homeOf = (name: string, auth?: unknown): string => {
    const h = path.join(root, name);
    fs.mkdirSync(h, { recursive: true });
    if (auth !== undefined) fs.writeFileSync(path.join(h, 'auth.json'), JSON.stringify(auth));
    return h;
  };
  const listen = (fn: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> => new Promise((resolve) => {
    const srv = http.createServer(fn);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => srv.close(() => r())) });
    });
  });
  const USAGE = { usage: {
    rolling: { status: 'ok', percent: 12.5, resetsAt: '2026-12-17T18:18:31.000Z' },
    weekly: { status: 'ok', percent: 9, resetsAt: '2026-12-21T00:00:00.000Z' },
    monthly: { status: 'ok', percent: 100, resetsAt: '2027-01-17T07:09:56.000Z' },
  } };
  const unix = (s: string) => Math.floor(Date.parse(s) / 1000);

  it('有 key：caps.quota=true；refreshQuota 带 Bearer 问用量接口，rolling/weekly/monthly → fh/sd/mo', async () => {
    let seen: { url?: string; auth?: string } = {};
    const srv = await listen((req, res) => {
      seen = { url: req.url, auth: req.headers.authorization };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(USAGE));
    });
    try {
      const h = homeOf('home-go', { 'opencode-go': { type: 'api_key', key: 'k-go' }, 'ollama-cloud': { type: 'api_key', key: 'k-other' } });
      const { a: p } = make({ home: h, quotaUrl: srv.url + '/zen/go/v1/usage' });
      assert.equal(p.caps.quota, true);
      const q = await p.refreshQuota!();
      assert.equal(seen.url, '/zen/go/v1/usage');
      assert.equal(seen.auth, 'Bearer k-go');
      assert.deepEqual(q && [q.fh, q.sd, q.mo], [
        { utilization: 0.125, resetsAt: unix('2026-12-17T18:18:31.000Z') },
        { utilization: 0.09, resetsAt: unix('2026-12-21T00:00:00.000Z') },
        { utilization: 1, resetsAt: unix('2027-01-17T07:09:56.000Z') },
      ]);
      assert.ok(q!.at > 0);
    } finally { await srv.close(); }
  });

  it('没 key：caps.quota=false，refreshQuota 返回 null；403 / 坏 JSON 也当没有', async () => {
    const { a: none } = make({ home: homeOf('home-nokey') });
    assert.equal(none.caps.quota, false);
    assert.equal(await none.refreshQuota!(), null);

    let calls = 0;
    const srv = await listen((req, res) => {
      calls++;
      if (req.url === '/forbidden') { res.statusCode = 403; res.end('{"error":"no go plan"}'); } else res.end('not json');
    });
    try {
      const h = homeOf('home-go2', { 'opencode-go': { type: 'api_key', key: 'k' } });
      const { a: p } = make({ home: h, quotaUrl: srv.url + '/forbidden' });
      assert.equal(p.caps.quota, true);
      assert.equal(await p.refreshQuota!(), null);
      const { a: p2 } = make({ home: h, quotaUrl: srv.url + '/garbage' });
      assert.equal(await p2.refreshQuota!(), null);
      assert.equal(calls, 2);
    } finally { await srv.close(); }
  });

  it('一轮结束时顺手刷新额度（on.quota）', async () => {
    const srv = await listen((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(USAGE)); });
    try {
      const h = homeOf('home-go3', { 'opencode-go': { type: 'api_key', key: 'k' } });
      const { a: p } = make({ home: h, quotaUrl: srv.url + '/usage' });
      const r = await runOnce(p, { id: null, cwd: work, text: 'hi', images: [], startOff: 0 });
      assert.equal(r.close.code, 0);
      for (let i = 0; i < 40 && !r.ev.some((x) => x.e === 'quota'); i++) await sleep(50);
      const q = r.ev.find((x) => x.e === 'quota') as { fh?: { utilization: number }; mo?: { utilization: number } } | undefined;
      assert.equal(q && q.fh && q.fh.utilization, 0.125);
      assert.equal(q && q.mo && q.mo.utilization, 1);
    } finally { await srv.close(); }
  });
});
