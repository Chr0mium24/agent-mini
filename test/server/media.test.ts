import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { imgSize, safeName } from '../../src/media.ts';
import { HOME, makePng, startServer } from '../fakes/harness.ts';

const png = (b: Buffer) => ({ body: b, headers: { 'content-type': 'image/png' } });

describe('图片', () => {
  it('上传 → 内容 sha1 + 宽高；同一张图只存一份；按 sha 取回；缩略图', async () => {
    const h = await startServer();
    try {
      const img = makePng(37, 21);
      const r = await h.req('/api/upload', png(img));
      assert.equal(r.status, 200);
      const j = r.json<{ s: string; w: number; h: number }>();
      assert.match(j.s, /^[0-9a-f]{40}$/);
      assert.deepEqual([j.w, j.h], [37, 21]);
      const again = (await h.req('/api/upload', png(img))).json<{ s: string }>();
      assert.equal(again.s, j.s);
      assert.equal(fs.readdirSync(path.join(h.dataDir, 'img')).filter((n) => n.startsWith(j.s)).length, 1);
      const got = await h.req(`/api/img?s=${j.s}`);
      assert.equal(got.status, 200);
      assert.equal(got.headers['content-type'], 'image/png');
      assert.equal(got.headers['cache-control'], 'private, max-age=31536000, immutable');
      assert.deepEqual(got.body, img);
      // 小图的缩略图就是原图
      assert.deepEqual((await h.req(`/api/img?s=${j.s}&t=1`)).body, img);
      assert.equal((await h.req(`/api/img?s=${'1'.repeat(40)}`)).status, 404);
      assert.equal((await h.req('/api/img?s=../../etc/passwd')).status, 400);
      assert.equal((await h.req('/api/img?s=' + j.s.toUpperCase())).status, 400);
    } finally { await h.close(); }
  });

  it('大图的缩略图：macOS 上是更小的 JPEG；别处安静地退回原图；坏图也退回原图，不重复折腾', async () => {
    const h = await startServer();
    try {
      const big = makePng(300, 200, true);
      assert.ok(big.length > 80 * 1024);
      const { s } = (await h.req('/api/upload', png(big))).json<{ s: string }>();
      const t = await h.req(`/api/img?s=${s}&t=1`);
      assert.equal(t.status, 200);
      if (process.platform === 'darwin') {
        assert.equal(t.headers['content-type'], 'image/jpeg');
        assert.ok(t.body.length < big.length);
        assert.ok(fs.existsSync(path.join(h.dataDir, 'img', `${s}.t.jpg`)));
      } else {
        assert.equal(t.headers['content-type'], 'image/png');
        assert.deepEqual(t.body, big);
        assert.ok(!fs.existsSync(path.join(h.dataDir, 'img', `${s}.t.jpg`)));
      }
      // 头对、里面是垃圾的「大图」：缩略图做不出来就给原图
      const junk = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100 * 1024, 1)]);
      const j = (await h.req('/api/upload', png(junk))).json<{ s: string }>();
      for (let i = 0; i < 2; i++) {
        const r = await h.req(`/api/img?s=${j.s}&t=1`);
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, junk);
      }
    } finally { await h.close(); }
  });

  it('浏览器解不了的格式（HEIC 之类）：能转的转 JPEG，转不了明确报错；格式不是图片 400；太大 413', async () => {
    const h = await startServer();
    try {
      const r = await h.req('/api/upload', { body: Buffer.from('not really heic'), headers: { 'content-type': 'image/heic' } });
      assert.equal(r.status, 400);
      assert.equal(r.json<{ error: string }>().error, '这种图片格式转不了');
      assert.equal((await h.req('/api/upload', { body: Buffer.from('x'), headers: { 'content-type': 'application/pdf' } })).status, 400);
      const huge = await h.req('/api/upload', { body: Buffer.alloc(15e6 + 10), headers: { 'content-type': 'image/png' } });
      assert.equal(huge.status, 413);
      assert.equal(huge.json<{ error: string }>().error, '图片太大');
      // 服务没被这个大请求搞坏
      assert.equal((await h.req('/api/build')).status, 200);
    } finally { await h.close(); }
  });

  it('发消息带图片：传给适配器的是仓库里的真实文件；不存在的 sha 报错', async () => {
    const h = await startServer();
    try {
      const { s } = (await h.req('/api/upload', png(makePng(8, 8)))).json<{ s: string }>();
      const r = await h.send({ cwd: `${HOME}/proj`, text: '看图', images: [s], cid: 'img-0001' });
      assert.ok(r.id);
      const call = h.fake.calls.at(-1)!;
      assert.equal(call.images.length, 1);
      assert.equal(call.images[0]!.mime, 'image/png');
      assert.ok(call.images[0]!.path.startsWith(path.join(h.dataDir, 'img')));
      assert.equal(fs.readFileSync(call.images[0]!.path).length, makePng(8, 8).length);
      const bad = await h.req('/api/send', { body: { cwd: `${HOME}/proj`, text: 'x', images: ['a'.repeat(40)] } });
      assert.equal(bad.status, 400);
      const empty = await h.send({ cwd: `${HOME}/proj`, images: [s] });
      assert.ok(empty.id, '只有图片没有字也行');
    } finally { await h.close(); }
  });

  it('imgSize：PNG / GIF / JPEG / WebP 的宽高；认不出来是 [0,0]', () => {
    assert.deepEqual(imgSize(makePng(5, 9)), [5, 9]);
    const gif = Buffer.from('474946383961' + '0300' + '0200' + '00', 'hex');
    assert.deepEqual(imgSize(gif), [3, 2]);
    // SOI、SOF0（长度 0x11、精度 8、高 7、宽 10）
    const jpg = Buffer.concat([Buffer.from('ffd8ffc00011080007000a', 'hex'), Buffer.alloc(12)]);
    assert.deepEqual(imgSize(jpg), [10, 7]);
    const webp = Buffer.alloc(32);
    webp.write('RIFF', 0); webp.write('WEBP', 8); webp.write('VP8X', 12);
    webp.writeUIntLE(99, 24, 3); webp.writeUIntLE(49, 27, 3);
    assert.deepEqual(imgSize(webp), [100, 50]);
    assert.deepEqual(imgSize(Buffer.from('hello')), [0, 0]);
    assert.deepEqual(imgSize(Buffer.alloc(0)), [0, 0]);
  });
});

