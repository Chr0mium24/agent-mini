// 入口：读配置、建各模块并接线、开监听、打印登录链接。模块之间不放全局单例，都在这里用 create*(deps) 接起来。
//   node src/main.ts          启动
//   node src/main.ts --url    只打印登录链接就退出（服务可能正在跑，不去占端口）
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { Adapter, AdapterHost, CreateAdapter } from './adapters/types.ts';
import { REGISTRY } from './adapters/index.ts';
import { createAuth } from './auth.ts';
import type { Auth } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import type { Config, Listen } from './contracts.ts';
import { createFiles } from './files.ts';
import { createPanels } from './panels/index.ts';
import { createHttp } from './http.ts';
import type { Http } from './http.ts';
import { createMedia } from './media.ts';
import { createRunTable, createRuns } from './runs.ts';
import type { Runs } from './runs.ts';
import { createSessions } from './sessions.ts';
import { createShares } from './share.ts';
import { createState, ensureDataDir } from './state.ts';
import type { Media, Panels, Sessions, Shares, State } from './contracts.ts';

const RT = { requestTimeout: 30 * 60e3 };   // 大附件走慢链路要传很久，Node 默认 5 分钟就 408
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** 登记表里的后端：没写配置就按装了什么开什么；写了 enabled:false 的关掉；options 原样给适配器 */
export function createAdapters(config: Config, state: State, media: Media, registry: Record<string, CreateAdapter> = REGISTRY): Adapter[] {
  for (const id of Object.keys(config.backends ?? {})) {
    if (!registry[id]) throw new ConfigError(`backends.${id}：不认识这个后端（有：${Object.keys(registry).join('、')}）`);
  }
  const out: Adapter[] = [];
  for (const [id, create] of Object.entries(registry)) {
    const options = config.backends?.[id] ?? {};
    if (options.enabled === false) continue;
    const memo = (state.data.memo[id] ??= {});
    const host: AdapterHost = {
      options, putImage: media.putImage,
      memo: { get: <T>(key: string) => memo[key] as T | undefined, set(key, value) { memo[key] = value; state.save(); } },
    };
    try {
      const a = create(host);
      if (a.id !== id) throw new Error(`适配器的 id 是 ${a.id}，登记表里写的是 ${id}`);
      if (a.available()) out.push(a); else console.log(`后端 ${id}：没找到，跳过`);
    } catch (e) {
      // 自己写了配置的，错了要让人知道；自动检测的出错就跳过这一个，别拖垮别的
      if (config.backends?.[id]) throw new ConfigError(`backends.${id}：${(e as Error).message}`);
      console.warn(`后端 ${id}：起不来，跳过（${(e as Error).message}）`);
    }
  }
  return out;
}

export interface ListenInfo { host: string; port: number; filePort: number; tls: boolean }
export interface App {
  auth: Auth; state: State; sessions: Sessions; runs: Runs; media: Media; shares: Shares; panels: Panels; http: Http;
  adapters: Adapter[];
  listen(): Promise<ListenInfo[]>;
  close(): Promise<void>;
}
export interface AppOptions {
  /** 测试用：不走登记表，直接给适配器 */
  adapters?: Adapter[];
  publicDir?: string;
  /** 证书文件变没变，多久看一次（毫秒，默认 10 分钟）；测试里调短 */
  tlsCheckMs?: number;
}

