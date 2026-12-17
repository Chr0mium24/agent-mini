// 图片仓库（按内容 sha1 存一份）、缩略图、HEIC 兜底转换、非图片附件。
// 缩略图和 HEIC 转换靠 macOS 自带的 sips / osascript；别的系统上安静地退回原图 / 明确报错，不反复去 spawn 不存在的程序。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage } from 'node:http';
import type { ImageFile, ImageRef } from './adapters/types.ts';
import type { Media } from './contracts.ts';
import { writeFileAtomic } from './state.ts';

const IMG_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
export const IMG_MIME: Record<string, string> = Object.fromEntries(Object.entries(IMG_EXT).map(([k, v]) => [v, k]));
export const SHA1 = /^[0-9a-f]{40}$/;
const FILE_MAX = 200e6;
const THUMB_MIN = 80 * 1024;   // 小图直接用原图

/** 从文件头里读宽高；认不出就 [0, 0]（页面按没有尺寸处理） */
export function imgSize(b: Buffer): [number, number] {
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    if (b[0] === 0x47 && b[1] === 0x49) return [b.readUInt16LE(6), b.readUInt16LE(8)];
    if (b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1]!;
        if (m === 0xd8 || m === 0x01 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) { i += m === 0xff ? 1 : 2; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
        i += 2 + b.readUInt16BE(i + 2);
      }
    }
    if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const f = b.toString('ascii', 12, 16);
      if (f === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      if (f === 'VP8L') { const v = b.readUInt32LE(21); return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)]; }
      if (f === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    }
  } catch { /* 文件头被截断：当作不知道 */ }
  return [0, 0];
}

/** 附件名：去掉路径、控制字符；UTF-8 不超过 200 字节（文件名上限 255），不切坏中文和 emoji；不以点开头（文件端口不给点开头的） */
export function safeName(raw: unknown): string {
  let n = path.basename(String(raw || '')).replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim();
  if (Buffer.byteLength(n) > 200) {
    const x = path.extname(n), e = Buffer.byteLength(x) <= 24 ? x : '';
    let out = '', b = Buffer.byteLength(e);
    for (const ch of n.slice(0, n.length - e.length)) { b += Buffer.byteLength(ch); if (b > 200) break; out += ch; }
    n = out.trim() + e;
  }
  if (!n || n === '.' || n === '..') n = 'file';
  return n.startsWith('.') ? '_' + n : n;
}

// 浏览器解不了的图（安卓 Chrome 不认 HEIC）会原样传上来：用系统 ImageIO 按方向摆正、长边缩到 1568、转 JPEG
// （sips 也能转，但会丢掉 HEIC 的旋转，竖拍的照片会躺倒）
const TO_JPEG = `ObjC.import('Foundation'); ObjC.import('ImageIO'); ObjC.import('CoreGraphics');
function run(argv) {
  const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(argv[0]), null); if (!src) throw new Error('decode');
  const img = $.CGImageSourceCreateThumbnailAtIndex(src, 0, $.NSDictionary.dictionaryWithDictionary({
    kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1568 }));
  if (!img) throw new Error('decode');
  const dst = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(argv[1]), $('public.jpeg'), 1, null); if (!dst) throw new Error('dst');
  $.CGImageDestinationAddImage(dst, img, $.NSDictionary.dictionaryWithDictionary({ kCGImageDestinationLossyCompressionQuality: 0.85 }));
  if (!$.CGImageDestinationFinalize(dst)) throw new Error('write');
}`;

/** 跑一个外部程序；spawn 不起来（程序不存在）报 'missing'，别的失败报 'failed'，超时杀掉 */
function runTool(bin: string, args: string[], timeoutMs: number): Promise<'ok' | 'missing' | 'failed'> {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(bin, args, { stdio: 'ignore' }); } catch { return resolve('missing'); }
    const t = setTimeout(() => p.kill(), timeoutMs);
    p.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(t); resolve(e.code === 'ENOENT' ? 'missing' : 'failed'); });
    p.on('close', (code) => { clearTimeout(t); resolve(code === 0 ? 'ok' : 'failed'); });
  });
}

