import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarkdown, choicesOf, esc, mediaOf, RE } from '../public/js/markdown.js';
import type { MarkdownHooks } from '../public/js/markdown.js';

const md = (src: string, hooks?: MarkdownHooks) => createMarkdown(hooks).render(src);

test('esc 转 & < > " \'，null / undefined 当空串', () => {
  assert.equal(esc(`<a href="x">&'</a>`), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(esc(undefined), '');
  assert.equal(esc(null), '');
  assert.equal(esc(12), '12');
});

test('段落：换行成 <br>，空行分段', () => {
  assert.equal(md('一\n二\n\n三'), '<p>一<br>二</p><p>三</p>');
  assert.equal(md('a\r\nb'), '<p>a<br>b</p>');
  assert.equal(md(''), '');
  assert.equal(md('\n\n  \n'), '');
});

test('标题：默认都是 h4，可以用 heading 钩子换', () => {
  assert.equal(md('# 一\n###### 六'), '<h4>一</h4><h4>六</h4>');
  assert.equal(md('####### 七个井号不是标题'), '<p>####### 七个井号不是标题</p>');
  assert.equal(md('#没空格不是标题'), '<p>#没空格不是标题</p>');
  const h = md('## 二 **粗**', { heading: (n, t) => `<h4 class="h${n}">${t}</h4>` });
  assert.equal(h, '<h4 class="h2">二 <b>粗</b></h4>');
});

test('缩进的「# 标题」不死循环，当普通段落', () => {
  assert.equal(md('  # 缩进\n  # 又一行'), '<p>  # 缩进</p><p>  # 又一行</p>');
});

test('行内：粗体、斜体、代码；代码里的符号不再解析', () => {
  assert.equal(md('a **b** *c* `d <e>` **f `g` h** `**x**`'),
    '<p>a <b>b</b> <i>c</i> <code>d &lt;e&gt;</code> <b>f <code>g</code> h</b> <code>**x**</code></p>');
  assert.equal(md('2*3*4 a*b*c'), '<p>2*3*4 a*b*c</p>', '单词里的星号不是斜体');
  assert.equal(md('中*文*字'), '<p>中<i>文</i>字</p>');
});

test('围栏代码：转义、语言、没闭合也出、choices 不输出', () => {
  assert.equal(md('```js\nif (a < b && c) {}\n```'), '<div class="cb"><pre><code>if (a &lt; b &amp;&amp; c) {}</code></pre></div>');
  assert.equal(md('前\n```\nx\n```\n后'), '<p>前</p><div class="cb"><pre><code>x</code></pre></div><p>后</p>');
  assert.equal(md('```\n未闭合\n行二'), '<div class="cb"><pre><code>未闭合\n行二</code></pre></div>');
  assert.equal(md('正文\n```choices\n是\n否\n```'), '<p>正文</p>');
  const seen: string[] = [];
  md('```py\nx\n```', { code: (t, lang) => { seen.push(t, lang); return '<pre>' + t + '</pre>'; } });
  assert.deepEqual(seen, ['x', 'py']);
  // 页面用 code 钩子加复制按钮
  assert.equal(md('```\na\n```', { code: (t) => `<div class="cb"><pre><code>${t}</code></pre><button class="cp"></button></div>` }),
    '<div class="cb"><pre><code>a</code></pre><button class="cp"></button></div>');
});

test('列表：缩进层级、有序、续行并进上一条', () => {
  assert.equal(md('- a\n  续\n  - b\n    - c'),
    '<div class="li" style="margin-left:0em"><b>•</b><span>a<br>续</span></div>' +
    '<div class="li" style="margin-left:1.2em"><b>•</b><span>b</span></div>' +
    '<div class="li" style="margin-left:2.4em"><b>•</b><span>c</span></div>');
  assert.equal(md('1. 一\n2) 二'),
    '<div class="li" style="margin-left:0em"><b>1.</b><span>一</span></div><div class="li" style="margin-left:0em"><b>2)</b><span>二</span></div>');
  assert.match(md('* x\n+ y'), /<b>•<\/b><span>x<\/span>.*<b>•<\/b><span>y<\/span>/);
  assert.match(md(' '.repeat(40) + '- 很深'), /margin-left:4\.8em/, '层级最多 4');
  // 列表后面的缩进围栏不并进列表
  assert.match(md('- a\n  ```\n  x\n  ```'), /<span>a<\/span><\/div><div class="cb">/);
});

test('表格：表头、对齐行跳过、单元格里有行内格式', () => {
  assert.equal(md('| a | b |\n|---|:-:|\n| **1** | `2` |'),
    '<div class="tw"><table><tr><th>a</th><th>b</th></tr><tr><td><b>1</b></td><td><code>2</code></td></tr></table></div>');
  assert.equal(md('x\n| a |\n|--|\n| 1 |\ny'), '<p>x</p><div class="tw"><table><tr><th>a</th></tr><tr><td>1</td></tr></table></div><p>y</p>');
  assert.equal(md('| 只有一行 |'), '<p>| 只有一行 |</p>');
});

test('引用、分隔线', () => {
  assert.equal(md('> 一\n> 二\n>\n> > 嵌套'), '<blockquote><p>一<br>二</p><blockquote><p>嵌套</p></blockquote></blockquote>');
  assert.equal(md('---\n***\n----'), '<hr><hr><hr>');
  assert.equal(md('> a [x](https://e.com/p) `c`'),
    '<blockquote><p>a <a href="https://e.com/p" rel="noopener noreferrer nofollow">x</a> <code>c</code></p></blockquote>');
});

test('链接：默认只有 http(s) 出 <a>，本机路径只留文字', () => {
  assert.equal(md('[站](https://e.com/a?x=1&y=2)'), '<p><a href="https://e.com/a?x=1&amp;y=2" rel="noopener noreferrer nofollow">站</a></p>');
  assert.equal(md('见 https://e.com/p 和 (https://b.org/q) 完'),
    '<p>见 <a href="https://e.com/p" rel="noopener noreferrer nofollow">https://e.com/p</a> 和 ' +
    '(<a href="https://b.org/q" rel="noopener noreferrer nofollow">https://b.org/q</a>) 完</p>');
  assert.equal(md('[笔记](/home/me/n.md) 与 [相对](a/b.md)'), '<p>笔记 与 相对</p>');
  assert.equal(md('句中 ![图](/home/me/a.png) 结尾'), '<p>句中 图 结尾</p>');
  assert.equal(md('![](/home/me/a.png) 无 alt 用文件名'), '<p>a.png 无 alt 用文件名</p>');
  assert.equal(md('[](x) 空文字不是链接'), '<p>[](x) 空文字不是链接</p>');
});

test('链接：钩子拿到原样 href（& 不被转义两遍）和已转义的文字', () => {
  const got: [string, string][] = [];
  md('[a<b **粗**](/tmp/a&b.md?x="y#h) ![](/tmp/c d.png) ![al](~/p/q.png)', { link: (t, h) => { got.push([t, h]); return '<a>' + t + '</a>'; } });
  // 句子里带空格的地址不成立（要写尖括号，且只在单独成行时认），所以中间那个不是链接
  // 先处理 ![](…) 再处理 […](…)（和原来的顺序一致），所以图片写法的先到
  assert.deepEqual(got, [['al', '~/p/q.png'], ['a&lt;b <b>粗</b>', '/tmp/a&b.md?x="y#h']]);
});

test('链接：文字里的行内代码、地址里的星号和反引号', () => {
  assert.equal(md('[`x`](https://e.com/a*b*c)'), '<p><a href="https://e.com/a*b*c" rel="noopener noreferrer nofollow"><code>x</code></a></p>');
  const got: string[] = [];
  md('[t](https://e.com/`a`)', { link: (t, h) => { got.push(h); return t; } });
  assert.deepEqual(got, ['https://e.com/`a`'], '地址里的反引号还原成作者写的样子，不留占位符');
  // 链接文字里的网址不再被自动成链（不嵌套 <a>）
  assert.equal(md('[见 https://x.com 这里](https://y.com)'), '<p><a href="https://y.com" rel="noopener noreferrer nofollow">见 https://x.com 这里</a></p>');
});

test('链接：[![徽章](图)](链接) 里面的图先成链', () => {
  const got: [string, string][] = [];
  md('[![CI](https://x.example/b.svg)](https://x.example/ci)', { link: (t, h) => { got.push([t, h]); return `<a href="${esc(h)}">${t}</a>`; } });
  assert.equal(got[0][1], 'https://x.example/b.svg');
  assert.equal(got[1][1], 'https://x.example/ci');
});

test('转义：正文里的标签、实体、引号', () => {
  assert.equal(md('<script>alert(1)</script> &amp; "q" \'s\''), '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp;amp; &quot;q&quot; &#39;s&#39;</p>');
  assert.equal(md('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.ok(!md('| <b> |\n|--|\n| <i> |').includes('<b>'));
  assert.ok(!md('# <u>x</u>').includes('<u>'));
  assert.ok(!md('- <u>x</u>').includes('<u>'));
});

test('转义：链接地址里的引号出不了属性', () => {
  const h = md('[x](https://e.com/"onmouseover="alert(1)) https://e.com/"onfocus="x');
  assert.ok(!/"onmouseover|"onfocus/.test(h), h);
  assert.match(h, /href="https:\/\/e\.com\/&quot;onmouseover=&quot;alert\(1"/);
  // 用自定义钩子时，href 是原样的，钩子自己 esc；这里只验证模块给的是原样
  let raw = '';
  md('[x](https://e.com/a"b)', { link: (t, href) => { raw = href; return t; } });
  assert.equal(raw, 'https://e.com/a"b');
});

test('转义：javascript: / data: / vbscript: 链接只留文字，也不会交给 link 钩子', () => {
  const got: string[] = [];
  const hooks = { link: (t: string, h: string) => { got.push(h); return `<a href="${esc(h)}">${t}</a>`; } };
  const bads = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x',
    'java&#115;cript:alert(1)', 'java&colon;script', 'mailto:a@b.c'];
  for (const bad of bads) {
    const h = md(`[点我](${bad}) ![图](${bad})`, hooks);
    assert.ok(!/href=/i.test(h), `${bad} → ${h}`);
    assert.match(h, /点我/);
  }
  assert.deepEqual(got, []);
  // 单独成行的也不行
  assert.equal(mediaOf('![x](javascript:alert(1))'), null);
  assert.equal(mediaOf('[x.md](javascript:alert(1))'), null);
  // 正常的照常
  md('[a](https://e.com) [b](/x/y) [c](file:///x/y.png) [d](rel.md) [e](~/z)', hooks);
  assert.deepEqual(got, ['https://e.com', '/x/y', 'file:///x/y.png', 'rel.md', '~/z']);
});

test('转义：正文伪造占位符（\\u0000 \\u0001 \\u0002）无效', () => {
  const h = md('伪造 \u00000\u0000 和 \u00020\u0002 和 \u00010\u0001 `真代码`');
  assert.equal(h, '<p>伪造 0 和 0 和 0 <code>真代码</code></p>');
  assert.ok(!/[\u0000-\u0008]/.test(h));
  // 没有任何反引号时，\u0000 序号不会变成 <code>undefined</code>
  assert.ok(!md('x \u00005\u0000 y').includes('undefined'));
  // 围栏、表格、标题、列表里一样
  for (const s of ['```\n\u00000\u0000\n```', '| \u00000\u0000 |\n|--|\n| \u00000\u0000 |', '# \u00000\u0000', '- \u00000\u0000', '> \u00000\u0000']) {
    assert.ok(!/[\u0000-\u0008]/.test(md(s)), s);
  }
  // 制表符和换行是正常字符，留着
  assert.equal(md('a\tb'), '<p>a\tb</p>');
});

test('转义：自动成链不吞占位符，也不因 \' 之类越出属性', () => {
  assert.equal(md('https://e.com/`x`'), '<p><a href="https://e.com/" rel="noopener noreferrer nofollow">https://e.com/</a><code>x</code></p>');
  const h = md("https://e.com/it's");
  assert.match(h, /href="https:\/\/e\.com\/it&#39;s"/);
});

test('媒体钩子：单独成行才调用，null 就当段落；它打断前面的段落', () => {
  const calls: string[] = [];
  const media = (line: string) => { calls.push(line); return line.includes('skip') ? null : '<m>' + line.trim() + '</m>'; };
  assert.equal(md('![a](/x/a.png)', { media }), '<m>![a](/x/a.png)</m>');
  assert.equal(md('前一行\n![a](/x/a.png)\n后一行', { media }), '<p>前一行</p><m>![a](/x/a.png)</m><p>后一行</p>');
  assert.equal(md('[n](/x/n.md)', { media }), '<m>[n](/x/n.md)</m>');
  calls.length = 0;
  assert.equal(md('句子里 ![a](/x/a.png) 不是单独成行', { media }), '<p>句子里 a 不是单独成行</p>');
  assert.deepEqual(calls, []);
  assert.equal(md('![skip](/x/a.png)', { media }), '<p>skip</p>', '钩子返回 null：按普通段落');
  assert.equal(md('![a](rel/a.png)', { media }), '<p>a</p>', '相对路径不算嵌入');
  // 没有钩子时：图片行是普通段落，前后行不被打断
  assert.equal(md('甲\n![a](/x/a.png)\n乙'), '<p>甲<br>a<br>乙</p>');
});

test('mediaOf：各种类型', () => {
  const k = (s: string) => mediaOf(s)?.kind ?? null;
  assert.equal(k('![](/a/b.png)'), 'img');
  assert.equal(k('![x](~/a/b.JPG)'), 'img');
  assert.equal(k('![](/a/b.mp3)'), 'aud');
  assert.equal(k('![](/a/b.mp4#t=3)'), 'vid');
  assert.equal(k('![](/a/index.html)'), 'web');
  assert.equal(k('![](/a/dir/)'), 'web');
  assert.equal(k('![](https://example.com)'), 'web');
  assert.equal(k('![](https://example.com/a.png)'), 'img');
  assert.equal(k('[n](/a/n.md)'), 'doc');
  assert.equal(k('[n](/a/n.csv?x=1)'), 'doc');
  assert.equal(k('[n](file:///a/n.txt)'), 'doc');
  assert.equal(k('![](<~/带 空格/n.md>)'), 'doc');
  assert.equal(k('[n](/a/b.png)'), null, '不带感叹号的图片链接不是嵌入');
  assert.equal(k('[n](https://e.com/n.md)'), null, '网上的 md 不做卡片');
  assert.equal(k('![](rel/a.png)'), null);
  assert.equal(k('![](/a/b.zip)'), null);
  assert.equal(k('文字 ![](/a/b.png)'), null);
  assert.deepEqual(mediaOf('![图](/a/b c.png)'), null, '带空格要写尖括号');
  assert.deepEqual(mediaOf('![图](</a/b c.png>)'), { kind: 'img', src: '/a/b c.png', bare: '/a/b c.png', web: false, alt: '图', name: '图' });
  assert.equal(mediaOf('![](/a/b.png?v=2)')?.name, 'b.png', '名字不带 ?query');
});

test('choicesOf：末尾的 choices 块，最多 4 条', () => {
  assert.deepEqual(choicesOf('选一个\n```choices\n是\n 否 \n\n再说\n```\n'), ['是', '否', '再说']);
  assert.deepEqual(choicesOf('```choices\n1\n2\n3\n4\n5\n```'), ['1', '2', '3', '4']);
  assert.deepEqual(choicesOf('```choices\n```'), []);
  assert.equal(choicesOf('没有'), null);
  assert.equal(choicesOf('```choices\na\n```\n后面还有字'), null, '只认回复的结尾');
  assert.equal(choicesOf('```js\nx\n```'), null);
  assert.equal(choicesOf(''), null);
  // 开头多次出现时取第一个（和原来的正则一样）
  assert.deepEqual(choicesOf('```choices\na\n```\n字\n```choices\nb\n```'), ['a', '```', '字', '```choices']);
});

test('RE：文件类型', () => {
  assert.ok(RE.img.test('a.PNG') && RE.img.test('x.svg') && !RE.img.test('a.pngx'));
  assert.ok(RE.aud.test('a.m4a') && RE.vid.test('a.mov') && RE.doc.test('a.md') && !RE.doc.test('a.mdx'));
  assert.ok(RE.web.test('/a/b.html') && RE.web.test('/a/dir/') && RE.web.test('https://e.com') && !RE.web.test('https://e.com/a.png'));
  assert.equal('📎 /home/me/a.png'.match(RE.att)?.[1], '/home/me/a.png');
});

// ---- 性能：流式回复每 60ms 整段重排一次，分享页在服务器上渲染；不许有平方级 / 回溯爆炸 ----
const N = 200_000;
const timed = (name: string, src: string, limitMs = 800) => {
  const t = performance.now();
  const html = createMarkdown({ media: () => null }).render(src);
  choicesOf(src);
  const ms = performance.now() - t;
  assert.ok(ms < limitMs, `${name}: ${ms.toFixed(0)}ms`);
  assert.equal(typeof html, 'string');
  return html;
};

test('性能：200KB 正常文本', () => {
  const para = '这是一段普通的中文文字，带 **粗体** 和 `代码` 以及 [链接](https://example.com/x) 的正常内容。\n\n- 列表项\n  续行\n\n' +
    '| a | b |\n|--|--|\n| 1 | 2 |\n\n```js\nlet x = 1 < 2;\n```\n\n> 引用\n';
  const html = timed('200KB', para.repeat(Math.ceil(N / para.length)), 500);
  assert.ok(html.length > N);
});

test('性能：恶意输入（长串 [ ![ ]( * ( | ` > 等）', () => {
  const cases: Record<string, string> = {
    '[': '['.repeat(N),
    '[ 末尾带 ](x)': '['.repeat(N) + '](x)',
    '![': '!['.repeat(N / 2),
    '![](x 重复': '![](x'.repeat(N / 5),
    '[a]( 重复': '[a]('.repeat(N / 4),
    '[a](x…4000 个字符不闭合': ('[a](' + 'x'.repeat(4000)).repeat(N / 4004),
    '](': ']('.repeat(N / 2),
    '[a](b) 紧贴': '[a](b)'.repeat(N / 6),
    '*': '*'.repeat(N),
    '*a 重复': '*a '.repeat(N / 3),
    '**a* 重复': '**a*'.repeat(N / 4),
    '强调汤': '*a **b `c` [d](e) '.repeat(N / 18),
    '(': '('.repeat(N),
    '|': '|'.repeat(N),
    '表格行很多': ('|a|\n|--|\n|a|\n').repeat(N / 12),
    '表格后跟满行空格': '|a|\n' + ' '.repeat(N) + 'x',
    '表格一行 10 万格': '|' + 'a|'.repeat(N / 2) + '\n|--|',
    '`': '`'.repeat(N),
    '`a 重复': '`a'.repeat(N / 2),
    '>': '>'.repeat(N),
    '> 行': '> a\n'.repeat(N / 4),
    '列表续行': '- a\n  b\n'.repeat(N / 8),
    '网址': 'https://a.com/'.repeat(N / 14),
    '空格 + 网址': ' https://a.com/'.repeat(N / 15),
    '#': '#'.repeat(N),
    '缩进井号': '  # a\n'.repeat(N / 7),
    '全是空格': ' '.repeat(N) + 'x',
    'choices 开头很多': '```choices\n'.repeat(N / 11),
    '```choices 空白很长': '```choices' + ' '.repeat(N) + '```',
  };
  for (const [name, src] of Object.entries(cases)) timed(name, src);
});

test('嵌套引用 10 万层不爆栈，超过层数的 > 当普通字符', () => {
  const html = timed('>>>', '>'.repeat(100_000) + ' x');
  assert.ok(html.startsWith('<blockquote>'));
  assert.ok(html.includes('&gt;'));
  assert.ok(html.endsWith('</blockquote>'.repeat(6)));
});
