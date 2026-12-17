// 字段类型表：每种类型服务器这头（fields.ts）和页面那头（public/js/panel/fields/）都有；各自的规范化和给 AI 的结果
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { KINDS, digest, fitState, freshState, kindOf, parseField, parseItem, parseItems } from '../../src/panels/fields.ts';
import { TOOLS } from '../../src/panels/schema.ts';
import type { PanelRec } from '../../src/panels/types.ts';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'js', 'panel', 'fields');
const opt = (id: string) => ({ id });

describe('字段类型登记', () => {
  it('服务器登记的每种类型，页面那头也登记了（registerField）；反过来也是', () => {
    const client = new Set<string>();
    for (const f of fs.readdirSync(pub)) for (const m of fs.readFileSync(path.join(pub, f), 'utf8').matchAll(/registerField\(\s*'(\w+)'/g)) client.add(m[1]!);
    for (const t of fs.readdirSync(pub).flatMap((f) => [...fs.readFileSync(path.join(pub, f), 'utf8').matchAll(/for \(const t of \[([^\]]+)\]\) registerField/g)])) for (const x of t[1]!.matchAll(/'(\w+)'/g)) client.add(x[1]!);
    assert.deepEqual([...client].sort(), Object.keys(KINDS).sort());
  });

  it('工具说明里列出的类型 = 登记的类型；不含依赖音视频的 takes / curve', () => {
    const open = TOOLS.find((t) => t.name === 'open_panel')!;
    const field = ((((open.inputSchema.properties as Record<string, { items: { properties: { fields: { items: { properties: { type: { enum: string[] } } } } } } }>).items).items.properties.fields.items.properties.type));
    assert.deepEqual([...field.enum].sort(), Object.keys(KINDS).sort());
    assert.deepEqual(Object.keys(KINDS).sort(), ['choice', 'images', 'order', 'region', 'slider', 'table', 'text', 'toggle']);
    assert.throws(() => parseField({ id: 'f', type: 'takes', options: [opt('a')] }, 'x'), /不认识 takes/);
    assert.throws(() => parseField({ id: 'f', type: 'curve' }, 'x'), /不认识 curve/);
  });
});

describe('norm / merge / brief', () => {
  const f = (o: Record<string, unknown>) => parseField({ id: 'f', ...o }, 'x');
  it('choice：单选落在选项里，多选去重去陌生；换选项后旧值自动修正', () => {
    const single = f({ type: 'choice', options: [opt('a'), opt('b')] });
    assert.equal(kindOf(single).norm(single, undefined), 'a');
    assert.equal(kindOf(single).norm(single, 'b'), 'b');
    assert.equal(kindOf(single).norm(single, 2), 'a');
    const multi = f({ type: 'choice', multiple: true, max: 2, options: [opt('a'), opt('b'), opt('c')] });
    assert.deepEqual(kindOf(multi).norm(multi, ['c', 'x', 'c', 'a', 'b']), ['c', 'a']);
    assert.deepEqual(kindOf(multi).brief(multi, ['a']), ['a']);
    const colored = f({ type: 'choice', options: [{ id: 'r', color: '#f00' }] });
    assert.deepEqual(kindOf(colored).brief(colored, 'r'), { 选: 'r', color: '#f00' });
  });
  it('choice 的色值只认 #十六进制和英文颜色名', () => {
    assert.equal(f({ type: 'choice', options: [{ id: 'a', color: 'url(javascript:x)' }] }).options![0]!.color, undefined);
    assert.equal(f({ type: 'choice', options: [{ id: 'a', color: 'red' }] }).options![0]!.color, 'red');
  });
  it('slider / toggle / text', () => {
    const s = f({ type: 'slider', min: 1, max: 5, value: 100 });
    assert.equal(s.value, 5);
    assert.equal(kindOf(s).norm(s, 'abc'), 1);
    assert.equal(kindOf(f({ type: 'toggle' })).norm(f({ type: 'toggle' }), 'x'), true);
    const t = f({ type: 'text', value: 'x'.repeat(9000) });
    assert.equal((t.value as string).length, 5000);
  });
  it('order：缺的补在后面，多的去掉', () => {
    const o = f({ type: 'order', options: [opt('a'), opt('b'), opt('c')], value: ['c', 'q', 'c'] });
    assert.deepEqual(o.value, ['c', 'a', 'b']);
  });
  it('region：框的数字收成数字、超过 max 的截掉、说明限长', () => {
    const r = f({ type: 'region', src: 'a.png', max: 2 });
    const v = kindOf(r).norm(r, { size: [100, 50], boxes: [{ x: 1, y: 2, w: 3, h: 4, note: 'n'.repeat(500) }, { x: 'a', y: 1, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1 }] }) as { size: number[]; boxes: { x: number; note?: string }[] };
    assert.deepEqual(v.size, [100, 50]);
    assert.equal(v.boxes.length, 2);
    assert.equal(v.boxes[1]!.x, 0);
    assert.equal(v.boxes[0]!.note!.length, 200);
    assert.throws(() => parseField({ id: 'r', type: 'region' }, 'x'), /要有 src/);
  });
  it('table：只留声明里的列，用户删的行带 _del，brief 只报差别', () => {
    const t = f({ type: 'table', columns: [{ id: 'a' }, { id: 'b', type: 'number' }], rows: [{ id: '1', a: 'x', b: 1, zzz: 9 }, { id: '2', a: 'y', b: 2 }] });
    const v = kindOf(t).norm(t, { rows: [{ id: '1', a: 'x2', b: 1, evil: 1 }, { id: '2', _del: true }, { id: 'n', a: 'new' }] });
    assert.deepEqual(v, { rows: [{ id: '1', a: 'x2', b: 1 }, { id: '2', _del: true }, { id: 'n', a: 'new' }] });
    assert.deepEqual(kindOf(t).brief(t, v), { 改: [{ id: '1', a: 'x2' }], 加: [{ id: 'n', a: 'new' }], 删: ['2'] });
    assert.equal(kindOf(t).brief(t, kindOf(t).norm(t, undefined)), '没改动');
  });
  it('images 要有 src；声明里的文件列出来给检查用', () => {
    assert.throws(() => f({ type: 'images', options: [opt('a')] }), /没有 src/);
    const im = f({ type: 'images', options: [{ id: 'a', src: 'x.png' }, { id: 'b', src: 'y.png' }] });
    assert.deepEqual(kindOf(im).files!(im), ['x.png', 'y.png']);
  });
});

