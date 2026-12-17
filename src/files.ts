// 文件端口：回复里嵌的图片 / 音视频 / 网页预览，以及上传的附件。
// 单独一个端口 = 单独一个源：预览的网页读不到聊天接口的响应，发写请求也会被 Origin 检查拦下。
// 只放 home（不含隐藏目录和 ~/Library）、/tmp/claude-<uid>（会话的 scratchpad）和上传的附件；只放下面这些类型。
// 登录检查在 http.ts 里（和主端口同一套），这里只管「哪些文件能给、怎么给」。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Config, Files, Media } from './contracts.ts';
import { docPage } from './doc.ts';

const gzip = promisify(zlib.gzip);

export const FILE_MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  bmp: 'image/bmp', ico: 'image/x-icon',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  pdf: 'application/pdf', wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};
export const mimeOf = (file: string): string | undefined => FILE_MIME[path.extname(file).slice(1).toLowerCase()];
const DOC_EXT = /\.(md|txt|csv)$/i;   // 能排成一张静态页看的
const inside = (p: string, root: string) => p === root || p.startsWith(root + '/');
// 必须用 native 版：JS 版的 realpathSync 会照抄传进来的大小写，而 fsp.realpath（下面 resolve 里用的）返回磁盘上的真实大小写。
// macOS / Windows 默认大小写不敏感：数据目录写成 ~/agentdata、磁盘上是 ~/AgentData 时，两边对不上，「数据目录一律不给」就整个失效，
// auth.json（登录口令）会从文件端口漏出去
const real = (p: string): string | null => { try { return fs.realpathSync.native(p); } catch { return null; } };
const encName = (n: string) => encodeURIComponent(n).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
// 回复里常写 ~/x：页面会编成 /~/x，这里还原成 home
const unTilde = (p: string, home: string) => p.replace(/^\/~(?=\/|$)/, home);

function pipeFile(rp: string, res: ServerResponse, range?: { start: number; end: number }): void {
  const rs = fs.createReadStream(rp, range);
  // pipeline 在任何一边出错 / 客户端断开时两头一起收掉，不会漏文件句柄
  pipeline(rs, res, () => {});
}

export function createFiles(deps: { config: Pick<Config, 'dataDir'>; media: Pick<Media, 'filesDir'> }): Files {
  const home = os.homedir();
  const uid = process.getuid?.();
  // 真实路径：先把符号链接摊开再判断，链接指到别处的一律按别处算
  const roots = [home, uid === undefined ? '' : `/tmp/claude-${uid}`].map((r) => (r ? real(r) : null)).filter((r): r is string => !!r);
  const homeReal = real(home);
  const dataReal = real(deps.config.dataDir) ?? deps.config.dataDir;
  const attach = deps.media.filesDir;

  async function resolve(p: string): Promise<string | null> {
    const rp = await fsp.realpath(p).catch(() => null);
    if (!rp) return null;
    // 附件目录先判断：它在隐藏目录 ~/.agent-mini 下面，不先放行就会被「隐藏目录不给」拦掉；里面的 .up-* 是还没传完的临时文件
    if (inside(rp, attach)) return rp.slice(attach.length).split('/').some((s) => s.startsWith('.')) ? null : rp;
    // 数据目录里的其余东西（auth.json 口令、tls 私钥、config / state、分享快照）一律不给
    if (inside(rp, dataReal)) return null;
    const root = roots.find((r) => inside(rp, r));
    if (!root) return null;
    const segs = rp.slice(root.length).split('/').filter(Boolean);
    if (segs.some((s) => s.startsWith('.')) || (root === homeReal && segs[0] === 'Library')) return null;
    return rp;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return void res.end(); }
    const u = new URL(req.url || '/', 'http://x');
    if (!u.pathname.startsWith('/f/')) { res.writeHead(404); return void res.end('not found'); }
    let p: string;
    try { p = decodeURIComponent(u.pathname.slice(2)); } catch { res.writeHead(400); return void res.end(); }
    p = unTilde(p, home);
    const head = req.method === 'HEAD';
    let rp = await resolve(p);
    let st = rp && await fsp.stat(rp).catch(() => null);
    if (rp && st && st.isDirectory()) {
      if (!u.pathname.endsWith('/')) { res.writeHead(301, { Location: u.pathname + '/' + u.search }); return void res.end(); }
      rp = await resolve(path.join(rp, 'index.html'));
      st = rp && await fsp.stat(rp).catch(() => null);
    }
    const type = rp && st && st.isFile() ? mimeOf(rp) : undefined;
    if (!rp || !st || !type) {
      if (u.searchParams.has('view')) {
        res.writeHead(404, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        });
        return void res.end(docPage({ name: path.basename(p), text: '文件不在了', ext: 'md' }));
      }
      res.writeHead(404); return void res.end('not found');
    }
    const lm = st.mtime.toUTCString();
    const h: Record<string, string | number> = {
      'Content-Type': type, 'Cache-Control': 'no-cache', 'Last-Modified': lm, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    };

    // ?view：md / txt / csv 排成一张静态页（装在聊天页的 iframe 里）；?view=<后端 id> 用那个后端的配色
    if (u.searchParams.has('view') && DOC_EXT.test(rp) && st.size <= 1e6) {
      const v = u.searchParams.get('view') || '';
      const backend = /^[\w-]{1,32}$/.test(v) && v !== '1' ? v : undefined;
      const html = docPage({ name: path.basename(p), text: await fsp.readFile(rp, 'utf8'), ext: path.extname(rp).slice(1).toLowerCase(), backend });
      const buf = await gzip(html);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': buf.length, 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'",
      });
      return void res.end(head ? undefined : buf);
    }
    if (u.searchParams.has('dl')) h['Content-Disposition'] = `attachment; filename*=UTF-8''${encName(path.basename(p))}`;
    // 上传的附件来路不明：网页 / SVG / XML 放沙箱里打开（不跑脚本、不同源），读不到文件端口上的任何东西。
    // PDF、音视频不加（沙箱里 Chrome 的 PDF 查看器打不开）
    if (inside(rp, attach) && /html|svg|xml/.test(type)) h['Content-Security-Policy'] = 'sandbox';
    if (req.headers['if-modified-since'] === lm && !req.headers.range) { res.writeHead(304, h); return void res.end(); }

    const size = st.size, m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (m && (m[1] || m[2])) {
      const a = m[1] ? +m[1] : Math.max(0, size - +m[2]!);
      const b = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
      if (a > b || a >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return void res.end(); }
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${b}/${size}`, 'Content-Length': b - a + 1 });
      if (head) return void res.end();
      return pipeFile(rp, res, { start: a, end: b });
    }
    // 网页类文本压一下，走中转时快不少
    if (/^(text\/|application\/(json|javascript)|image\/svg)/.test(type) && size < 8e6 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      const buf = await gzip(await fsp.readFile(rp));
      res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': buf.length, Vary: 'Accept-Encoding' });
      return void res.end(head ? undefined : buf);
    }
    res.writeHead(200, { ...h, 'Content-Length': size });
    if (head) return void res.end();
    pipeFile(rp, res);
  }

  return { resolve, handle };
}
