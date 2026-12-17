import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFake } from '../fakes/adapter.ts';
import type { FakeAdapter } from '../fakes/adapter.ts';
import { HOME, makePng, sleep, startServer } from '../fakes/harness.ts';
import type { Harness } from '../fakes/harness.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const cwd = `${HOME}/proj`;
const isEnd = (e: Record<string, unknown>) => e.k === 'end';

describe('发消息 → SSE → 结束', () => {
  let h: Harness;
  before(async () => { h = await startServer(); });
  after(() => h.close());

  it('新会话：返回 id，事件依次到，end 无错误，会话里有这一轮', async () => {
    const g = await h.sse('/api/stream');   // 全局流：只收 l / q
    const r = await h.send({ cwd, text: '你好', b: 'fake', cid: 'cid-aaaa' });
    assert.match(String(r.id), UUID);
    const s = await h.sse(`/api/stream?id=${r.id}`);
    await s.wait(isEnd);
    assert.deepEqual(s.events.find((e) => e.k === 'end'), { k: 'end', err: '' });
    // 订阅得晚，前面的事件靠 run 快照补；这里只确认能收到 end，并且全局流收到了「列表变了」
    await g.wait((e) => e.k === 'l');
    const v = (await h.req(`/api/session?id=${r.id}`)).json<{ items: { r: string; t: string }[]; b: string; running?: boolean; title: string }>();
    assert.equal(v.b, 'fake');
    assert.equal(v.running, undefined);
    assert.deepEqual(v.items.map((x) => x.r), ['u', 'a']);
    assert.equal(v.items[1]!.t, 'hello\n\nworld');
    g.close(); s.close();
  });

  it('事件内容：status / d（段间补空行）/ c / t，晚订阅的人拿到 run 快照', async () => {
    const r = await h.send({ cwd, text: 'slow 看事件' });
    const id = String(r.id);
    const s = await h.sse(`/api/stream?id=${id}`);
    await s.wait((e) => e.k === 'd' && e.t === '\n\nworld' || e.k === 'run' && String(e.live).includes('world'));
    const run = s.events.find((e) => e.k === 'run');
    assert.ok(run, '刚连上先收到 run 快照');
    const all = JSON.stringify(s.events);
    assert.match(all, /hello/);
    // 订阅得晚（机器慢）时字已经全在快照里，前面的 c 事件就错过了：这时不查
    if (!String(run.live).includes('world')) assert.match(all, /"k":"c","used":10,"win":1000/);
    h.fake.finish(id);
    await s.wait(isEnd);
    s.close();
  });

  it('新会话登记进 state.mine，列表里正在跑的显示 r:1，跑完不再有', async () => {
    const r = await h.send({ cwd, text: 'slow 列表' });
    const id = String(r.id);
    assert.equal(h.app.state.data.mine[id]?.b, 'fake');
    assert.equal(h.app.state.data.mine[id]?.cwd, cwd);
    const l1 = (await h.req('/api/sessions')).json<{ items: { id: string; r?: number }[] }>();
    assert.equal(l1.items.find((x) => x.id === id)?.r, 1, '文件还没写盘的新会话也要在列表里');
    const v = (await h.req(`/api/session?id=${id}`)).json<{ running?: boolean; items: unknown[]; status?: string }>();
    assert.equal(v.running, true);
    assert.deepEqual(v.items, [], '文件没写出来：空会话，不是 500');
    const s = await h.sse(`/api/stream?id=${id}`);
    h.fake.finish(id);
    await s.wait(isEnd);
    s.close();
    await sleep(2600);   // 列表缓存 2.5 秒；run 结束时也会清缓存，这里只为稳
    const l2 = (await h.req('/api/sessions')).json<{ items: { id: string; r?: number }[] }>();
    assert.equal(l2.items.find((x) => x.id === id)?.r, undefined);
  });

  it('续聊：cut = 开跑前文件长度，进行中读会话把 cut 交给适配器', async () => {
    const id = h.fake.seed({ cwd, title: '续聊用' });
    const size = fs.statSync(h.fake.sessions.get(id)!.file).size;
    const r = await h.send({ id, text: 'slow 续聊' });
    assert.equal(r.id, id);
    assert.equal(h.fake.calls.at(-1)!.startOff, size);
    assert.equal(h.fake.calls.at(-1)!.id, id);
    await h.req(`/api/session?id=${id}`);
    assert.equal(h.fake.reads.at(-1)!.cut, size);
    const s = await h.sse(`/api/stream?id=${id}`);
    h.fake.finish(id);
    await s.wait(isEnd);
    s.close();
  });
});

