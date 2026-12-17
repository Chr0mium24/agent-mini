// 起一个真的服务（假适配器 + 临时数据目录 + 127.0.0.1 随机端口），测试用 req() 发真的 HTTP 请求。
import './env.ts';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Adapter } from '../../src/adapters/types.ts';
import type { Config } from '../../src/contracts.ts';
import { createApp } from '../../src/main.ts';
import type { App } from '../../src/main.ts';
import { createFake } from './adapter.ts';
import type { FakeAdapter } from './adapter.ts';
import { HOME } from './env.ts';

export { HOME };

export interface Res { status: number; headers: http.IncomingHttpHeaders; body: Buffer; text(): string; json<T = Record<string, unknown>>(): T }
export interface ReqOpts { method?: string; headers?: Record<string, string>; body?: string | Buffer | object; cookie?: boolean | string; port?: number }

export interface Harness {
  app: App;
  fake: FakeAdapter;
  dataDir: string;
  publicDir: string;
  port: number;
  filePort: number;
  token: string;
  cookie: string;
  /** 主端口请求；默认带登录 cookie，cookie:false 不带 */
  req(p: string, o?: ReqOpts): Promise<Res>;
  /** 文件端口请求 */
  freq(p: string, o?: ReqOpts): Promise<Res>;
  /** 订阅 SSE，收到的事件都记在 events 里 */
  sse(p: string, o?: { cookie?: boolean }): Promise<Sse>;
  /** 发消息，返回 /api/send 的 JSON */
  send(body: object): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}
export interface Sse {
  events: Record<string, unknown>[];
  /** 等到出现满足条件的事件（超时抛错） */
  wait(pred: (e: Record<string, unknown>) => boolean, ms?: number): Promise<Record<string, unknown>>;
  close(): void;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function request(port: number, p: string, o: ReqOpts, cookie: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...o.headers };
    if (o.cookie !== false && !('cookie' in headers)) headers.cookie = typeof o.cookie === 'string' ? o.cookie : cookie;
    if (!headers.cookie) delete headers.cookie;
    let payload: string | Buffer | undefined;
    if (o.body !== undefined) {
      if (typeof o.body === 'string' || Buffer.isBuffer(o.body)) payload = o.body;
      else { payload = JSON.stringify(o.body); headers['content-type'] ??= 'application/json'; }
    }
    const method = o.method ?? (payload === undefined ? 'GET' : 'POST');
    const r = http.request({ host: '127.0.0.1', port: o.port ?? port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        let body = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
        const text = () => body.toString('utf8');
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text, json: <T>() => JSON.parse(text()) as T });
      });
    });
    r.on('error', reject);
    r.end(payload);
  });
}

export interface StartOpts {
  config?: Partial<Config>;
  adapters?: Adapter[];
  /** 要放进 public/ 的文件（相对路径 → 内容）；默认有 index.html、manifest.json、图标、js/app.js */
  publicFiles?: Record<string, string | Buffer>;
  /** 不登录，cookie 留空 */
  noLogin?: boolean;
  fake?: { ultra?: boolean; quota?: boolean; panels?: boolean };
  /** 数据目录放在指定位置（默认临时目录）；测「数据目录在 home 里面」时用 */
  dataDir?: string;
  adapterName?: string;
}

export const INDEX_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>
<script nonce="__NONCE__">window.BOOT = __BOOT__; window.BUILD = '__BUILD__';</script>
<script type="module" src="/a/__BUILD__/js/app.js"></script></body></html>`;

export async function startServer(o: StartOpts = {}): Promise<Harness> {
  const rawDataDir = o.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'am-data-'));
  fs.mkdirSync(rawDataDir, { recursive: true, mode: 0o700 });
  const dataDir = fs.realpathSync(rawDataDir);   // 主体里数据目录按真实路径比较
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-public-'));
  const files: Record<string, string | Buffer> = {
    'index.html': INDEX_HTML,
    'manifest.json': JSON.stringify({ name: 'x', start_url: '/', icons: [{ src: '/icon-192.png', sizes: '192x192' }] }),
    'icon-192.png': Buffer.from('89504e470d0a1a0a', 'hex'),
    'js/app.js': 'export const x = 1;\n'.repeat(200),
    'css/app.css': 'body{margin:0}\n'.repeat(200),
    'heif.wasm': Buffer.alloc(4000, 7),
    ...o.publicFiles,
  };
  for (const [rel, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(publicDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(publicDir, rel), data);
  }
  const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-fake-'));
  const fake = createFake({ dir: fakeDir, name: o.adapterName, ...o.fake });
  const config: Config = {
    dataDir, listen: [{ host: '127.0.0.1', port: 0, filePort: 0 }], publicUrls: [], allowIPs: [],
    name: 'test-mini', cookie: 'am_test', shareDays: 7, backends: null,
    ...o.config,
  };
  const app = createApp(config, { adapters: o.adapters ?? [fake], publicDir });
  const [info] = await app.listen();
  const h: Harness = {
    app, fake, dataDir, publicDir, port: info!.port, filePort: info!.filePort, token: app.auth.token, cookie: '',
    req: (p, ro = {}) => request(h.port, p, ro, h.cookie),
    freq: (p, ro = {}) => request(h.filePort, p, ro, h.cookie),
    async sse(p, so = {}) {
      const events: Record<string, unknown>[] = [];
      let waiters: (() => void)[] = [];
      const req = http.get({ host: '127.0.0.1', port: h.port, path: p, headers: so.cookie === false ? {} : { cookie: h.cookie } });
      const res = await new Promise<http.IncomingMessage>((ok, no) => { req.on('response', ok); req.on('error', no); });
      let buf = '';
      res.on('data', (c: Buffer) => {
        buf += c.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          if (line) events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
        }
        waiters.forEach((w) => w());
      });
      res.on('error', () => {});
      return {
        events,
        close: () => req.destroy(),
        wait(pred, ms = 5000) {
          return new Promise((ok, no) => {
            const check = () => { const e = events.find(pred); if (e) { clearTimeout(t); waiters = waiters.filter((w) => w !== check); ok(e); } };
            const t = setTimeout(() => no(new Error('等事件超时，已收到：' + JSON.stringify(events))), ms);
            waiters.push(check); check();
          });
        },
      };
    },
    async send(body) { return (await h.req('/api/send', { body })).json(); },
    async close() {
      app.runs.stopAll();
      for (const p of fake.procs.values()) p.kill('SIGKILL');
      await sleep(60);
      await app.close();
      for (const d of [dataDir, publicDir, fakeDir]) fs.rmSync(d, { recursive: true, force: true });
    },
  };
  if (!o.noLogin) {
    const r = await request(h.port, `/?k=${h.token}`, { cookie: false }, '');
    const sc = r.headers['set-cookie']?.[0] ?? '';
    h.cookie = sc.split(';')[0]!;
  }
  return h;
}

/** 一张能解码的 PNG（noise = true 用随机像素，压不小，做「大图」） */
export function makePng(w: number, h: number, noise = false): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = w * 3;
  const raw = Buffer.alloc((row + 1) * h);
  for (let y = 0; y < h; y++) {
    if (noise) for (let x = 0; x < row; x++) raw[y * (row + 1) + 1 + x] = Math.floor(Math.random() * 256);
    else raw.fill(120, y * (row + 1) + 1, (y + 1) * (row + 1));
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
