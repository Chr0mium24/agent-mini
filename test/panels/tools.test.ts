// 面板工具：声明检查、状态存盘和恢复、最多 3 个、双线时 AI 不覆盖用户、存过的模板
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { HOME, makePng } from '../fakes/harness.ts';
import type { Harness } from '../fakes/harness.ts';
import { choiceItem, closeKeepData, cwd, liveSession, openArgs, opt, startPanels } from './helpers.ts';
import type { Live } from './helpers.ts';

interface Snap { panels: { id: string; kind: string; title: string; rev: number; items?: { id: string; fields: { id: string; value: unknown; options?: { id: string }[] }[] }[]; state: { values: Record<string, Record<string, unknown>>; done: Record<string, number>; focus: string; sent: number }; filed?: string; err?: string }[]; cur: string }
const snap = async (h: Harness, id: string) => (await h.req(`/api/panel?id=${id}`)).json<Snap>();
const save = (h: Harness, id: string, panels: object, extra: object = {}) => h.req('/api/panel/state', { body: { id, from: 'dev-a', panels, ...extra } });
const dirOf = (h: Harness, id: string) => path.join(h.dataDir, 'panels', `fake-${id}`);

describe('open_panel：声明检查', () => {
  let h: Harness, s: Live;
  before(async () => { h = await startPanels(); s = await liveSession(h); });
  after(async () => { await s.finish(); await h.close(); });

  const bad = async (args: unknown, re: RegExp) => {
    const r = await s.call('open_panel', args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.text, re);
  };
  it('各种写错都报人话，不开出半个面板', async () => {
    await bad({ ...openArgs('x'), id: undefined }, /没有 id/);
    await bad(openArgs('bad id'), /id 只能用/);
    await bad(openArgs('x', { title: '' }), /没有 title/);
    await bad(openArgs('x', { items: [] }), /是空的/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [] }] }), /没有 fields/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'knob' }] }] }), /不认识 knob/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'choice' }] }] }), /没有 options/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'choice', options: [opt('a'), opt('a')] }] }] }), /重复/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'table' }] }] }), /没有 columns/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'slider', min: 5, max: 1 }] }] }), /min 要小于 max/);
    await bad(openArgs('x', { items: [{ id: 'i', title: 't', fields: [{ id: 'f', type: 'images', options: [opt('a')] }] }] }), /没有 src/);
    await bad(openArgs('x', { items: [{ id: '__proto__', title: 't', fields: [{ id: 'f', type: 'toggle' }] }] }), /id 不合格/);
    await bad(openArgs('x', { items: [choiceItem('i'), choiceItem('i')] }), /重复的项 id/);
    const none = (await h.req(`/api/panel?id=${s.id}`)).json<Snap>();
    assert.deepEqual(none.panels, [], '一个面板都没开出来');
  });

  it('每种字段类型：默认值被规范成标准形状', async () => {
    const r = await s.call('open_panel', {
      id: 'all', title: '全', about: 'x', submit: '好', items: [{
        id: 'i', title: '一项', fields: [
          { id: 'c', type: 'choice', options: [opt('a'), opt('b')], value: 'zzz' },
          { id: 'cm', type: 'choice', multiple: true, options: [opt('a'), opt('b')], value: ['b', 'q', 'b'] },
          { id: 's', type: 'slider', min: 0, max: 10, value: 99 },
          { id: 't', type: 'toggle', value: 1 },
          { id: 'x', type: 'text', value: 5 },
          { id: 'o', type: 'order', options: [opt('a'), opt('b'), opt('c')], value: ['c', 'zz'] },
          { id: 'tb', type: 'table', columns: [{ id: 'n', type: 'text' }, { id: 'k', type: 'number' }], rows: [{ id: 'r1', n: 'x', k: 2, evil: 1 }] },
        ],
      }],
    });
    assert.equal(r.isError, false, r.text);
    const p = (await snap(h, s.id)).panels.find((x) => x.id === 'all')!;
    assert.deepEqual(p.state.values.i, {
      c: 'a', cm: ['b'], s: 10, t: true, x: '5', o: ['c', 'a', 'b'], tb: { rows: [{ id: 'r1', n: 'x', k: 2 }] },
    });
    assert.equal(p.state.focus, 'i');
    assert.equal((await s.call('close_panel', { panel: 'all' })).isError, false);
  });
});

