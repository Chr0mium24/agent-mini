// 页面这一头里不依赖浏览器的部分：沙箱属性、附注格式（和服务器发的对得上）、页面里没有放宽沙箱的写法
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { cwd, liveSession, openArgs, startPanels } from './helpers.ts';
import { FRAME_SANDBOX, frameURL, makeFrame } from '../../public/js/panel/sandbox.js';
import { focusNote, splitNote } from '../../public/js/panel/notes.js';

const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

describe('HTML 面板的 iframe', () => {
  it('sandbox 只有 allow-scripts，没有 same-origin / popups / top-navigation / forms', () => {
    assert.equal(FRAME_SANDBOX, 'allow-scripts');
    const attrs: Record<string, string> = {};
    const fake = { createElement: () => ({ setAttribute: (k: string, v: string) => { attrs[k] = v; }, set title(v: string) { attrs.title = v; }, set src(v: string) { attrs.src = v; } }) };
    makeFrame(fake, 'sid-1', { id: 'p 1', title: '标题', rev: 3 });
    assert.equal(attrs.sandbox, 'allow-scripts');
    assert.equal(attrs.referrerpolicy, 'no-referrer');
    assert.equal(attrs.src, '/api/panel/frame?id=sid-1&p=p%201&v=3');
    assert.equal(attrs.src, frameURL('sid-1', 'p 1', 3));
    assert.ok(!('srcdoc' in attrs), '不用 srcdoc：它会继承聊天页的 CSP，AI 的内联脚本跑不起来（见 src/panels/frame.ts）');
  });

  it('页面代码里没有任何地方放宽沙箱', () => {
    for (const f of walk(path.join(pub, 'js', 'panel'))) {
      const t = fs.readFileSync(f, 'utf8');
      assert.ok(!/allow-same-origin/.test(t), f);
      assert.ok(!/\.srcdoc\b|setAttribute\('srcdoc'/.test(t), f);
    }
    // iframe 只在 sandbox.js 里造
    const makers = walk(path.join(pub, 'js')).filter((f) => /createElement\(['"]iframe['"]\)|el\(['"]iframe['"]/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(makers.map((f) => path.relative(pub, f)), ['js/panel/sandbox.js']);
  });

  it('iframe 里的脚本是单个文件、不是模块，也不 import 别的', () => {
    const t = fs.readFileSync(path.join(pub, 'js/panel/inframe.js'), 'utf8');
    assert.ok(!/^\s*(import|export)\s/m.test(t));
    assert.ok(!/\beval\(|new Function\(|\bfetch\(|XMLHttpRequest|WebSocket/.test(t.replace(/\/\/.*$/gm, '')), '不联网、不 eval');
    assert.ok(!/<\/script/i.test(t), '内联进 <script> 时不能提前结束');
  });
});

describe('消息前面的附注', () => {
  const app = (o: Record<string, unknown> = {}) => ({ id: 'dub', kind: 'decl', title: '配音', items: [{ id: 'a', title: '第一句' }, { id: 'b', title: '第二句' }], state: { focus: 'b', sent: 0 }, ...o });
  it('用户说话时带的：停在哪一项；没有没提交的面板就不带；标题里的方括号引号被拿掉', () => {
    const apps = new Map([['dub', app()]]);
    const n = focusNote(apps, 'dub');
    assert.equal(n, '[面板 dub「配音」：用户当前停在「第二句」（b）]\n');
    assert.deepEqual(splitNote(n + '这句不对'), { title: '配音', what: '用户当前停在「第二句」（b）', rest: '这句不对', submit: false });
    assert.equal(focusNote(new Map([['dub', app({ state: { focus: 'b', sent: 1 } })]]), 'dub'), '');
    assert.equal(focusNote(new Map(), ''), '');
    assert.equal(focusNote(new Map([['x', app({ id: 'x', kind: 'html', title: '坏]\n「标题」' })]]), 'x'), '[面板 x「坏 标题」：用户最近在看这个面板]\n');
    assert.equal(splitNote('普通消息'), null);
    assert.equal(splitNote('中间 [面板 dub「配音」：x] 不算'), null);
  });

  it('服务器发的提交消息，页面认得出是「提交」，标题对得上', async () => {
    const h = await startPanels();
    try {
      const l = await liveSession(h);
      await l.call('open_panel', openArgs('p', { title: '挑颜色' }));
      const j = (await h.req('/api/panel/submit', { body: { id: l.id, panel: 'p', from: 'x', cid: 'web-sub-0001' } })).json<{ text: string }>();
      const n = splitNote(j.text)!;
      assert.equal(n.submit, true);
      assert.equal(n.title, '挑颜色');
      assert.match(n.rest, /^结果：\{/);
      // 页面自己发的说话附注不会被当成提交
      assert.equal(splitNote('[面板 p「挑颜色」：用户当前停在「x」（i）]\nhi')!.submit, false);
      void cwd;
      await l.finish();
    } finally { await h.close(); }
  });
});