describe('附件', () => {
  it('上传 → 原名存进附件目录 → 从文件端口取回（要登录）', async () => {
    const h = await startServer();
    try {
      const content = Buffer.from('列,值\na,1\n');
      const headers = { 'content-type': 'application/octet-stream', 'x-name': encodeURIComponent('报告 (1).csv') };
      const r = await h.req('/api/file', { body: content, headers });
      assert.equal(r.status, 200);
      const j = r.json<{ p: string; name: string; size: number }>();
      assert.equal(j.name, '报告 (1).csv');
      assert.equal(j.size, content.length);
      assert.ok(j.p.startsWith(h.app.media.filesDir + '/'));
      assert.deepEqual(fs.readFileSync(j.p), content);
      const url = '/f' + j.p.split('/').map(encodeURIComponent).join('/');
      const got = await h.freq(url);
      assert.equal(got.status, 200);
      assert.deepEqual(got.body, content);
      assert.equal(got.headers['content-type'], 'text/csv; charset=utf-8');
      assert.equal((await h.freq(url, { cookie: false })).status, 401);
      // 同样内容 + 同样名字：还是那一份
      const again = (await h.req('/api/file', { body: content, headers })).json<{ p: string }>();
      assert.equal(again.p, j.p);
      // 临时文件不留
      assert.equal(fs.readdirSync(h.app.media.filesDir).filter((n) => n.startsWith('.up-')).length, 0);
    } finally { await h.close(); }
  });

  it('文件名：去路径、去控制字符、点开头加下划线、过长按字节截断并保留扩展名；缺头或类型不对 400', async () => {
    const h = await startServer();
    try {
      const up = async (name: string, body = 'x') => {
        const headers = { 'content-type': 'application/octet-stream', 'x-name': encodeURIComponent(name) };
        return (await h.req('/api/file', { body: Buffer.from(body), headers })).json<{ p: string; name: string }>();
      };
      assert.equal((await up('../../etc/passwd')).name, 'passwd');
      assert.equal((await up('.env', 'a')).name, '_.env');
      assert.equal((await up('a\u0000b\nc.txt', 'b')).name, 'a_b_c.txt');
      const long = await up('长'.repeat(200) + '.pdf', 'c');
      assert.ok(Buffer.byteLength(long.name) <= 200 && long.name.endsWith('.pdf') && long.name.startsWith('长'));
      assert.ok(long.p.startsWith(h.app.media.filesDir + '/'));
      assert.equal((await h.req('/api/file', { body: Buffer.from('x'), headers: { 'content-type': 'application/octet-stream' } })).status, 400);
      assert.equal((await h.req('/api/file', { body: Buffer.from('x'), headers: { 'content-type': 'text/plain', 'x-name': 'a' } })).status, 400);
      // 附件目录被手动清掉也不出事
      fs.rmSync(h.app.media.filesDir, { recursive: true, force: true });
      assert.equal((await up('again.txt', 'zz')).name, 'again.txt');
    } finally { await h.close(); }
  });

  it('safeName', () => {
    assert.equal(safeName(''), 'file');
    assert.equal(safeName('..'), 'file');
    assert.equal(safeName('a/b\\c.txt'), 'b_c.txt', '只有 / 是路径分隔；反斜杠换成下划线');
    assert.equal(safeName(undefined), 'file');
    assert.equal(safeName('  x  '), 'x');
    const e = safeName('😀'.repeat(100) + '.md');
    assert.ok(Buffer.byteLength(e) <= 200 && e.endsWith('.md'));
    assert.ok(!e.includes('\ufffd'), '不切坏 emoji');
  });
});