describe('存盘、恢复、同步', () => {
  it('用户的选择自动存、重启后还在；规格和状态分两个文件；别的设备收到增量', async () => {
    const dataDir = fs.mkdtempSync(path.join(HOME, 'pdata-'));
    const h = await startPanels({ dataDir });
    let id = '';
    try {
      const s = await liveSession(h);
      id = s.id;
      assert.equal((await s.call('open_panel', openArgs('p1', { items: [choiceItem('i1'), choiceItem('i2')] }))).isError, false);
      const ev = await h.sse(`/api/stream?id=${id}`);
      const r = await save(h, id, { p1: { v: { i1: { f1: 'c' } }, done: { i1: 1 }, focus: 'i2' } }, { cur: 'p1' });
      assert.equal(r.status, 200);
      const d = await ev.wait((e) => e.k === 'pstatus');
      assert.deepEqual(d, { k: 'pstatus', id: 'p1', from: 'dev-a', v: { i1: { f1: 'c' } }, done: { i1: 1 }, focus: 'i2' });
      // 同样的再存一次：没有变化，不广播
      const n = ev.events.filter((e) => e.k === 'pstatus').length;
      await save(h, id, { p1: { v: { i1: { f1: 'c' } } } });
      await new Promise((ok) => setTimeout(ok, 80));
      assert.equal(ev.events.filter((e) => e.k === 'pstatus').length, n);
      ev.close();
      await h.app.panels.flush();
      const files = fs.readdirSync(dirOf(h, id)).sort();
      assert.deepEqual(files, ['index.json', 'p1.json', 'p1.state.json']);
      const spec = JSON.parse(fs.readFileSync(path.join(dirOf(h, id), 'p1.json'), 'utf8'));
      assert.equal(spec.kind, 'decl'); assert.equal(spec.state, undefined, '状态不进规格文件');
      assert.equal(JSON.parse(fs.readFileSync(path.join(dirOf(h, id), 'p1.state.json'), 'utf8')).values.i1.f1, 'c');
      assert.equal(fs.statSync(path.join(dirOf(h, id), 'p1.state.json')).mode & 0o077, 0, '只有自己读得到');
      await s.finish();
    } finally { await closeKeepData(h); }
    // 「重启」：同一个数据目录起一个新的，面板还在、选择还在
    const h2 = await startPanels({ dataDir });
    try {
      h2.fake.seed({ id, cwd, title: '旧会话' });
      h2.app.state.data.mine[id] = { b: 'fake', cwd, title: '旧', at: Date.now() };
      const p = (await snap(h2, id)).panels[0]!;
      assert.equal(p.id, 'p1');
      assert.deepEqual(p.state.values.i1, { f1: 'c' });
      assert.deepEqual(p.state.done, { i1: 1 });
      assert.equal(p.state.focus, 'i2');
      assert.equal((await snap(h2, id)).cur, 'p1');
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); await h2.close(); }
  });

  it('坏文件：丢掉那个面板，别的照常；状态里多出来的项被修掉', async () => {
    const dataDir = fs.mkdtempSync(path.join(HOME, 'pdata-'));
    const h = await startPanels({ dataDir });
    let id = '';
    try {
      const s = await liveSession(h);
      id = s.id;
      await s.call('open_panel', openArgs('good'));
      await s.call('open_panel', openArgs('broken'));
      await s.finish();
    } finally { await closeKeepData(h); }
    const dir = path.join(dataDir, 'panels', `fake-${id}`);
    fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
    fs.writeFileSync(path.join(dir, 'good.state.json'), JSON.stringify({ values: { i1: { f1: 'nope', ghost: 1 }, gone: { x: 1 } }, done: { gone: 1 }, focus: 'gone', sent: 1 }));
    const h2 = await startPanels({ dataDir });
    try {
      h2.fake.seed({ id, cwd }); h2.app.state.data.mine[id] = { b: 'fake', cwd, title: 'x', at: 1 };
      const sn = await snap(h2, id);
      assert.deepEqual(sn.panels.map((p) => p.id), ['good']);
      const st = sn.panels[0]!.state;
      assert.deepEqual(st.values, { i1: { f1: 'a' } }, '不在选项里的值回到第一个，没有的项和字段删掉');
      assert.deepEqual([st.done, st.focus, st.sent], [{}, 'i1', 1]);
    } finally { fs.rmSync(dataDir, { recursive: true, force: true }); await h2.close(); }
  });
});