describe('排队、立即发送、停止', () => {
  let h: Harness;
  before(async () => { h = await startServer(); });
  after(() => h.close());

  it('跑着的时候再发：不带 queue 是 busy(409)，带 queue 进队列，跑完接着发（next → end）', async () => {
    const first = await h.send({ cwd, text: 'slow 第一条' });
    const id = String(first.id);
    const s = await h.sse(`/api/stream?id=${id}`);
    const busy = await h.req('/api/send', { body: { id, text: '第二条' } });
    assert.equal(busy.status, 409);
    assert.deepEqual(busy.json(), { error: 'busy' });
    const q = await h.send({ id, text: '排队一', queue: true, cid: 'q-1111' });
    assert.deepEqual(q, { id, queued: true });
    const q2 = await h.send({ id, text: '排队二', queue: true, cid: 'q-2222' });
    assert.equal(q2.queued, true);
    const qu = await s.wait((e) => e.k === 'qu' && (e.q as unknown[]).length === 2);
    assert.deepEqual((qu.q as { t: string }[]).map((x) => x.t), ['排队一', '排队二']);
    h.fake.finish(id);
    const next = await s.wait((e) => e.k === 'next');
    assert.deepEqual(next.pend, { t: '排队一\n\n排队二', im: [] });
    assert.equal(next.err, '');
    assert.equal(h.fake.calls.at(-1)!.text, '排队一\n\n排队二', '排队的合成一条发出去');
    await s.wait(isEnd);
    s.close();
  });

  it('这一轮刚结束时（查会话文件的空档）追加的消息：和排队的合成一条发出去', async () => {
    const id = String((await h.send({ cwd, text: 'slow 甲' })).id);
    await h.fake.up(id);
    const s = await h.sse(`/api/stream?id=${id}`);
    await h.send({ id, text: '乙', queue: true });
    h.fake.findDelay = 400;   // onRunClose 里查会话文件要等 0.4 秒
    h.fake.finish(id);
    await sleep(250);   // 进程已经退了（run.ended），next 还没发
    assert.deepEqual(await h.send({ id, text: '丙', queue: true }), { id, queued: true }, '空档里追加：进队列，不是 busy');
    h.fake.findDelay = 0;
    const n1 = await s.wait((e) => e.k === 'next');
    assert.equal((n1.pend as { t: string }).t, '乙\n\n丙');
    await s.wait(isEnd);
    s.close();
  });

  it('下一轮已经拆好队列、还没起进程的空档里追加的：挪给下一轮，那一轮完了接着发', async () => {
    const id = String((await h.send({ cwd, text: 'slow 子' })).id);
    await h.fake.up(id);
    const s = await h.sse(`/api/stream?id=${id}`);
    const png = (await h.req('/api/upload', { body: makePng(4, 4), headers: { 'content-type': 'image/png' } })).json<{ s: string }>();
    await h.send({ id, text: '丑', images: [png.s], queue: true });   // 带图：发出去前要先去仓库取图，这段是 await
    const orig = h.app.media.imageFile;
    h.app.media.imageFile = async (x) => { await sleep(400); return orig(x); };
    try {
      h.fake.finish(id);
      await sleep(250);
      assert.deepEqual(await h.send({ id, text: '寅', queue: true }), { id, queued: true });
      const n1 = await s.wait((e) => e.k === 'next');
      assert.equal((n1.pend as { t: string }).t, '丑');
    } finally { h.app.media.imageFile = orig; }
    await s.wait((e) => e.k === 'qu' && (e.q as { t: string }[]).some((x) => x.t === '寅'));
    const n2 = await s.wait((e) => e.k === 'next' && e !== s.events.find((y) => y.k === 'next'));
    assert.equal((n2.pend as { t: string }).t, '寅');
    await s.wait(isEnd);
    assert.deepEqual(h.fake.calls.slice(-2).map((c) => c.text), ['丑', '寅']);
    s.close();
  });

  it('stopAll（退出时）：在跑的进程收到 SIGINT，排队的作废，不会再起新进程', async () => {
    const id = String((await h.send({ cwd, text: 'slow 退出时' })).id);
    await h.send({ id, text: '不该发出去', queue: true });
    const n = h.fake.calls.length;
    const s = await h.sse(`/api/stream?id=${id}`);
    h.app.runs.stopAll();
    const end = await s.wait(isEnd);
    assert.equal(end.err, '');
    await sleep(100);
    assert.equal(h.fake.calls.length, n);
    s.close();
  });

  it('取消排队：unqueue 成功一次，再取消返回 ok:false', async () => {
    const id = String((await h.send({ cwd, text: 'slow 取消用' })).id);
    await h.send({ id, text: '要取消的', queue: true });
    const s = await h.sse(`/api/stream?id=${id}`);
    const run = s.events.find((e) => e.k === 'run') ?? await s.wait((e) => e.k === 'run');
    const qid = (run.queue as { qid: string }[])[0]!.qid;
    assert.deepEqual((await h.req('/api/unqueue', { body: { id, qid } })).json(), { ok: true });
    assert.deepEqual((await h.req('/api/unqueue', { body: { id, qid } })).json(), { ok: false });
    await s.wait((e) => e.k === 'qu' && (e.q as unknown[]).length === 0);
    h.fake.finish(id);
    await s.wait(isEnd);
    s.close();
  });

  it('立即发送：打断这一轮，排队的马上接着发', async () => {
    const id = String((await h.send({ cwd, text: 'slow 要被打断' })).id);
    const s = await h.sse(`/api/stream?id=${id}`);
    assert.deepEqual((await h.req('/api/now', { body: { id } })).json(), { ok: false }, '队列是空的：没有可立即发的');
    await h.send({ id, text: '插队的', queue: true });
    assert.deepEqual((await h.req('/api/now', { body: { id } })).json(), { ok: true });
    const next = await s.wait((e) => e.k === 'next');
    assert.equal(next.err, '', '是我们打断的，不算错误');
    assert.equal((next.pend as { t: string }).t, '插队的');
    await s.wait(isEnd);
    s.close();
  });

  it('停止：SIGINT 杀掉进程，队列作废，end 没有错误', async () => {
    const id = String((await h.send({ cwd, text: 'slow 要停' })).id);
    await h.send({ id, text: '会被丢掉', queue: true });
    const s = await h.sse(`/api/stream?id=${id}`);
    assert.deepEqual((await h.req('/api/stop', { body: { id } })).json(), { ok: true });
    const end = await s.wait(isEnd);
    assert.equal(end.err, '');
    assert.ok(!s.events.some((e) => e.k === 'next'), '停止不接着发排队的');
    assert.deepEqual((await h.req('/api/stop', { body: { id } })).json(), { ok: false }, '已经停了');
    s.close();
  });

  it('忽略 SIGINT 的进程：4 秒后升级到 SIGTERM', async () => {
    const id = String((await h.send({ cwd, text: 'stubborn 不听话' })).id);
    await h.fake.up(id);
    const s = await h.sse(`/api/stream?id=${id}`);
    const t0 = Date.now();
    await h.req('/api/stop', { body: { id } });
    await sleep(1000);
    assert.ok(!s.events.some(isEnd), '1 秒时还没死（SIGINT 被忽略了）');
    await s.wait(isEnd, 8000);
    const dt = Date.now() - t0;
    assert.ok(dt >= 3800 && dt < 8000, `约 4 秒后被 SIGTERM 杀掉，实际 ${dt}ms`);
    s.close();
  });
});

