// 测试进程的 HOME 指到一个临时目录：主体里「home 下面能给哪些文件」「~ 展开」都按 os.homedir()，
// 测试要在这里放文件，又不能动真的 home。必须在 import 任何 src/ 之前执行，所以别的模块第一行就 import 它。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'am-home-')));
process.env.HOME = HOME;
fs.mkdirSync(path.join(HOME, 'proj'));
process.on('exit', () => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch { /* 清不掉就算了 */ } });
