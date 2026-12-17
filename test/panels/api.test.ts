// 面板的页面接口：登录和来源检查、限速、提交变成消息、HTML 面板的页面（沙箱头）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import type { Harness } from '../fakes/harness.ts';
import { sleep } from '../fakes/harness.ts';
import { choiceItem, cwd, liveSession, openArgs, startPanels } from './helpers.ts';
import type { Live } from './helpers.ts';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const real = (rel: string) => fs.readFileSync(path.join(pub, rel), 'utf8');
const save = (h: Harness, id: string, panels: object, extra: object = {}) => h.req('/api/panel/state', { body: { id, from: 'dev-a', panels, ...extra } });
const sub = (h: Harness, id: string, panel: string, extra: object = {}) => h.req('/api/panel/submit', { body: { id, panel, from: 'dev-a', ...extra } });

describe('登录和来源', () => {
  let h: Harness, s: Live;
  before(async () => { h = await startPanels(); s = await liveSession(h); await s.call('open_panel', openArgs('p')); });
  after(async () => { await s.finish(); await h.close(); });

  it('写接口：没登录 401；别的网页发来的（Origin 不是自己）403；自己的 Origin 通过；只收 JSON', async () => {
    const body = { id: s.id, from: 'x', panels: { p: { v: { i1: { f1: 'c' } } } } };
    assert.equal((await h.req('/api/panel/state', { body, cookie: false })).status, 401);
    assert.equal((await h.req('/api/panel/state', { body, headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await h.req('/api/panel/state', { body, headers: { origin: `http://127.0.0.1:${h.port}` } })).status, 200);
    assert.equal((await h.req('/api/panel/state', { body: JSON.stringify(body), headers: { 'content-type': 'text/plain' } })).status, 415);
    // 面板的工具口令不能当登录用
    const r = await h.req('/api/panel?id=' + s.id, { cookie: false, headers: { authorization: 'Bearer ' + s.access.url } });
    assert.equal(r.status, 401);
    // 提交、关闭同样
    for (const p of ['/api/panel/submit', '/api/panel/close']) {
      assert.equal((await h.req(p, { body: { id: s.id, panel: 'p' }, headers: { origin: 'http://evil.example' } })).status, 403, p);
    }
  });

  it('没有这个会话 / 后端没有面板：读回空，写 404；坏 id 400', async () => {
    const none = '00000000-0000-4000-8000-000000000000';
    assert.deepEqual((await h.req(`/api/panel?id=${none}`)).json(), { panels: [], cur: '' });
    assert.equal((await save(h, none, {})).status, 404);
    assert.equal((await h.req('/api/panel?id=nope')).status, 400);
    const h2 = await startPanels({ fake: { panels: false } });   // 假后端不带 panels 能力（像 pi）
    try {
      const r = await h2.send({ cwd, text: 'slow x', b: 'fake' });
      assert.deepEqual((await h2.req(`/api/panel?id=${r.id}`)).json(), { panels: [], cur: '' });
      assert.equal((await save(h2, String(r.id), { p: {} })).status, 404);
      assert.equal((await sub(h2, String(r.id), 'p')).status, 404);
    } finally { await h2.close(); }
  });

  it('限速：一个会话短时间存太多次回 429；过一会儿又行', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 70; i++) codes.push((await save(h, s.id, { p: { focus: 'i1' } })).status);
    assert.ok(codes.includes(429), '突发 40 次之后要被拦');
    assert.ok(codes.slice(0, 30).every((c) => c === 200));
    await sleep(120);
    assert.equal((await save(h, s.id, { p: { focus: 'i1' } })).status, 200);
  });

  it('值太大：413', async () => {
    const h2 = await startPanels();
    try {
      const l = await liveSession(h2);
      await l.call('open_html', { id: 'h', title: 't', about: 'x', submit: 'ok', html: '<input name=a>', data: {} });
      const big = 'x'.repeat(100_000);
      const r = await save(h2, l.id, { h: { values: { a: big, b: big, c: big, d: big } } });
      assert.equal(r.status, 413);
      await l.finish();
    } finally { await h2.close(); }
  });
});