describe('cid 去重、失败、校验', () => {
  let h: Harness;
  before(async () => { h = await startServer(); });
  after(() => h.close());

  it('同一个 cid 重发：回上次的 id 并标 dup，不再起进程；同时来的两个也只起一个', async () => {
    const a = await h.send({ cwd, text: '去重', cid: 'dup-0001' });
    const n = h.fake.calls.length;
    const b = await h.send({ cwd, text: '去重', cid: 'dup-0001' });
    assert.deepEqual(b, { id: a.id, dup: true });
    assert.equal(h.fake.calls.length, n);
    const [x, y] = await Promise.all([h.send({ cwd, text: '并发去重', cid: 'dup-0002' }), h.send({ cwd, text: '并发去重', cid: 'dup-0002' })]);
    assert.equal(x.id, y.id);
    assert.equal(h.fake.calls.length, n + 1);
  });

  it('适配器的 ready 被拒：错误回给 /api/send，不登记会话', async () => {
    const before = Object.keys(h.app.state.data.mine).length;
    const r = await h.req('/api/send', { body: { cwd, text: 'fail-ready 一下', cid: 'fail-001' } });
    assert.equal(r.status, 500);
    assert.match(r.json<{ error: string }>().error, /起不来/);
    assert.equal(Object.keys(h.app.state.data.mine).length, before);
    // 失败的 cid 不记：同一条能重发
    const again = await h.req('/api/send', { body: { cwd, text: 'fail-ready 一下', cid: 'fail-001' } });
    assert.equal(again.status, 500);
  });

  it('进程在报出会话 id 之前就退出了：把它的错误回给 /api/send', async () => {
    const r = await h.req('/api/send', { body: { cwd, text: 'close-early' } });
    assert.equal(r.status, 500);
    assert.equal(r.json<{ error: string }>().error, '没有拿到会话 id');
  });

  it('id 晚到（像 Codex）：等它报出来再登记', async () => {
    const t0 = Date.now();
    const r = await h.send({ cwd, text: 'late-ready' });
    assert.ok(Date.now() - t0 >= 100);
    assert.match(String(r.id), UUID);
    assert.ok(h.app.state.data.mine[String(r.id)]);
    const s = await h.sse(`/api/stream?id=${r.id}`);
    await s.wait(isEnd);
    s.close();
  });

  it('close 比 ready 先到（进程已经退了，id 才报出来）：照样登记并收尾，不报错', async () => {
    const r = await h.send({ cwd, text: 'close-first' });
    assert.match(String(r.id), UUID);
    // 登记和收尾在同一刻完成：订阅得再晚也只看到 idle，会话里是完整的一轮
    const v = (await h.req(`/api/session?id=${r.id}`)).json<{ items: { r: string }[]; running?: boolean }>();
    assert.equal(v.running, undefined);
    assert.deepEqual(v.items.map((x) => x.r), ['u', 'a']);
    assert.equal(h.app.state.data.mine[String(r.id)]?.b, 'fake');
  });

  it('参数校验', async () => {
    const e = async (body: object) => { const r = await h.req('/api/send', { body }); return [r.status, r.json<{ error: string }>().error] as const; };
    assert.deepEqual(await e({ cwd, text: '' }), [400, 'empty']);
    assert.deepEqual(await e({ cwd, text: 'x', images: ['0'.repeat(40)] }), [400, '图片没传上去，重新选一下']);
    assert.deepEqual(await e({ cwd: 'relative/dir', text: 'x' }), [400, 'bad cwd']);
    assert.deepEqual(await e({ cwd: '/definitely/not/here', text: 'x' }), [400, 'no such dir']);
    assert.deepEqual(await e({ id: 'not-a-uuid', text: 'x' }), [400, 'bad id']);
    assert.deepEqual(await e({ id: '00000000-0000-4000-8000-000000000000', text: 'x' }), [404, '找不到这个会话']);
    assert.deepEqual(await e({ cwd, text: 'x', b: 'nope' }), [400, '没有这个后端：nope']);
  });

  it('model 只认后端表里的（或会话当前用的），ultra 只给 caps.ultra 的后端', async () => {
    await h.send({ cwd, text: 'm1', model: 'smart', effort: 'max', ultra: true });
    let c = h.fake.calls.at(-1)!;
    assert.equal(c.model, 'smart'); assert.equal(c.effort, 'max'); assert.equal(c.ultra, undefined, 'fake 没有 ultra 能力');
    await h.send({ cwd, text: 'm2', model: '--dangerously-skip', effort: 'nonsense' });
    c = h.fake.calls.at(-1)!;
    assert.equal(c.model, 'fast', '不在表里：用默认'); assert.equal(c.effort, 'high');
    // 会话现在用的模型就算不在表里也留着（旧会话）
    const id = h.fake.seed({ cwd, model: 'old-model' });
    await h.send({ id, text: 'm3', model: 'old-model' });
    assert.equal(h.fake.calls.at(-1)!.model, 'old-model');
  });
});