export function createMedia(deps: { dataDir: string; platform?: NodeJS.Platform }): Media {
  const imgDir = path.join(deps.dataDir, 'img');
  const rawFilesDir = path.join(deps.dataDir, 'files');
  fs.mkdirSync(imgDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(rawFilesDir, { recursive: true, mode: 0o700 });
  const filesDir = fs.realpathSync.native(rawFilesDir);   // 文件端口按真实路径判断「是不是附件」；native 才会还原磁盘上的大小写（见 files.ts 的 real）
  const mac = (deps.platform ?? process.platform) === 'darwin';
  let sipsMissing = !mac, osaMissing = !mac;
  const noThumb = new Set<string>();               // sips 处理失败的图（多半是坏图）：别每次请求都重试
  const thumbing = new Map<string, Promise<ImageFile>>();

  async function putImage(buf: Buffer, mime: string): Promise<ImageRef> {
    const ext = IMG_EXT[mime];
    if (!ext) throw new Error('不支持的图片格式');
    const s = crypto.createHash('sha1').update(buf).digest('hex');
    const p = path.join(imgDir, `${s}.${ext}`);
    await fsp.mkdir(imgDir, { recursive: true });   // img/ 被手动清掉也不出事
    if (!fs.existsSync(p)) await writeFileAtomic(p, buf);
    const [w, h] = imgSize(buf);
    return { s, w, h };
  }

  async function imageFile(s: string): Promise<ImageFile | null> {
    if (!SHA1.test(String(s))) return null;
    for (const [mime, ext] of Object.entries(IMG_EXT)) {
      const p = path.join(imgDir, `${s}.${ext}`);
      try { await fsp.access(p); return { path: p, mime }; } catch { /* 换下一种扩展名 */ }
    }
    return null;
  }

  async function thumbFile(s: string): Promise<ImageFile | null> {
    const src = await imageFile(s);
    if (!src) return null;
    if (sipsMissing || noThumb.has(s) || (await fsp.stat(src.path)).size < THUMB_MIN) return src;
    const out = path.join(imgDir, `${s}.t.jpg`);
    const done: ImageFile = { path: out, mime: 'image/jpeg' };
    try { await fsp.access(out); return done; } catch { /* 还没生成 */ }
    let job = thumbing.get(s);
    if (!job) {
      job = runTool('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78', '-Z', '480', src.path, '--out', out], 30e3).then((r) => {
        thumbing.delete(s);
        if (r === 'ok') return done;
        if (r === 'missing') sipsMissing = true; else noThumb.add(s);
        return src;
      });
      thumbing.set(s, job);
    }
    return job;
  }

  async function toJpeg(buf: Buffer): Promise<Buffer> {
    if (osaMissing) throw new Error('这台机器上转不了这种图片格式');
    const tmp = path.join(os.tmpdir(), 'am-conv-' + crypto.randomBytes(6).toString('hex'));
    try {
      await fsp.writeFile(tmp, buf);
      const r = await runTool('/usr/bin/osascript', ['-l', 'JavaScript', '-e', TO_JPEG, tmp, tmp + '.jpg'], 60e3);
      if (r === 'missing') { osaMissing = true; throw new Error('这台机器上转不了这种图片格式'); }
      if (r !== 'ok') throw new Error('convert');
      return await fsp.readFile(tmp + '.jpg');
    } finally {
      fsp.rm(tmp, { force: true }).catch(() => {});
      fsp.rm(tmp + '.jpg', { force: true }).catch(() => {});
    }
  }

  // 附件（非图片）：原名存到 files/<内容 sha1 前 12 位>/<名字>，消息里写一行「📎 /绝对路径」，agent 自己去读
  async function putFile(req: IncomingMessage, name: string): Promise<{ p: string; name: string; size: number }> {
    await fsp.mkdir(filesDir, { recursive: true });   // files/ 被手动清掉也不出事
    const tmp = path.join(filesDir, '.up-' + crypto.randomUUID());
    const h = crypto.createHash('sha1');
    let n = 0;
    try {
      // pipeline 接住所有流的 error：写盘失败（ENOENT / ENOSPC）变成这里的异常，不会变成进程级未处理的 'error' 把服务带崩
      await pipeline(req, async function* (src: AsyncIterable<Buffer>) {
        for await (const c of src) {
          n += c.length;
          if (n > FILE_MAX) throw Object.assign(new Error('文件太大'), { code: 413 });
          h.update(c);
          yield c;
        }
      }, fs.createWriteStream(tmp, { mode: 0o600 }));
      const dir = path.join(filesDir, h.digest('hex').slice(0, 12)), dest = path.join(dir, safeName(name));
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      if (fs.existsSync(dest)) await fsp.unlink(tmp); else await fsp.rename(tmp, dest);
      return { p: dest, name: path.basename(dest), size: n };
    } catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
  }

  return { putImage, imageFile, thumbFile, toJpeg, putFile, filesDir };
}