describe('最多 3 个', () => {
  let h: Harness, s: Live;
  before(async () => { h = await startPanels(); s = await liveSession(h); });
  after(async () => { await s.finish(); await h.close(); });

  it('满了：没有已提交的就报错让 AI 先问用户；有已提交的就收掉最早的那个', async () => {
    for (const id of ['a', 'b', 'c']) assert.equal((await s.call('open_panel', openArgs(id))).isError, false);
    const full = await s.call('open_panel', openArgs('d'));
    assert.equal(full.isError, true);
    assert.match(full.text, /已经有 3 个面板了（a、b、c），都还没提交。先在对话里问用户关掉哪个/);
    // 同一个 id 重开不算新增
    assert.equal((await s.call('open_panel', openArgs('b', { title: '换了' }))).isError, false);
    // b 和 c 提交了：收掉「最早」已提交的 = b（按开的先后）
    const ev = await h.sse(`/api/stream?id=${s.id}`);
    for (const id of ['c', 'b']) assert.equal((await h.req('/api/panel/submit', { body: { id: s.id, panel: id, text: 'x', from: 'dev-a', cid: 'sub-' + id + '-x', queue: true } })).status, 200);
    assert.equal((await s.call('open_panel', openArgs('d'))).isError, false);
    const closed = await ev.wait((e) => e.k === 'pclose');
    assert.deepEqual(closed, { k: 'pclose', id: 'b' });
    assert.deepEqual((await snap(h, s.id)).panels.map((p) => p.id), ['a', 'c', 'd']);
    ev.close();
    assert.equal((await h.req('/api/panel/close', { body: { id: s.id, panel: 'a' } })).json<{ ok: boolean }>().ok, true);
    assert.equal((await s.call('open_panel', openArgs('e'))).isError, false);
    assert.deepEqual((await snap(h, s.id)).panels.map((p) => p.id), ['c', 'd', 'e']);
  });
});