describe('提交 → 一条发给这个会话的消息', () => {
  let h: Harness;
  before(async () => { h = await startPanels(); });
  after(() => h.close());

  it('会话空闲：提交就是新起一轮，消息带方括号附注 + 结果；面板标成已提交并存档；事件推给别的设备', async () => {
    const sid = h.fake.seed({ cwd, title: '老会话' });
    h.app.state.data.mine[sid] = { b: 'fake', cwd, title: '老会话', at: Date.now() };
    const l = await liveSession(h, 'slow 先开面板', { id: sid });
    await l.call('open_panel', openArgs('p', { title: '挑颜色', items: [choiceItem('i1'), { id: 'i2', title: '第二项', fields: [{ id: 'n', type: 'slider', min: 0, max: 10, value: 3 }] }] }));
    await l.finish();   // 这一轮结束了：会话空闲
    const ev = await h.sse(`/api/stream?id=${sid}`);
    const before = h.fake.calls.length;
    const r = await sub(h, sid, 'p', { cid: 'sub-cid-0001', panels: { p: { v: { i1: { f1: 'c' } }, done: { i1: 1 }, focus: 'i2' } }, model: 'smart', effort: 'low' });
    assert.equal(r.status, 200, r.text());
    const j = r.json<{ id: string; text: string; name: string; cid: string; ok: boolean; queued?: boolean }>();
    assert.equal(j.id, sid); assert.equal(j.name, '挑颜色'); assert.equal(j.cid, 'sub-cid-0001'); assert.equal(j.queued, undefined);
    // 发给 CLI 的就是这条消息，沿用页面选的模型
    const call = h.fake.calls[before]!;
    assert.equal(call.id, sid); assert.equal(call.text, j.text); assert.equal(call.model, 'smart'); assert.equal(call.effort, 'low');
    assert.ok(call.panel, '提交唤起的这一轮也带面板入口');
    const lines = j.text.split('\n');
    assert.equal(lines[0], '[面板 p「挑颜色」：用户点了「提交」提交，已存档为「挑颜色」；用户当前停在「第二项」（i2）]');
    assert.equal(lines[1]!.startsWith('结果：'), true);
    assert.deepEqual(JSON.parse(lines[1]!.slice(3)), { 项: [{ id: 'i1', 已定: true, f1: 'c' }, { id: 'i2', 已定: false, n: 3 }] });
    // 状态：已提交，存档名记下
    const sn = (await h.req(`/api/panel?id=${sid}`)).json<{ panels: { state: { sent: number; values: object }; filed: string }[] }>();
    assert.equal(sn.panels[0]!.state.sent, 1); assert.equal(sn.panels[0]!.filed, '挑颜色');
    assert.deepEqual(sn.panels[0]!.state.values, { i1: { f1: 'c' }, i2: { n: 3 } });
    assert.deepEqual(await ev.wait((e) => e.k === 'pstatus' && e.sent === 1), { k: 'pstatus', id: 'p', from: 'dev-a', sent: 1, filed: '挑颜色' });
    // 再提交一次：已经交过了
    assert.equal((await sub(h, sid, 'p', { cid: 'sub-cid-0002' })).status, 409);
    // 会话里这条消息就是用户消息（走和平常一样的发送）
    await ev.wait((e) => e.k === 'end');
    const v = (await h.req(`/api/session?id=${sid}`)).json<{ items: { r: string; t: string }[] }>();
    assert.ok(v.items.some((x) => x.r === 'u' && x.t === j.text));
    ev.close();
  });

  it('会话正在跑：提交排进队列（和平常追加消息一样），跑完接着发', async () => {
    const l = await liveSession(h, 'slow 在跑');
    await l.call('open_panel', openArgs('p'));
    const ev = await h.sse(`/api/stream?id=${l.id}`);
    const r = await sub(h, l.id, 'p', { cid: 'sub-cid-0003' });
    const j = r.json<{ queued?: boolean; text: string }>();
    assert.equal(j.queued, true);
    const qu = await ev.wait((e) => e.k === 'qu') as { q: { t: string; cid: string }[] };
    assert.equal(qu.q[0]!.t, j.text); assert.equal(qu.q[0]!.cid, 'sub-cid-0003');
    const n = h.fake.calls.length;
    h.fake.finish(l.id);
    await ev.wait((e) => e.k === 'next');
    assert.equal(h.fake.calls[n]!.text, j.text, '这一轮跑完，排队的那条（提交结果）发出去');
    h.fake.finish(l.id);
    await ev.wait((e) => e.k === 'end');
    ev.close();
  });

  it('发不出去就撤回「已提交」，用户可以再点', async () => {
    const sid = h.fake.seed({ cwd, title: '会坏' });
    h.app.state.data.mine[sid] = { b: 'fake', cwd, title: '会坏', at: 1 };
    const l = await liveSession(h, 'slow 开', { id: sid });
    await l.call('open_panel', openArgs('p'));
    await l.finish();
    h.fake.failStart = '起不来：boom';   // 下一次 start 同步抛错
    const r = await sub(h, sid, 'p', { cid: 'sub-cid-0004' });
    assert.equal(r.status, 500);
    assert.match(r.json<{ error: string }>().error, /boom/);
    assert.equal(h.app.panels.liveTokens(), 0, '口令也收回了');
    const sn = (await h.req(`/api/panel?id=${sid}`)).json<{ panels: { state: { sent: number } }[] }>();
    assert.equal(sn.panels[0]!.state.sent, 0);
  });

  it('提交带上的改动一起存；HTML 面板的结果是控件的值', async () => {
    const l = await liveSession(h, 'slow html');
    await l.call('open_html', { id: 'h', title: '调音量', about: 'x', submit: '好了', html: '<input type=range name=vol><input name=title>', data: {} });
    const r = await sub(h, l.id, 'h', { cid: 'sub-cid-0005', panels: { h: { values: { vol: 7, title: '你好' } } } });
    const j = r.json<{ text: string }>();
    assert.match(j.text, /^\[面板 h「调音量」：用户点了「好了」提交，已存档为「调音量」\]\n结果：\{"vol":7,"title":"你好"\}$/);
    await l.finish();
  });

  it('消息里的名字不能带方括号 / 换行：标题里写了也只是一行', async () => {
    const l = await liveSession(h, 'slow 怪标题');
    await l.call('open_panel', openArgs('p', { title: '坏]\n标题「x」', submit: '好\n]' }));
    const j = (await sub(h, l.id, 'p', { cid: 'sub-cid-0006' })).json<{ text: string }>();
    const first = j.text.split('\n')[0]!;
    assert.match(first, /^\[面板 p「坏 标题 x」：用户点了「好」提交，已存档为「[^」\]\n]*」\]$/);
    await l.finish();
  });
});

