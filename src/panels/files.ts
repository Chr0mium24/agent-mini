// 面板里引用的文件（图片）：只放「本会话工作目录下」并且「文件端口本来就肯给」的图片。
// 不开新口子：先过文件端口自己的规则（files.resolve：home 下非隐藏、不含数据目录和 ~/Library…），再要求落在工作目录里。
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mimeOf } from '../files.ts';

export const PANEL_FILE_MAX = 20e6;
const inside = (p: string, root: string) => p === root || p.startsWith(root + '/');

export interface PanelFile { path: string; mime: string; size: number }
export type ResolveFile = (cwd: string, p: string) => Promise<PanelFile | { error: string }>;

export function createPanelFiles(resolve: (p: string) => Promise<string | null>): ResolveFile {
  return async (cwd, p) => {
    if (typeof p !== 'string' || !p || p.length > 500 || p.includes('\0')) return { error: '路径不对' };
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) return { error: `面板里只能用本会话工作目录下的图片文件，不能用网址：${p.slice(0, 40)}` };
    if (!cwd) return { error: '这个会话没有工作目录' };
    const abs = p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : path.resolve(cwd, p);
    const rp = await resolve(abs);
    const root = await fsp.realpath(cwd).catch(() => null);
    if (!rp || !root || !inside(rp, root)) return { error: `没有这个文件，或不在本会话的工作目录里：${p.slice(0, 80)}` };
    const mime = mimeOf(rp);
    if (!mime || !mime.startsWith('image/')) return { error: `面板里只能放图片文件（png / jpg / gif / webp / svg…）：${p.slice(0, 80)}` };
    const st = await fsp.stat(rp).catch(() => null);
    if (!st || !st.isFile()) return { error: `没有这个文件：${p.slice(0, 80)}` };
    if (st.size > PANEL_FILE_MAX) return { error: `图片太大了（超过 ${PANEL_FILE_MAX / 1e6} MB）：${p.slice(0, 80)}` };
    return { path: rp, mime, size: st.size };
  };
}