describe('多后端、额度', () => {
  let h: Harness;
  const dirs: string[] = [];
  before(async () => {
    const mk = (id: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `am-multi-${id}-`)); dirs.push(d); return d; };
    const a = createFake({ dir: mk('a'), id: 'alpha', name: 'Alpha', quota: true });
    const b = createFake({ dir: mk('b'), id: 'beta', name: 'Beta', ultra: true });
    h = await startServer({ adapters: [a, b] });
  });
  after(async () => { await h.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

  it('新会话缺省用第一个后端，b 指定第二个；ultra 只传给 caps.ultra 的', async () => {
    const [a, b] = h.app.adapters as unknown as FakeAdapter[];
    const r1 = await h.send({ cwd, text: '默认', ultra: true });
    assert.equal(h.app.state.data.mine[String(r1.id)]!.b, 'alpha');
    assert.equal(a!.calls.at(-1)!.ultra, undefined);
    const r2 = await h.send({ cwd, text: '指定', b: 'beta', ultra: true });
    assert.equal(h.app.state.data.mine[String(r2.id)]!.b, 'beta');
    assert.equal(b!.calls.at(-1)!.ultra, true);
    // 已有会话：后端按它自己的，请求里的 b 不起作用
    const sid = b!.seed({ cwd });
    await h.send({ id: sid, text: '续聊', b: 'alpha' });
    assert.equal(b!.calls.at(-1)!.id, sid);
    await sleep(100);
  });

  it('列表和页面启动信息里带每个后端的模型表', async () => {
    const l = (await h.req('/api/sessions')).json<{ backends: { id: string; models: string[][]; caps: { ultra: boolean } }[] }>();
    assert.deepEqual(l.backends.map((x) => x.id), ['alpha', 'beta']);
    assert.deepEqual(l.backends[0]!.models, [['fast', 'Fast'], ['smart', 'Smart']]);
    assert.equal(l.backends[1]!.caps.ultra, true);
  });

  it('额度：有 refreshQuota 才主动问；同时来的合并成一次；一分钟内不再问；没有的后端只回手上的', async () => {
    const [a, b] = h.app.adapters as unknown as FakeAdapter[];
    const g = await h.sse('/api/stream');
    const rs = await Promise.all([1, 2, 3].map(() => h.req('/api/quota?b=alpha')));
    assert.equal(a!.quotaCalls, 1);
    for (const r of rs) assert.equal(r.json<{ quota: { fh: { utilization: number } } }>().quota.fh.utilization, 0.5);
    const ev = await g.wait((e) => e.k === 'q');
    assert.equal(ev.b, 'alpha');
    await h.req('/api/quota?b=alpha');
    assert.equal(a!.quotaCalls, 1, '一分钟内不再问');
    assert.equal((await h.req('/api/quota?b=beta')).json<{ quota: unknown }>().quota, null);
    assert.equal(b!.quotaCalls, 0);
    assert.ok(h.app.state.data.quota.alpha, '存进 state.quota[后端]');
    g.close();
  });
});