describe('整个声明、状态的修补', () => {
  it('上限：项 40、字段 12、选项 100；id 不能是原型上的名字；字符串被截短', () => {
    assert.throws(() => parseItems(Array.from({ length: 41 }, (_, i) => ({ id: 'i' + i, title: 't', fields: [{ id: 'f', type: 'toggle' }] }))), /最多 40 项/);
    assert.throws(() => parseItem({ id: 'i', title: 't', fields: Array.from({ length: 13 }, (_, i) => ({ id: 'f' + i, type: 'toggle' })) }), /最多 12/);
    for (const id of ['__proto__', 'constructor', 'prototype', 'a b', 'a/b', '', 'x'.repeat(41)]) assert.throws(() => parseItem({ id, title: 't', fields: [{ id: 'f', type: 'toggle' }] }), /id 不合格/, id);
    const it = parseItem({ id: 'i', title: 't'.repeat(100), fields: [{ id: 'f', label: 'l'.repeat(200), type: 'toggle', junk: { __proto__: 1 } }] });
    assert.equal(it.title.length, 60);
    assert.equal(it.fields[0]!.label!.length, 80);
    assert.ok(!('junk' in it.fields[0]!));
  });
  it('fitState：声明改了之后，状态里没有的项 / 字段 / 完成标记都修掉', () => {
    const items = parseItems([{ id: 'i', title: 't', fields: [{ id: 'f', type: 'choice', options: [opt('a'), opt('b')] }, { id: 'g', type: 'toggle' }] }]);
    const st = fitState({ kind: 'decl', items }, { values: { i: { f: 'zzz', g: 1, old: 1 }, gone: {} }, done: { gone: 1, i: 1 }, focus: 'gone', sent: 1 });
    assert.deepEqual(st, { values: { i: { f: 'a', g: true } }, done: { i: 1 }, focus: 'i', sent: 1 });
    assert.deepEqual(freshState(items).values, { i: { f: 'a', g: false } });
    assert.deepEqual(fitState({ kind: 'html' }, 'junk'), { values: {}, done: {}, focus: '', sent: 0 });
  });
  it('digest：HTML 面板的数字取三位小数；太长只给开头', () => {
    const rec = { kind: 'html', state: { values: { a: 1.234567, b: 'x' } } } as unknown as PanelRec;
    assert.deepEqual(digest(rec), { a: 1.235, b: 'x' });
    const big = { kind: 'html', state: { values: { a: 'x'.repeat(20000) } } } as unknown as PanelRec;
    assert.ok(Object.keys(digest(big) as object)[0]!.startsWith('太长'));
  });
});
