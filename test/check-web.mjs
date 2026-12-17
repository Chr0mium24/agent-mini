// 页面脚本（public/js/*.js，原生 ES 模块）的静态检查：不引新依赖，用已装的 typescript 对它们做 checkJs。
// 只把「会让页面在运行时炸掉」的几类错误当失败：用了没定义 / 没导入的名字、导入了不存在的导出、
// 给 import 进来的绑定赋值、找不到模块、重复声明。DOM 的类型错误（Element 上没有 value 之类）一概不管。
// 另外核对 index.html 里的 modulepreload 和 public/js 下的文件一一对应。
// typescript 7 是原生版，没有稳定的 JS API，所以直接跑它的命令行、解析输出。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsDir = join(root, 'public', 'js');
// public/js 下面包括子目录（js/panel/…）
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
const files = walk(jsDir).sort();
// 不是页面用 import 加载的：markdown.js 页面和服务器共用；panel/inframe.js 是整份内联进 HTML 面板 iframe 的脚本（不是模块）
const NOT_MODULES = new Set(['markdown.js', 'panel/inframe.js']);

// 失败的错误码
const FATAL = {
  2304: '没有这个名字（没定义也没 import）',
  2552: '没有这个名字（拼错了？）',
  2305: 'import 的模块里没有这个导出',
  2724: 'import 的模块里没有这个导出（拼错了？）',
  2614: 'import 的模块里没有这个导出（该用默认导入？）',
  2307: '找不到模块',
  2882: '找不到模块（只写了 import \'x\'）',
  2632: '不能给 import 进来的绑定赋值',
  2588: '不能给常量赋值',
  18004: '简写属性没有对应的变量',
  2300: '重复声明',
  2451: '重复声明（let / const）',
  2440: 'import 和本地声明冲突',
  2459: '模块里有这个名字但没导出',
  2460: '模块里有这个名字但没导出（拼错了？）',
  1192: '模块没有默认导出',
  1259: '模块没有默认导出（要 esModuleInterop）',
  2503: '找不到命名空间',
  2393: '重复的函数实现',
  2395: '导出和本地声明冲突',
  2484: '导出的声明冲突',
};

const args = ['--ignoreConfig', '--noEmit', '--allowJs', '--checkJs', '--target', 'es2024', '--lib', 'es2024,dom,dom.iterable',
  '--module', 'esnext', '--moduleResolution', 'bundler', '--skipLibCheck', '--noUnusedLocals', '--noUncheckedSideEffectImports', '--pretty', 'false', ...files];
const tsc = join(root, 'node_modules', '.bin', 'tsc');
const r = spawnSync(tsc, args, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
if (r.error) { console.error('跑不起 tsc：', r.error.message); process.exit(2); }

let bad = 0, ignored = 0, unused = 0;
for (const line of (r.stdout + r.stderr).split('\n')) {
  const m = /^(.*?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line);
  if (!m) { if (/error TS\d+/.test(line)) { console.error(line); bad++; } continue; }   // 没有位置的错误（配置、命令行）算失败
  const code = +m[4];
  if (code === 6133 || code === 6192) { unused++; console.warn(`${relative(root, m[1])}:${m[2]}  没用到：${m[5]}`); continue; }   // 提醒，不算失败
  if (!FATAL[code]) { ignored++; continue; }
  bad++;
  console.error(`${relative(root, m[1])}:${m[2]}:${m[3]}  TS${code} ${FATAL[code]}\n    ${m[5]}`);
}

// index.html 的 modulepreload 要和 public/js 下的文件一一对应（漏了会变成串行加载，多了会 404）
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8');
const pre = new Set([...html.matchAll(/rel="modulepreload" href="\/a\/__BUILD__\/js\/([\w./-]+\.js)"/g)].map((x) => x[1]));
const have = new Set(files.map((f) => relative(jsDir, f)));
for (const f of have) if (!pre.has(f) && !NOT_MODULES.has(f)) { console.error(`public/index.html: js/${f} 没有 modulepreload`); bad++; }
for (const f of NOT_MODULES) if (pre.has(f)) { console.error(`public/index.html: js/${f} 不是模块，不该 modulepreload`); bad++; }
for (const f of pre) if (!have.has(f)) { console.error(`public/index.html: modulepreload 指向不存在的 js/${f}`); bad++; }

console.log(`check-web: ${files.length} 个模块，${bad ? bad + ' 个问题' : '没有问题'}（忽略 ${ignored} 条 DOM 类型提示${unused ? `，${unused} 处没用到的变量 / import` : ''}）`);
process.exit(bad ? 1 : 0);