describe('会话列表规则', () => {
  let h: Harness;
  before(async () => { h = await startServer(); });
  after(() => h.close());

  it('临时目录里的会话不列（自己建的、带组名的除外）；文件夹建议来自各后端；r:2 = 别的程序在写', async () => {
    // 临时目录规则会把测试用的 HOME（在 /var 或 /tmp 下）也藏掉，所以「真的在用的文件夹」拿仓库根目录来当
    const real = process.cwd();
    h.fake.seed({ cwd: '/tmp/scratch-xyz', title: '临时目录里的' });
    h.fake.seed({ cwd: '/private/var/folders/zz/t', title: '也是临时的' });
    h.fake.seed({ cwd: '/private/tmp/app-made', title: 'App 里建的', group: 'Desktop App' });
    const busy = h.fake.seed({ cwd: real, title: '电脑上在跑', mtimeMs: Date.now() });
    h.fake.seed({ cwd: real, title: '旧的', mtimeMs: Date.now() - 3600e3 });
    const mine = String((await h.send({ cwd: '/tmp', text: '网页新建的在 tmp' })).id);
    await sleep(150);
    type Item = { id: string; t: string; g: string; app?: number; r?: number; b: string; f?: string };
    const l = (await h.req('/api/sessions')).json<{ items: Item[]; folders: { cwd: string; l: string }[] }>();
    const titles = l.items.map((x) => x.t);
    assert.ok(!titles.includes('临时目录里的') && !titles.includes('也是临时的'));
    const app = l.items.find((x) => x.t === 'App 里建的');
    assert.ok(app && app.app === 1 && app.g === 'Desktop App' && app.f === 'app-made');
    assert.ok(l.items.some((x) => x.id === mine), '自己建的不受临时目录规则管');
    assert.equal(l.items.find((x) => x.id === busy)?.r, 2);
    assert.equal(l.items.find((x) => x.t === '旧的')?.r, undefined);
    assert.equal(l.items[0]!.b, 'fake');
    assert.equal(l.folders[0]!.cwd, HOME, '第一个永远是 home');
    assert.equal(l.folders[0]!.l, '~');
    assert.ok(l.folders.some((f) => f.cwd === real), '用过的文件夹进建议');
    assert.ok(!l.folders.some((f) => f.cwd !== HOME && f.cwd.startsWith('/tmp')));   // Linux 上测试用的 HOME 自己就在 /tmp 下
  });
});

