// 真的起 node src/main.ts 子进程：命令行、配置报错的退出码、--url 不占端口、优雅退出。
// 子进程的 HOME 和 PATH 都指到空的地方：没有任何 CLI，主体照样要能起来（页面会说要装什么）。
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const MAIN = path.join(import.meta.dirname, '..', '..', 'src', 'main.ts');

function tmp(config?: object): { dir: string; env: NodeJS.ProcessEnv; clean(): void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-main-'));
  if (config) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  const env = { PATH: '/nonexistent', HOME: dir, AGENT_MINI_HOME: path.join(dir, 'data') };
  return { dir, env, clean: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const run = (args: string[], env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [MAIN, ...args], { env, encoding: 'utf8', timeout: 20000 });
const freePort = () => new Promise<number>((ok) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => ok(p));
  });
});

describe('命令行', () => {
  it('--url：只打印登录链接就退出，两次口令一样，不占端口（端口被别人占着也行）', async () => {
    const t = tmp();
    const dataDir = t.env.AGENT_MINI_HOME!;
    fs.mkdirSync(dataDir, { recursive: true });
    const port = await freePort(), filePort = await freePort();
    fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ port, filePort }));
    const blocker = net.createServer().listen(port, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    try {
      const a = run(['--url'], t.env), b = run(['--url'], t.env);
      assert.equal(a.status, 0, a.stderr);
      assert.match(a.stdout.trim(), new RegExp(`^http://127\\.0\\.0\\.1:${port}/\\?k=[A-Za-z0-9_-]{24}$`));
      assert.equal(a.stdout, b.stdout);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'auth.json'), 'utf8')).token, a.stdout.trim().split('k=')[1]);
      assert.equal(fs.statSync(path.join(dataDir, 'auth.json')).mode & 0o777, 0o600);
    } finally { blocker.close(); t.clean(); }
  });

  it('--url 把 publicUrls 也列出来；文件服务在别的域名时多给一条', () => {
    const t = tmp({ publicUrls: [{ url: 'https://mini.example.com', files: 'https://files.example.net' }] });
    fs.mkdirSync(t.env.AGENT_MINI_HOME!, { recursive: true });
    fs.renameSync(path.join(t.dir, 'config.json'), path.join(t.env.AGENT_MINI_HOME!, 'config.json'));
    try {
      const lines = run(['--url'], t.env).stdout.trim().split('\n');
      assert.equal(lines.length, 3);
      assert.ok(lines[1]!.startsWith('https://mini.example.com/?k='));
      assert.ok(lines[2]!.startsWith('https://files.example.net/?k='));
    } finally { t.clean(); }
  });

  it('配置写错：退出码 2，一句人话，不起服务；不认识的参数同样', () => {
    const t = tmp();
    fs.mkdirSync(t.env.AGENT_MINI_HOME!, { recursive: true });
    fs.writeFileSync(path.join(t.env.AGENT_MINI_HOME!, 'config.json'), '{ "prot": 3020 }');
    try {
      const r = run([], t.env);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /配置有问题：.*config\.json：顶层里有不认识的字段 "prot"/);
      assert.ok(!/at .*\.ts:\d+/.test(r.stderr), '不是堆栈');
      fs.writeFileSync(path.join(t.env.AGENT_MINI_HOME!, 'config.json'), '{ not json');
      assert.equal(run([], t.env).status, 2);
      const r2 = run(['--nope'], t.env);
      assert.equal(r2.status, 2);
      assert.match(r2.stderr, /不认识的参数 --nope/);
    } finally { t.clean(); }
  });

  it('不认识的后端名：配置错误，退出码 1，说明有哪些后端', async () => {
    const port = await freePort(), filePort = await freePort();
    const t = tmp();
    fs.mkdirSync(t.env.AGENT_MINI_HOME!, { recursive: true });
    fs.writeFileSync(path.join(t.env.AGENT_MINI_HOME!, 'config.json'), JSON.stringify({ port, filePort, backends: { gpt9: {} } }));
    try {
      const r = run([], t.env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /backends\.gpt9：不认识这个后端（有：claude、codex、pi）/);
    } finally { t.clean(); }
  });

  it('端口被占：说清是哪个，退出码 1', async () => {
    const port = await freePort(), filePort = await freePort();
    const t = tmp();
    fs.mkdirSync(t.env.AGENT_MINI_HOME!, { recursive: true });
    fs.writeFileSync(path.join(t.env.AGENT_MINI_HOME!, 'config.json'), JSON.stringify({ port, filePort }));
    const blocker = net.createServer().listen(port, '127.0.0.1');
    await new Promise((r) => blocker.once('listening', r));
    try {
      const r = run([], t.env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, new RegExp(`127\\.0\\.0\\.1:${port} 已经被占用了`));
    } finally { blocker.close(); t.clean(); }
  });
});