describe('update_panel / update_html：双线', () => {
  let h: Harness, s: Live;
  before(async () => { h = await startPanels(); });
  after(() => h.close());
  beforeEach(async () => { s = await liveSession(h); });   // 每个用例一个新会话：互不占面板名额
  afterEach(() => s.finish());

  it('改声明：加删选项、改值、加删项；AI 想覆盖用户在这一轮动过的字段时不覆盖', async () => {
    await s.call('open_panel', openArgs('p', { items: [choiceItem('i1', 'f1'), { id: 'i2', title: '第二', fields: [{ id: 'n', type: 'slider', min: 0, max: 10, value: 3 }] }] }));
    const ev = await h.sse(`/api/stream?id=${s.id}`);
    // 用户先动了 i1.f1 → c
    await save(h, s.id, { p: { v: { i1: { f1: 'c' } } } });
    const r1 = await s.call('update_panel', { panel: 'p', ops: [
      { op: 'set_value', item: 'i1', field: 'f1', value: 'a' },
      { op: 'set_value', item: 'i2', value: 7 },
      { op: 'add_option', item: 'i1', option: opt('d', '新的') },
      { op: 'remove_option', item: 'i1', option_id: 'a' },
      { op: 'set_item_title', item: 'i2', value: '改名了' },
    ] });
    assert.equal(r1.isError, false, r1.text);
    assert.match(r1.text, /没有覆盖：项 i1/);
    const e = await ev.wait((x) => x.k === 'panel') as { panel: { items: { id: string; title: string; fields: { options?: { id: string }[] }[] }[]; state: Snap['panels'][0]['state'] }; added: string[][] };
    assert.deepEqual(e.added, [['i1', 'd']]);
    assert.deepEqual(e.panel.items[0]!.fields[0]!.options!.map((o) => o.id), ['b', 'c', 'd']);
    assert.equal(e.panel.items[1]!.title, '改名了');
    assert.deepEqual(e.panel.state.values, { i1: { f1: 'c' }, i2: { n: 7 } });
    // 删掉用户选着的那个选项：回到第一个
    await s.call('update_panel', { panel: 'p', ops: [{ op: 'remove_option', item: 'i1', option_id: 'c' }] });
    assert.equal((await snap(h, s.id)).panels[0]!.state.values.i1!.f1, 'b');
    // 加项、删项、不能删光、不认识的 op、没有的项
    assert.equal((await s.call('update_panel', { panel: 'p', ops: [{ op: 'add_item', new_item: choiceItem('i3') }, { op: 'remove_item', item: 'i2' }] })).isError, false);
    assert.deepEqual((await snap(h, s.id)).panels[0]!.items!.map((i) => i.id), ['i1', 'i3']);
    assert.match((await s.call('update_panel', { panel: 'p', ops: [{ op: 'remove_item', item: 'i1' }, { op: 'remove_item', item: 'i3' }] })).text, /不能删光/);
    assert.match((await s.call('update_panel', { panel: 'p', ops: [{ op: 'fly' }] })).text, /不认识的 op/);
    assert.match((await s.call('update_panel', { panel: 'p', ops: [{ op: 'set_value', item: 'nope', value: 1 }] })).text, /没有这一项/);
    assert.match((await s.call('update_panel', { panel: 'nope', ops: [] })).text, /没有面板 nope，现有：p/);
    // 出错的这次整个不生效（用的是副本）
    assert.deepEqual((await snap(h, s.id)).panels[0]!.items!.map((i) => i.id), ['i1', 'i3']);
    ev.close();
  });

  it('AI 改了面板，已提交的回到未提交；用户再动也回到未提交', async () => {
    await s.call('open_panel', openArgs('q'));
    await h.req('/api/panel/submit', { body: { id: s.id, panel: 'q', from: 'x', cid: 'sub-q-yyy', queue: true } });
    assert.equal((await snap(h, s.id)).panels.find((p) => p.id === 'q')!.state.sent, 1);
    await s.call('update_panel', { panel: 'q', ops: [{ op: 'set_item_title', item: 'i1', value: '再看看' }] });
    assert.equal((await snap(h, s.id)).panels.find((p) => p.id === 'q')!.state.sent, 0);
    await h.req('/api/panel/submit', { body: { id: s.id, panel: 'q', from: 'x', cid: 'sub-q-zzz', queue: true } });
    const ev = await h.sse(`/api/stream?id=${s.id}`);
    await save(h, s.id, { q: { v: { i1: { f1: 'a' } } } });
    assert.deepEqual(await ev.wait((e) => e.k === 'pstatus'), { k: 'pstatus', id: 'q', from: 'dev-a', v: { i1: { f1: 'a' } }, sent: 0 });
    ev.close();
  });

  it('表格：AI 只传要改的行；用户改的行按 id 合并；给 AI 的结果只报差别', async () => {
    await s.call('open_panel', { id: 't', title: '表', about: 'x', submit: '好', items: [{ id: 'i', title: '核对', fields: [{
      id: 'tb', type: 'table', columns: [{ id: 'n', label: '名' }, { id: 'k', type: 'number' }],
      rows: [{ id: 'r1', n: '甲', k: 1 }, { id: 'r2', n: '乙', k: 2, flag: ['k'] }],
    }] }] });
    // AI 只传要改的行：按 id 合并，没有的行追加
    await s.call('update_panel', { panel: 't', ops: [{ op: 'set_value', item: 'i', value: [{ id: 'r2', k: 22 }, { id: 'r9', n: '新行', k: 9 }] }] });
    const rows = (await snap(h, s.id)).panels[0]!.state.values.i!.tb as { rows: { id: string; k?: number }[] };
    assert.deepEqual(rows.rows.map((x) => x.id), ['r1', 'r2', 'r9']);
    assert.equal(rows.rows[1]!.k, 22);
    // 用户改、删、加；之后 AI 再想覆盖这个字段：不覆盖
    await save(h, s.id, { t: { v: { i: { tb: { rows: [{ id: 'r1', n: '甲甲', k: 1 }, { id: 'r2', n: '乙', k: 22, _del: true }, { id: 'r9', n: '新行', k: 9 }, { id: 'new1', n: '丙', k: 3 }] } } } } });
    const r = await s.call('read_panel', {});
    const out = JSON.parse(r.text) as Record<string, { 结果: { 项: { tb: { 改: unknown[]; 加: unknown[]; 删: string[] } }[] } }>;
    assert.deepEqual(out.t!.结果.项[0]!.tb, { 改: [{ id: 'r1', n: '甲甲' }], 加: [{ id: 'new1', n: '丙', k: 3 }], 删: ['r2'] });
    assert.match((await s.call('update_panel', { panel: 't', ops: [{ op: 'set_value', item: 'i', value: [{ id: 'r1', k: 5 }] }] })).text, /没有覆盖/);
  });

  it('HTML 面板：edits 要恰好一处；values 送进去不重载；改源码才重载；用户填的留着', async () => {
    const html = '<h2>调一下</h2><label>音量 <input type=range name=vol></label><input name=title>';
    assert.match((await s.call('open_html', { id: 'h', title: '调', about: 'x', submit: '好', html: '', data: {} })).text, /html 是空的/);
    assert.equal((await s.call('open_html', { id: 'h', title: '调', about: 'x', submit: '好', html, data: { vol: 3 } })).isError, false);
    const ev = await h.sse(`/api/stream?id=${s.id}`);
    await save(h, s.id, { h: { values: { vol: 5, title: '你好' } } });
    const pv = (await snap(h, s.id)).panels.find((p) => p.id === 'h')!;
    assert.equal(pv.kind, 'html'); assert.equal(pv.items, undefined);
    assert.ok(!JSON.stringify(pv).includes('调一下'), '页面快照里不带源码');
    assert.deepEqual(pv.state.values, { vol: 5, title: '你好' });
    const rev0 = pv.rev;
    // 不重载：只送值（用户动过 vol，所以 vol 不覆盖）
    const r = await s.call('update_html', { panel: 'h', values: { vol: 9, extra: 1 }, data: { vol: 4 } });
    assert.match(r.text, /没有覆盖：vol/);
    const e = await ev.wait((x) => x.k === 'panel' && !!x.live) as { live: { values: object; data: object }; panel: { rev: number } };
    assert.deepEqual(e.live, { values: { extra: 1 }, data: { vol: 4 } });
    assert.equal(e.panel.rev, rev0);
    // 源码里有 0 次 / 2 次都不行
    assert.match((await s.call('update_html', { panel: 'h', edits: [{ old: '不存在', new: 'x' }] })).text, /出现了 0 次/);
    assert.match((await s.call('update_html', { panel: 'h', edits: [{ old: '<input', new: '<input ' }] })).text, /出现了 2 次/);
    // 改源码：rev 加一（页面重载 iframe），用户填的留着
    assert.equal((await s.call('update_html', { panel: 'h', edits: [{ old: '调一下', new: '调好了' }] })).isError, false);
    const after = (await snap(h, s.id)).panels.find((p) => p.id === 'h')!;
    assert.ok(after.rev > rev0);
    assert.equal(after.state.values.title, '你好');
    assert.match((await s.call('read_panel', { source: 'h' })).text, /调好了/);
    assert.match((await s.call('update_panel', { panel: 'h', ops: [] })).text, /是 HTML 面板，用 update_html/);
    ev.close();
  });

  it('脚本报错：存下来，read_panel 带给 AI', async () => {
    await s.call('open_html', { id: 'h', title: '调', about: 'x', submit: '好', html: '<p>x</p>', data: {} });
    await save(h, s.id, { h: { err: 'ReferenceError: x is not defined（源码第 3 行）' } });
    assert.match((await s.call('read_panel', {})).text, /脚本报错.*ReferenceError/);
    assert.match((await s.call('read_panel', { source: 'h' })).text, /脚本报错/);
    assert.equal((await snap(h, s.id)).panels[0]!.err, 'ReferenceError: x is not defined（源码第 3 行）');
  });
});

