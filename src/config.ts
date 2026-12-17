// 配置：类型在 contracts.ts，这里管读文件、填默认值、校验。
// 校验不通过就抛 ConfigError，message 是给人看的一句话；main.ts 打印后退出。
// 不认识的字段一律报错：写错了字段名却被静默忽略，比启动失败更难查。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config, Listen, TlsFiles } from './contracts.ts';

export class ConfigError extends Error {}

export function dataDirOf(env: NodeJS.ProcessEnv = process.env): string {
  const d = env.AGENT_MINI_HOME;
  return d ? path.resolve(d.replace(/^~(?=\/|$)/, os.homedir())) : path.join(os.homedir(), '.agent-mini');
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function checkKeys(o: Obj, allowed: string[], where: string): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw new ConfigError(`${where}里有不认识的字段 "${k}"（能写的有：${allowed.join('、')}）`);
  }
}
function int(v: unknown, where: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ConfigError(`${where} 要是 ${min}–${max} 的整数`);
  return v;
}
function str(v: unknown, where: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new ConfigError(`${where} 要是一段非空的文字`);
  return v.trim();
}

function tlsOf(v: unknown, where: string, dataDir: string): TlsFiles {
  if (!isObj(v)) throw new ConfigError(`${where} 要写成 { "cert": "…", "key": "…" }`);
  checkKeys(v, ['cert', 'key'], where);
  // 相对路径按数据目录算，免得和启动时所在的目录有关；~ 照常展开
  const p = (x: unknown, k: string) => path.resolve(dataDir, str(x, `${where}.${k}`).replace(/^~(?=\/|$)/, os.homedir()));
  return { cert: p(v.cert, 'cert'), key: p(v.key, 'key') };
}

function listenOf(o: Obj, where: string, dataDir: string): Listen {
  const host = o.host === undefined ? '127.0.0.1' : str(o.host, `${where}host`);
  if (o.port === undefined) throw new ConfigError(`${where}port 没写`);
  const port = int(o.port, `${where}port`, 1, 65535);
  const filePort = o.filePort === undefined ? port + 2 : int(o.filePort, `${where}filePort`, 1, 65535);
  const l: Listen = { host, port, filePort };
  if (o.tls !== undefined) l.tls = tlsOf(o.tls, `${where}tls`, dataDir);
  return l;
}

function urlOf(v: unknown, where: string): string {
  const s = str(v, where);
  let u: URL;
  try { u = new URL(s); } catch { throw new ConfigError(`${where} 不是一个网址：${s}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ConfigError(`${where} 要以 http:// 或 https:// 开头`);
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw new ConfigError(`${where} 只写到端口，后面不要带路径：${s}`);
  return u.origin;
}

/** raw = config.json 解析出来的值（没有这个文件就传 {}） */
export function parseConfig(raw: unknown, dataDir: string): Config {
  if (!isObj(raw)) throw new ConfigError('config.json 最外层要是一个 { } 对象');
  const top = ['host', 'port', 'filePort', 'tls', 'listen', 'publicUrls', 'allowIPs', 'name', 'cookie', 'shareDays', 'backends'];
  checkKeys(raw, top, '顶层');

  const first = listenOf({ host: raw.host, port: raw.port === undefined ? 3020 : raw.port, filePort: raw.filePort, tls: raw.tls }, '顶层的 ', dataDir);
  const listen: Listen[] = [first];
  if (raw.listen !== undefined) {
    if (!Array.isArray(raw.listen)) throw new ConfigError('listen 要是一个数组');
    raw.listen.forEach((e, i) => {
      const where = `listen[${i}]`;
      if (!isObj(e)) throw new ConfigError(`${where} 要是一个 { } 对象`);
      checkKeys(e, ['host', 'port', 'filePort', 'tls'], where);
      listen.push(listenOf(e, `${where}.`, dataDir));
    });
  }
  // 两个监听占同一个 host:port 会在启动时报一个看不懂的 EADDRINUSE，这里先说清楚
  const seen = new Set<string>();
  for (const l of listen) {
    for (const p of [l.port, l.filePort]) {
      const k = `${l.host}:${p}`;
      if (seen.has(k)) throw new ConfigError(`端口重复了：${k}（port、filePort 和 listen 里的各个端口不能相同）`);
      seen.add(k);
    }
  }

  const publicUrls: Config['publicUrls'] = [];
  if (raw.publicUrls !== undefined) {
    if (!Array.isArray(raw.publicUrls)) throw new ConfigError('publicUrls 要是一个数组');
    raw.publicUrls.forEach((e, i) => {
      const where = `publicUrls[${i}]`;
      if (!isObj(e)) throw new ConfigError(`${where} 要写成 { "url": "https://…", "files": "https://…" }`);
      checkKeys(e, ['url', 'files'], where);
      publicUrls.push({ url: urlOf(e.url, `${where}.url`), files: e.files === undefined || e.files === null ? null : urlOf(e.files, `${where}.files`) });
    });
  }

  let allowIPs: string[] = [];
  if (raw.allowIPs !== undefined) {
    if (!Array.isArray(raw.allowIPs) || raw.allowIPs.some((x) => typeof x !== 'string' || !x)) throw new ConfigError('allowIPs 要是一个字符串数组');
    allowIPs = raw.allowIPs as string[];
  }

  const name = raw.name === undefined ? 'agent-mini' : str(raw.name, 'name').slice(0, 60);
  // cookie 名只能是 token 字符；同一个域名 / IP 上挂几份时要不同，所以默认带上端口
  const cookie = raw.cookie === undefined ? `am_${first.port}` : str(raw.cookie, 'cookie');
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(cookie)) throw new ConfigError('cookie 只能用字母、数字、下划线和短横线，最多 32 个字符');
  let shareDays = 7;
  if (raw.shareDays !== undefined) {
    if (typeof raw.shareDays !== 'number' || !(raw.shareDays > 0) || raw.shareDays > 3650) throw new ConfigError('shareDays 要是 0 到 3650 之间的数');
    shareDays = raw.shareDays;
  }

  let backends: Config['backends'] = null;
  if (raw.backends !== undefined && raw.backends !== null) {
    if (!isObj(raw.backends)) throw new ConfigError('backends 要写成 { "<后端 id>": { … }, … }');
    backends = {};
    for (const [id, v] of Object.entries(raw.backends)) {
      if (!isObj(v)) throw new ConfigError(`backends.${id} 要是一个 { } 对象`);
      if (v.enabled !== undefined && typeof v.enabled !== 'boolean') throw new ConfigError(`backends.${id}.enabled 要是 true 或 false`);
      backends[id] = v;   // 其余字段原样给适配器，由适配器自己校验
    }
  }
  return { dataDir, listen, publicUrls, allowIPs, name, cookie, shareDays, backends };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = dataDirOf(env);
  const file = path.join(dataDir, 'config.json');
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return parseConfig({}, dataDir);   // 没有配置文件也能启动
    throw new ConfigError(`读不了 ${file}：${(e as Error).message}`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new ConfigError(`${file} 不是合法的 JSON：${(e as Error).message}`); }
  try { return parseConfig(raw, dataDir); }
  catch (e) { throw e instanceof ConfigError ? new ConfigError(`${file}：${e.message}`) : e; }
}
