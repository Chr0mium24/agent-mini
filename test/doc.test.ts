import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { PAGE_CSS, docPage, localPath, renderDoc } from '../src/doc.ts';

test('docPage：整张页、没有脚本、样式内联、文件名转义', () => {
  const h = docPage({ name: '<b>笔记</b>.md', text: '# 标题\n\n正文', ext: 'md' });
  assert.match(h, /^<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">/);
  assert.ok(h.includes('<title>&lt;b&gt;笔记&lt;/b&gt;.md</title>') && h.includes('<h1 class="ttl">&lt;b&gt;笔记&lt;/b&gt;.md</h1>'));
  assert.ok(h.includes('<base target="_blank">'), '页面里的链接在新窗口打开（装在 iframe 里，不能把 iframe 自己导走）');
  assert.ok(h.includes('<h4 class="h1">标题</h4>') && h.includes('<p>正文</p>'));
  assert.ok(h.includes('<main class="fc a">'));
  assert.ok(h.includes('.bar{padding-right:96px}'), '右上角给 × 和下载留位置');
  assert.ok(!/<script|<link |@import|url\(http/i.test(h), '不加载任何外部东西、没有脚本');
  assert.ok(h.includes(PAGE_CSS) && PAGE_CSS.length > 2000);
  assert.ok(!PAGE_CSS.includes('\n') && !PAGE_CSS.includes('/*'), 'share.css 读进来去掉了注释和换行');
  assert.ok(PAGE_CSS.includes('html[data-bk="codex"]') && PAGE_CSS.includes('html[data-bk="pi"]'));
});

test('docPage：配色按后端 id；不认识的、写得不对的不进属性', () => {
  const at = (backend?: string) => docPage({ name: 'a.md', text: 'x', ext: 'md', backend }).slice(0, 90);
  assert.ok(at('codex').includes('<html lang="zh" data-bk="codex">'));
  assert.ok(at('pi').includes('data-bk="pi"'));
  assert.ok(at('my-backend_2').includes('data-bk="my-backend_2"'), '没有专属配色的后端也带上 id，CSS 里没有它就是默认');
  assert.ok(at(undefined).includes('<html lang="zh"><head>'));
  for (const bad of ['"><script>', 'a b', '', 'x'.repeat(33), 'é']) assert.ok(at(bad).includes('<html lang="zh"><head>'), bad);
});

test('docPage：扩展名带点 / 大写也认；不是 md 的原样放进 <pre>，里面的标记不解析', () => {
  const t = '# 不是标题\n<script>alert(1)</script>\na,b\n';
  for (const ext of ['txt', 'csv', 'TXT', '.csv', '']) {
    const h = docPage({ name: 'a', text: t, ext });
    assert.ok(h.includes('<pre class="tx"># 不是标题\n&lt;script&gt;alert(1)&lt;/script&gt;\na,b\n</pre>'), ext);
    assert.ok(!h.includes('<script>'));
  }
  assert.ok(docPage({ name: 'a', text: '# x', ext: '.MD' }).includes('<h4 class="h1">x</h4>'));
});

test('docPage：本机图走文件端口 /f/…（~ 展开成 home，路径编码），音视频 / 网页 / 文档只留名字', () => {
  const h = docPage({
    name: 'a.md', ext: 'md',
    text: ['![](/home/me/图 1.png)', '![](~/p/b.png?x=1)', '![](/home/me/a.mp3)', '![](/home/me/site/)', '[x](/home/me/other.md)',
      '![](https://example.com/p.png)'].join('\n\n'),
  });
  // 带空格的路径要写尖括号才算单独成行的嵌入；这里的第一行不是嵌入
  assert.ok(!h.includes('图%201'));
  assert.ok(h.includes(`<img src="/f${os.homedir().split('/').map(encodeURIComponent).join('/')}/p/b.png" alt="" loading="lazy">`));
  assert.ok(h.includes('<div class="mph">a.mp3</div>') && h.includes('<div class="mph">site</div>') && h.includes('<div class="mph">other.md</div>'));
  assert.ok(h.includes('<div class="mph"><a href="https://example.com/p.png" rel="noopener noreferrer nofollow">p.png</a></div>'));
  const h2 = docPage({ name: 'a.md', ext: 'md', text: '![](</tmp/a b/图.png>)' });
  assert.ok(h2.includes('<img src="/f/tmp/a%20b/%E5%9B%BE.png" alt="" loading="lazy">'));
});

test('docPage：文件里的链接——网上的保留，本机的只留文字；转义', () => {
  const text = '[网](https://example.com/a?x=1&y=2) [本机](/home/me/a.md) [js](javascript:alert(1)) <img src=x onerror=1> `<i>`';
  const h = docPage({ name: 'a.md', ext: 'md', text });
  assert.ok(h.includes('<a href="https://example.com/a?x=1&amp;y=2" rel="noopener noreferrer nofollow">网</a>'));
  assert.ok(h.includes(' 本机 ') && h.includes(' js)') && !/href="\/home|javascript:/.test(h));
  assert.ok(h.includes('&lt;img src=x onerror=1&gt;') && h.includes('<code>&lt;i&gt;</code>'));
});

test('docPage：控制字符（分享页的占位符）从文件内容里删掉', () => {
  const h = docPage({ name: 'a\u0001b.md', text: 'x \u0001i0\u0001 y', ext: 'md' });
  assert.ok(!h.includes('\u0001'));
  assert.ok(!docPage({ name: 'a', text: '\u0001c0\u0001', ext: 'txt' }).includes('\u0001'));
  assert.ok(!renderDoc('\u0000\u0001\u0002', 'txt').match(/[\u0000-\u0008]/));
});

test('renderDoc：没有 imgUrl（分享页）时本机图只留名字', () => {
  assert.equal(renderDoc('![](/home/me/a.png)', 'md'), '<div class="mph">a.png</div>');
  assert.equal(renderDoc('![](/home/me/a.png)', 'md', (p) => '/img' + p), '<img src="/img/home/me/a.png" alt="" loading="lazy">');
  assert.equal(renderDoc('a,b', 'csv'), '<pre class="tx">a,b</pre>');
});

test('localPath：file:// / ?query / #hash 去掉，~ 换成 home', () => {
  assert.equal(localPath('file:///tmp/a.png'), '/tmp/a.png');
  assert.equal(localPath('/tmp/a.png?v=1#x'), '/tmp/a.png');
  assert.equal(localPath('~/a/b.md'), os.homedir() + '/a/b.md');
  assert.equal(localPath('~'), os.homedir());
  assert.equal(localPath('~other/x'), '~other/x');
  assert.equal(localPath('rel/a.md'), 'rel/a.md');
});