describe('存过的模板', () => {
  let h: Harness, s: Live;
  before(async () => { h = await startPanels(); s = await liveSession(h); });
  after(async () => { await s.finish(); await h.close(); });

  it('提交就存档；结构一样的只记次数；open_saved / read_saved；不存结果', async () => {
    assert.deepEqual(JSON.parse((await s.call('read_saved', {})).text), []);
    await s.call('open_panel', openArgs('p', { title: '挑一个', about: '挑颜色' }));
    await h.req('/api/panel/state', { body: { id: s.id, from: 'x', panels: { p: { v: { i1: { f1: 'c' } } } } } });
    const sub = (await h.req('/api/panel/submit', { body: { id: s.id, panel: 'p', from: 'x', cid: 'sub-1-aaaa', queue: true } })).json<{ name: string; text: string }>();
    assert.equal(sub.name, '挑一个');
    const list = JSON.parse((await s.call('read_saved', {})).text) as { name: string; 用过: number; about: string }[];
    assert.deepEqual(list.map((x) => [x.name, x.用过, x.about]), [['挑一个', 1, '挑颜色']]);
    const dir = path.join(h.dataDir, 'panels', '_saved', '挑一个');
    await h.app.panels.flush();
    assert.ok(fs.existsSync(path.join(dir, 'panel.json')));
    assert.ok(!fs.readdirSync(dir).some((f) => /result/.test(f)));
    assert.ok(!fs.readFileSync(path.join(dir, 'panel.json'), 'utf8').includes('"sent"'), '模板里只有界面，没有用户的选择');
    const one = JSON.parse((await s.call('read_saved', { name: '挑一个' })).text) as { kind: string; items: { id: string }[] };
    assert.equal(one.kind, 'decl'); assert.equal(one.items[0]!.id, 'i1');
    // 用它再开一个，换一组选项
    const o = await s.call('open_saved', { name: '挑一个', id: 'again', items: [choiceItem('z', 'f')] });
    assert.equal(o.isError, false, o.text);
    const snap1 = await snap(h, s.id);
    assert.equal(snap1.panels.find((p) => p.id === 'again')!.title, '挑一个');
    // 同样结构再提交：还是同一个模板，次数 +1
    await h.req('/api/panel/submit', { body: { id: s.id, panel: 'again', from: 'x', cid: 'sub-2-bbbb', queue: true } });
    const list2 = JSON.parse((await s.call('read_saved', {})).text) as { name: string; 用过: number }[];
    assert.deepEqual(list2.map((x) => [x.name, x.用过]), [['挑一个', 2]]);
    // 再提交同一个面板（用户改了又交）不加次数
    await h.req('/api/panel/state', { body: { id: s.id, from: 'x', panels: { again: { v: { z: { f: 'c' } } } } } });
    await h.req('/api/panel/submit', { body: { id: s.id, panel: 'again', from: 'x', cid: 'sub-3-cccc', queue: true } });
    assert.equal((JSON.parse((await s.call('read_saved', {})).text) as { 用过: number }[])[0]!.用过, 2);
  });

  it('HTML 模板：存 html 和 data；open_saved 换 data、小改用 edits', async () => {
    const html = '<h2>标题</h2><input name=a>';
    await s.call('open_html', { id: 'hp', title: '小工具', about: '填一下', submit: '好', html, data: { a: '默认', n: 1 } });
    await h.req('/api/panel/submit', { body: { id: s.id, panel: 'hp', from: 'x', cid: 'sub-4-dddd', queue: true } });
    const one = JSON.parse((await s.call('read_saved', { name: '小工具' })).text) as { html: string; data: { a: string } };
    assert.equal(one.html, html); assert.equal(one.data.a, '默认');
    const r = await s.call('open_saved', { name: '小工具', id: 'hp2', data: { a: '换一个' }, edits: [{ old: '标题', new: '新标题' }] });
    assert.equal(r.isError, false, r.text);
    const sn = (await snap(h, s.id)).panels.find((p) => p.id === 'hp2')!;
    assert.deepEqual(sn.kind, 'html');
    assert.match((await s.call('read_panel', { source: 'hp2' })).text, /新标题.*换一个|换一个.*新标题/s);
  });

  it('名字不能穿越目录；没有的模板报人话', async () => {
    for (const name of ['../x', '..', '.hidden', 'a/b', '/etc', '']) {
      const r = await s.call('open_saved', { name, id: 'zz' });
      assert.equal(r.isError, true, name);
      assert.match(r.text, /没有存过/);
    }
    assert.match((await s.call('read_saved', { name: '../../auth' })).text, /没有存过/);
  });
});