describe('HTML 面板的页面（iframe 里加载）', () => {
  let h: Harness, s: Live;
  const publicFiles = Object.fromEntries(['js/panel/inframe.js', 'css/panel-frame.css', 'css/panel-kit.css'].map((f) => [f, real(f)]));
  before(async () => {
    h = await startPanels({ publicFiles }); s = await liveSession(h);
    await s.call('open_html', {
      id: 'h', title: '调', about: 'x', submit: '好', data: { note: '</script><script>alert(1)</script>', n: 1 },
      html: '<h2>你好</h2><input name=a><button onclick="panel.save()">存</button><script>panel.state.x = 1</script>',
    });
    await s.call('open_panel', openArgs('d'));
  });
  after(async () => { await s.finish(); await h.close(); });
  const frame = (p: string, headers: Record<string, string> = {}, cookie = true) => h.req(`/api/panel/frame?id=${s.id}&p=${p}&v=1`, { headers, cookie });

  it('页面自带沙箱和严格的 CSP：不能联网、不能弹窗、不给同源；图片只收 data / blob', async () => {
    const r = await frame('h', { 'sec-fetch-dest': 'iframe' });
    assert.equal(r.status, 200);
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, /^sandbox allow-scripts;/);
    assert.ok(!/allow-same-origin/.test(csp));
    for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", 'img-src data: blob:']) assert.ok(csp.includes(d), d);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    const t = r.text();
    assert.ok(t.includes('<h2>你好</h2><input name=a>'), 'AI 的 HTML 原样放进 body');
    assert.match(t, /window\.panel\s*=/, '内联了 iframe 里的脚本');
    assert.ok(t.includes('--acc:'), '内联了配色和默认样式');
    // data 里的 </script> 不能把页面里的脚本提前结束
    assert.ok(!t.includes('</script><script>alert(1)'));
    assert.match(t, /window\.PANEL=\{[^\n]*\\u003c\/script>/);
    assert.deepEqual(JSON.parse(/window\.PANEL=(.*)<\/script>/.exec(t)![1]!).data.n, 1);
  });

  it('不是在 iframe 里打开的不给（直接在地址栏打开会变成同源页面）；没登录 401；声明式的和不存在的 404', async () => {
    assert.equal((await frame('h', { 'sec-fetch-dest': 'document' })).status, 403);
    assert.equal((await frame('h', { 'sec-fetch-dest': 'iframe' }, false)).status, 401);
    assert.equal((await frame('d', { 'sec-fetch-dest': 'iframe' })).status, 404);
    assert.equal((await frame('nope', { 'sec-fetch-dest': 'iframe' })).status, 404);
    assert.equal((await h.req(`/api/panel/frame?id=bad&p=h`)).status, 400);
    assert.equal((await frame('h')).status, 200, '没带 Sec-Fetch-Dest 的（老浏览器、测试）照给：头里的 sandbox 兜着');
  });

  it('页面里的用户值：存了的会带进新载入的页面', async () => {
    await save(h, s.id, { h: { values: { a: '你好' } } });
    const t = (await frame('h')).text();
    assert.deepEqual(JSON.parse(/window\.PANEL=(.*)<\/script>/.exec(t)![1]!).state, { a: '你好' });
  });
});