export function createApp(config: Config, o: AppOptions = {}): App {
  ensureDataDir(config.dataDir);
  const state = createState(config.dataDir);
  const media = createMedia({ dataDir: config.dataDir });
  const auth = createAuth({ config });
  const adapters = o.adapters ?? createAdapters(config, state, media);
  const table = createRunTable();
  const sessions = createSessions({ adapters, state, table });
  const files = createFiles({ config, media });
  // 面板要往会话的 SSE 推事件，runs 要向面板要这一轮的 MCP 入口：互相要，所以事件走一个先占位、后接上的小转手
  const bus = { emit: (_id: string, _ev: object): void => {} };
  const panels = createPanels({ dataDir: config.dataDir, resolveFile: files.resolve, emit: (id, ev) => bus.emit(id, ev) });
  const runs = createRuns({ state, sessions, media, table, panels });
  bus.emit = runs.emit;
  const shares = createShares({ config, state, read: sessions.read, resolveFile: files.resolve, media, hostOk: auth.hostOk });
  const publicDir = o.publicDir ?? path.join(import.meta.dirname, '..', 'public');
  const web = createHttp({ config, auth, state, sessions, runs, media, files, shares, panels, publicDir });

  const servers: Server[] = [];
  const timers: NodeJS.Timeout[] = [];

  const readTls = (l: Listen) => {
    try { return { cert: fs.readFileSync(l.tls!.cert), key: fs.readFileSync(l.tls!.key) }; }
    catch (e) { throw new ConfigError(`读不了证书文件（${l.tls!.cert} / ${l.tls!.key}）：${(e as Error).message}`); }
  };
  const sumOf = (t: { cert: Buffer; key: Buffer }) => crypto.createHash('sha256').update(t.cert).update(t.key).digest('hex');

  function bind(server: Server, host: string, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        const why = e.code === 'EADDRINUSE' ? `${host}:${port} 已经被占用了`
          : e.code === 'EADDRNOTAVAIL' ? `这台机器上没有地址 ${host}`
          : `监听 ${host}:${port} 失败：${e.message}`;
        reject(new ConfigError(why));
      });
      server.listen(port, host, () => { const a = server.address(); resolve(typeof a === 'object' && a ? a.port : port); });
    });
  }

  async function listen(): Promise<ListenInfo[]> {
    const infos: ListenInfo[] = [];
    try {
      await panels.listen();   // 面板的 MCP 服务：随机端口、只绑 127.0.0.1
      for (const l of config.listen) {
        const tls = l.tls ? readTls(l) : null;
        const make = (h: Http['main']) => (tls ? https.createServer({ ...tls, ...RT }, h) : http.createServer(RT, h));
        const mainSrv = make(web.main), fileSrv = make(web.files);
        servers.push(mainSrv, fileSrv);
        const port = await bind(mainSrv, l.host, l.port);
        const filePort = await bind(fileSrv, l.host, l.filePort);
        // 起来之后的服务器错误（句柄用完之类）只记一笔：没有监听者的 'error' 会直接让进程崩
        for (const srv of [mainSrv, fileSrv]) srv.on('error', (e) => console.error('server error', e));
        l.port = port; l.filePort = filePort;   // 配成 0（让系统挑）的，挑完把真端口回填：页面要用、登录链接也要用
        infos.push({ host: l.host, port, filePort, tls: !!tls });
        if (!tls && !LOOPBACK.has(l.host)) console.warn(`${l.host}:${port} 是明文 HTTP，只在可信网络里用（或者配 tls、前面放反代）`);
        if (tls) {
          // 证书（如 Let's Encrypt 的短期证书）续期后文件会变：每 10 分钟看一眼，变了就热换，不用重启
          let sum = sumOf(tls);
          timers.push(setInterval(() => {
            try {
              const t = readTls(l), s = sumOf(t);
              if (s === sum) return;
              (mainSrv as https.Server).setSecureContext(t);
              (fileSrv as https.Server).setSecureContext(t);
              sum = s;
              console.log(`证书已更新（${l.host}:${port}）`);
            } catch (e) { console.warn('证书重新读取失败，10 分钟后再试：', (e as Error).message); }
          }, o.tlsCheckMs ?? 600e3).unref());
        }
      }
    } catch (e) { await close(); throw e; }
    // 过期的分享快照：启动时扫一遍，之后每小时一遍
    const sweep = () => shares.sweep().catch((e: Error) => console.warn('share sweep', e.message));
    void sweep();
    timers.push(setInterval(sweep, 3600e3).unref());
    return infos;
  }

  async function close(): Promise<void> {
    for (const t of timers.splice(0)) clearInterval(t);
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((done) => { s.close(() => done()); s.closeAllConnections(); })));
    await panels.close();
    await state.flush();
  }

  return { auth, state, sessions, runs, media, shares, panels, http: web, adapters, listen, close };
}