describe('别的程序在写（busyElsewhere）', () => {
  let h: Harness;
  before(async () => { h = await startServer(); });
  after(() => h.close());

  it('别的程序刚写过会话文件：ext 有值、列表 r:2；我们自己这一轮写的不算', async () => {
    const id = h.fake.seed({ cwd: process.cwd(), mtimeMs: Date.now() - 2000 });   // 不能放 HOME：测试的 HOME 在临时目录里，会被列表藏掉
    const v = (await h.req(`/api/session?id=${id}`)).json<{ ext?: number }>();
    assert.ok(v.ext && Math.abs(v.ext - (Date.now() - 2000)) < 3000, 'ext = 文件修改时间');
    assert.equal((await h.req('/api/sessions')).json<{ items: { id: string; r?: number }[] }>().items.find((x) => x.id === id)?.r, 2);
    // 自己跑一轮：跑完文件是我们写的，不能被当成「电脑上在跑」
    const s = await h.sse(`/api/stream?id=${id}`);
    await h.send({ id, text: '自己跑一轮' });
    await s.wait(isEnd);
    s.close();
    const v2 = (await h.req(`/api/session?id=${id}`)).json<{ ext?: number; running?: boolean }>();
    assert.equal(v2.ext, undefined);
    assert.equal(v2.running, undefined);
  });
});