describe('面板里的图片：只认本会话工作目录下、文件端口肯给的', () => {
  let h: Harness, s: Live;
  const png = makePng(2, 2);
  before(async () => {
    h = await startPanels(); s = await liveSession(h);
    fs.writeFileSync(`${cwd}/ok.png`, png);
    fs.mkdirSync(`${cwd}/sub`, { recursive: true });
    fs.writeFileSync(`${cwd}/sub/in.png`, png);
    fs.mkdirSync(`${HOME}/other`, { recursive: true });
    fs.writeFileSync(`${HOME}/other/out.png`, png);   // 在 home 里（文件端口肯给），但不在这个会话的目录里
    fs.mkdirSync(`${cwd}/.hid`, { recursive: true });
    fs.writeFileSync(`${cwd}/.hid/h.png`, png);
    fs.writeFileSync(`${cwd}/note.txt`, 'hi');
    fs.symlinkSync(`${HOME}/other/out.png`, `${cwd}/link.png`);
  });
  after(async () => { await s.finish(); await h.close(); });

  const withImg = (src: string) => openArgs('im', { items: [{ id: 'i', title: '图', fields: [{ id: 'f', type: 'images', options: [{ id: 'a', src }, { id: 'b', src: 'ok.png' }] }] }] });
  it('工具里：相对路径、绝对路径在目录里都行；目录外、隐藏目录、符号链接、网址、非图片都拒绝', async () => {
    assert.equal((await s.call('open_panel', withImg('ok.png'))).isError, false);
    assert.equal((await s.call('open_panel', withImg(`${cwd}/sub/in.png`))).isError, false);
    for (const [src, re] of [
      [`${HOME}/other/out.png`, /不在本会话的工作目录里/], ['../other/out.png', /不在本会话的工作目录里/], ['link.png', /不在本会话的工作目录里/],
      ['.hid/h.png', /不在本会话的工作目录里/], ['nope.png', /没有这个文件/], ['note.txt', /只能放图片/], ['http://evil.example/x.png', /不能用网址/],
      ['data:image/png;base64,AAAA', /不能用网址/], ['/etc/hosts', /不在本会话的工作目录里/],
    ] as [string, RegExp][]) {
      const r = await s.call('open_panel', withImg(src));
      assert.equal(r.isError, true, src);
      assert.match(r.text, re, src);
    }
  });

  it('取图片的接口：同样的规则，只给图片，沙箱头；没登录 401', async () => {
    const get = (p: string, cookie = true) => h.req(`/api/panel/file?id=${s.id}&p=${encodeURIComponent(p)}`, { cookie });
    const ok = await get('ok.png');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-type'], 'image/png');
    assert.equal(ok.headers['content-security-policy'], 'sandbox');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(ok.body, png);
    assert.equal((await get(`${cwd}/sub/in.png`)).status, 200);
    for (const p of [`${HOME}/other/out.png`, '../other/out.png', 'link.png', '.hid/h.png', 'note.txt', 'nope.png', 'http://x/y.png', '', '/etc/hosts']) assert.equal((await get(p)).status, 404, p);
    assert.equal((await get('ok.png', false)).status, 401);
    assert.equal((await h.req('/api/panel/file?id=00000000-0000-4000-8000-000000000000&p=ok.png')).status, 404, '没有这个会话');
    assert.equal((await h.req('/api/panel/file?id=bad&p=ok.png')).status, 400);
  });

  it('update_panel 加进来的新图也要过检查；原来就有的不重查', async () => {
    const r = await s.call('update_panel', { panel: 'im', ops: [{ op: 'add_option', item: 'i', option: { id: 'c', src: `${HOME}/other/out.png` } }] });
    assert.equal(r.isError, true);
    assert.equal((await s.call('update_panel', { panel: 'im', ops: [{ op: 'add_option', item: 'i', option: { id: 'c', src: 'sub/in.png' } }] })).isError, false);
  });
});