/** 登录链接：每个监听一个（监听 0.0.0.0 就按这台机器的各个地址展开），加上 publicUrls */
export function loginUrls(config: Config, token: string): string[] {
  const out: string[] = [];
  for (const l of config.listen) {
    const scheme = l.tls ? 'https' : 'http';
    let hosts = [l.host];
    if (l.host === '0.0.0.0' || l.host === '::') {
      const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === 'IPv4').map((a) => a!.address);
      hosts = addrs.length ? addrs : ['127.0.0.1'];
    }
    for (const h of hosts) out.push(`${scheme}://${h.includes(':') ? `[${h}]` : h}:${l.port}/?k=${token}`);
  }
  for (const p of config.publicUrls) {
    out.push(`${p.url}/?k=${token}`);
    // 文件服务在另一个域名上时，cookie 不会跟过去，要在那边也登录一次
    if (p.files && new URL(p.files).hostname !== new URL(p.url).hostname) out.push(`${p.files}/?k=${token}`);
  }
  return out;
}

const SOCKET_ERR = new Set(['ECONNRESET', 'EPIPE', 'ERR_STREAM_DESTROYED', 'ECONNABORTED', 'ERR_STREAM_WRITE_AFTER_END']);

async function main(argv: string[]): Promise<void> {
  const die = (msg: string, code = 1): never => { console.error(msg); process.exit(code); };
  const known = new Set(['--url']);
  const bad = argv.find((a) => !known.has(a));
  if (bad) die(`不认识的参数 ${bad}\n用法：node src/main.ts [--url]`, 2);

  let config: Config;
  try { config = loadConfig(); } catch (e) { return die(e instanceof ConfigError ? `配置有问题：${e.message}` : String(e), 2); }

  if (argv.includes('--url')) {
    ensureDataDir(config.dataDir);
    const auth = createAuth({ config });
    for (const u of loginUrls(config, auth.token)) console.log(u);
    return;
  }

  let app: App, infos: ListenInfo[];
  try { app = createApp(config); infos = await app.listen(); }
  catch (e) { return die(e instanceof ConfigError ? `启动失败：${e.message}` : e instanceof Error ? `启动失败：${e.stack ?? e.message}` : String(e)); }

  console.log(`agent-mini 已启动  数据目录 ${config.dataDir}`);
  console.log(`后端：${app.adapters.map((a) => a.id).join('、') || `（一个都没找到：装好其中一个 CLI 再重启，支持 ${Object.keys(REGISTRY).join(' / ')}）`}`);
  for (const i of infos) console.log(`  ${i.tls ? 'https' : 'http'}://${i.host}:${i.port}   文件 :${i.filePort}`);
  // 口令只在第一次生成时打印，不让它每次重启都写进日志；之后用 npm run url
  if (app.auth.created) { console.log('登录链接（打开一次就换成设备 cookie）：'); for (const u of loginUrls(config, app.auth.token)) console.log('  ' + u); }
  else console.log('登录链接：在电脑上跑 npm run url');

  let stopping = false;
  const shutdown = async (code: number) => {
    if (stopping) return;
    stopping = true;
    app.runs.stopAll();   // 让在跑的 CLI 收尾（它们会把会话文件写完整）
    const t0 = Date.now();
    while (app.runs.table.runs.size && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 50));
    await app.close().catch(() => {});
    process.exit(code);
  };
  process.on('SIGTERM', () => void shutdown(0));
  process.on('SIGINT', () => void shutdown(0));
  // 客户端随时会断：写已经断开的连接不算程序错误。别的未捕获错误是真 bug，记下来、存好盘再退
  process.on('uncaughtException', (e: NodeJS.ErrnoException) => {
    if (e.code && SOCKET_ERR.has(e.code)) return void console.warn('连接错误（已忽略）：', e.code);
    console.error('uncaughtException', e);
    void shutdown(1);
  });
  process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
}

if (import.meta.main) await main(process.argv.slice(2));