describe('真的起一份', () => {
  it('没有任何 CLI 也能起；第一次打印登录链接、之后不打印；SIGTERM 优雅退出', async () => {
    const t = tmp();
    const port = await freePort(), filePort = await freePort();
    fs.mkdirSync(t.env.AGENT_MINI_HOME!, { recursive: true });
    fs.writeFileSync(path.join(t.env.AGENT_MINI_HOME!, 'config.json'), JSON.stringify({ port, filePort }));
    const started: ReturnType<typeof spawn>[] = [];
    const start = async () => {
      const p = spawn(process.execPath, [MAIN], { env: t.env, stdio: ['ignore', 'pipe', 'pipe'] });
      started.push(p);
      let out = '';
      p.stdout.on('data', (c: Buffer) => { out += c; });
      p.stderr.on('data', (c: Buffer) => { out += c; });
      const t0 = Date.now();
      while (!/登录链接/.test(out)) { if (Date.now() - t0 > 15000) throw new Error('没起来：' + out); await new Promise((r) => setTimeout(r, 50)); }
      return { p, out: () => out };
    };
    const get = (p: string, cookie?: string) => new Promise<{ status: number; body: string }>((ok, no) => {
      http.get({ host: '127.0.0.1', port, path: p, headers: cookie ? { cookie } : {} }, (res) => {
        let b = ''; res.on('data', (c: Buffer) => { b += c; }); res.on('end', () => ok({ status: res.statusCode ?? 0, body: b }));
      }).on('error', no);
    });
    const exit = (p: ReturnType<typeof spawn>) => new Promise<number | null>((ok) => { p.once('exit', (c) => ok(c)); p.kill('SIGTERM'); });
    try {
      const a = await start();
      assert.match(a.out(), /后端：（一个都没找到/);
      const m = /(http:\/\/127\.0\.0\.1:\d+)\/\?k=([A-Za-z0-9_-]{24})/.exec(a.out());
      assert.ok(m, '第一次启动打印登录链接');
      assert.equal((await get('/api/sessions')).status, 401);
      const login = await new Promise<http.IncomingMessage>((ok, no) => http.get(`${m![1]}/?k=${m![2]}`, ok).on('error', no));
      assert.equal(login.statusCode, 303);
      const cookie = String(login.headers['set-cookie']?.[0]).split(';')[0]!;
      const list = await get('/api/sessions', cookie);
      assert.equal(list.status, 200);
      assert.deepEqual(JSON.parse(list.body), { items: [], folders: [{ cwd: t.dir, l: '~' }], backends: [], quota: {} });
      const page = await get('/', cookie);
      assert.equal(page.status, 200, '自带的 public/index.html 在');
      assert.match(page.body, /"backends":\[\]/);
      assert.ok(!/__(BOOT|BUILD|NONCE)__/.test(page.body));
      assert.equal(await exit(a.p), 0);
      // 第二次：口令还是原来的，不再把它打到日志里
      const b = await start();
      assert.ok(!b.out().includes(m![2]!), '重启不打印口令');
      assert.match(b.out(), /npm run url/);
      assert.equal((await get('/api/sessions', cookie)).status, 200, '重启后设备 cookie 仍然有效');
      assert.equal(await exit(b.p), 0);
    } finally { for (const p of started) p.kill('SIGKILL'); t.clean(); }
  });
});
