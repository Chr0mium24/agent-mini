import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, dataDirOf, loadConfig, parseConfig } from '../../src/config.ts';

const D = '/data/dir';
const bad = (raw: unknown, re: RegExp) =>
  assert.throws(() => parseConfig(raw, D), (e: unknown) => e instanceof ConfigError && re.test(e.message), JSON.stringify(raw));

describe('配置：默认值', () => {
  it('什么都不写也能起来：127.0.0.1:3020，文件端口 +2，cookie 带端口', () => {
    const c = parseConfig({}, D);
    assert.deepEqual(c, {
      dataDir: D, listen: [{ host: '127.0.0.1', port: 3020, filePort: 3022 }], publicUrls: [], allowIPs: [],
      name: 'agent-mini', cookie: 'am_3020', shareDays: 7, backends: null,
    });
    assert.equal(parseConfig({ port: 4000 }, D).cookie, 'am_4000');
    assert.equal(parseConfig({ port: 4000 }, D).listen[0]!.filePort, 4002);
  });

  it('完整的例子（文档里那份）', () => {
    const c = parseConfig({
      host: '192.0.2.10', port: 3020, filePort: 3030, tls: { cert: '/p/cert.pem', key: 'k.pem' },
      listen: [{ host: '127.0.0.1', port: 3025, filePort: 3026, tls: { cert: '~/c.pem', key: '/k.pem' } }],
      publicUrls: [{ url: 'https://mini.example.com/', files: 'https://mini-files.example.com' }, { url: 'http://192.0.2.1:8080' }],
      allowIPs: ['192.0.2.7'], name: ' 书房 ', cookie: 'am_x', shareDays: 3,
      backends: { claude: { bin: '/p/claude', permissionMode: 'auto' }, pi: { enabled: false, models: [['a/b', 'B']] } },
    }, D);
    assert.deepEqual(c.listen[0], { host: '192.0.2.10', port: 3020, filePort: 3030, tls: { cert: '/p/cert.pem', key: path.resolve(D, 'k.pem') } });
    assert.equal(c.listen[1]!.tls!.cert, path.join(os.homedir(), 'c.pem'));
    assert.deepEqual(c.publicUrls, [
      { url: 'https://mini.example.com', files: 'https://mini-files.example.com' },
      { url: 'http://192.0.2.1:8080', files: null },
    ]);
    assert.equal(c.name, '书房');
    assert.equal(c.shareDays, 3);
    assert.deepEqual(c.backends!.pi, { enabled: false, models: [['a/b', 'B']] });
    assert.deepEqual(c.backends!.claude, { bin: '/p/claude', permissionMode: 'auto' });
  });
});

describe('配置：写错了给一句人话', () => {
  it('不认识的字段（顶层、listen、tls、publicUrls 里）', () => {
    bad({ prot: 3020 }, /顶层里有不认识的字段 "prot"/);
    bad({ listen: [{ host: 'a', port: 1, bogus: 1 }] }, /listen\[0\]里有不认识的字段 "bogus"/);
    bad({ tls: { cert: 'a', key: 'b', ca: 'c' } }, /tls里有不认识的字段 "ca"/);
    bad({ publicUrls: [{ url: 'https://a.example.com', file: 'x' }] }, /不认识的字段 "file"/);
  });

  it('类型不对', () => {
    bad({ port: '3020' }, /port 要是 1–65535 的整数/);
    bad({ port: 0 }, /port/);
    bad({ port: 70000 }, /port/);
    bad({ port: 1.5 }, /port/);
    bad({ host: 5 }, /host 要是一段非空的文字/);
    bad({ host: '' }, /host/);
    bad({ filePort: 'x' }, /filePort/);
    bad({ tls: 'cert.pem' }, /tls 要写成/);
    bad({ tls: { cert: 'a' } }, /tls\.key/);
    bad({ listen: {} }, /listen 要是一个数组/);
    bad({ listen: [{ host: '0.0.0.0' }] }, /listen\[0\]\.port 没写/);
    bad({ listen: ['x'] }, /listen\[0\] 要是/);
    bad({ publicUrls: 'x' }, /publicUrls 要是一个数组/);
    bad({ publicUrls: [{ url: 'mini.example.com' }] }, /不是一个网址/);
    bad({ publicUrls: [{ url: 'ftp://x.example.com' }] }, /http:\/\/ 或 https:\/\//);
    bad({ publicUrls: [{ url: 'https://x.example.com/app' }] }, /不要带路径/);
    bad({ allowIPs: '192.0.2.1' }, /allowIPs 要是一个字符串数组/);
    bad({ allowIPs: [1] }, /allowIPs/);
    bad({ name: 3 }, /name/);
    bad({ cookie: 'a b;c' }, /cookie 只能用/);
    bad({ shareDays: -1 }, /shareDays/);
    bad({ shareDays: '7' }, /shareDays/);
    bad({ backends: [] }, /backends 要写成/);
    bad({ backends: { claude: 'x' } }, /backends\.claude 要是一个/);
    bad({ backends: { claude: { enabled: 'no' } } }, /backends\.claude\.enabled 要是 true 或 false/);
    bad([], /最外层要是一个/);
    bad('x', /最外层要是一个/);
    bad(null, /最外层要是一个/);
  });

  it('端口重复先说清楚', () => {
    bad({ port: 3020, filePort: 3020 }, /端口重复了：127\.0\.0\.1:3020/);
    bad({ port: 3020, listen: [{ host: '127.0.0.1', port: 3022 }] }, /端口重复了：127\.0\.0\.1:3022/);
    assert.doesNotThrow(() => parseConfig({ port: 3020, listen: [{ host: '192.0.2.1', port: 3020 }] }, D));
  });
});

describe('配置：读文件', () => {
  const home = (f?: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-cfg-'));
    if (f !== undefined) fs.writeFileSync(path.join(dir, 'config.json'), f);
    return dir;
  };
  it('AGENT_MINI_HOME 决定数据目录；没有 config.json 用默认', () => {
    const dir = home();
    try {
      assert.equal(dataDirOf({ AGENT_MINI_HOME: dir }), dir);
      assert.equal(dataDirOf({}), path.join(os.homedir(), '.agent-mini'));
      assert.equal(loadConfig({ AGENT_MINI_HOME: dir }).dataDir, dir);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('config.json 不是合法 JSON：说明是哪个文件、哪里错', () => {
    const dir = home('{ "port": 3020, }');
    try {
      assert.throws(
        () => loadConfig({ AGENT_MINI_HOME: dir }),
        (e: unknown) => e instanceof ConfigError && e.message.includes(path.join(dir, 'config.json')) && /不是合法的 JSON/.test(e.message),
      );
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('字段错了：message 带文件路径', () => {
    const dir = home('{ "port": "x" }');
    try {
      assert.throws(
        () => loadConfig({ AGENT_MINI_HOME: dir }),
        (e: unknown) => e instanceof ConfigError && e.message.startsWith(path.join(dir, 'config.json') + '：') && /port 要是/.test(e.message),
      );
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('相对路径的证书按数据目录算', () => {
    const dir = home(JSON.stringify({ tls: { cert: 'tls/c.pem', key: 'tls/k.pem' } }));
    try {
      const c = loadConfig({ AGENT_MINI_HOME: dir });
      assert.equal(c.listen[0]!.tls!.cert, path.join(dir, 'tls/c.pem'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
