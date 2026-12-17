import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createState, ensureDataDir } from '../../src/state.ts';
import { createMedia } from '../../src/media.ts';
import { HOME, makePng, startServer } from '../fakes/harness.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'am-state-'));

describe('state.json', () => {
  it('save 隔一会儿合并写一次；flush 马上写完；0600，临时文件不留', async () => {
    const dir = tmp();
    try {
      const s = createState(dir, { delayMs: 50 });
      s.data.mine.a = { b: 'x', cwd: '/c', title: 't', at: 1 };
      s.save(); s.save(); s.save();
      assert.ok(!fs.existsSync(path.join(dir, 'state.json')), '还没到时间');
      await s.flush();
      const file = path.join(dir, 'state.json');
      assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mine.a, { b: 'x', cwd: '/c', title: 't', at: 1 });
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(fs.readdirSync(dir), ['state.json']);
      // 再读回来
      assert.deepEqual(createState(dir).data.mine.a, s.data.mine.a);
      // 没改过就不重写；flush 之后定时器不会再写
      const m = fs.statSync(file).mtimeMs;
      await s.flush();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(fs.statSync(file).mtimeMs, m);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('文件坏了：改名留着，从空白开始；形状不对的条目丢掉', () => {
    const dir = tmp();
    try {
      fs.writeFileSync(path.join(dir, 'state.json'), '{ broken');
      const s = createState(dir);
      assert.deepEqual(s.data, { mine: {}, quota: {}, memo: {}, shares: {} });
      assert.ok(fs.readdirSync(dir).some((n) => n.startsWith('state.json.bad-')));
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
        mine: { ok: { b: 'x', cwd: '/c', title: 't', at: 1 }, bad1: { b: 'x' }, bad2: 'str' },
        quota: { x: { fh: null, sd: null, at: 5 }, y: 1 }, memo: { x: { k: 1 }, y: [] },
        shares: { t1: { id: 'i', at: 1, n: 2, extra: 'kept' }, t2: { id: 3 } },
      }));
      const d = createState(dir).data;
      assert.deepEqual(Object.keys(d.mine), ['ok']);
      assert.deepEqual(Object.keys(d.quota), ['x']);
      assert.deepEqual(Object.keys(d.memo), ['x']);
      assert.deepEqual(d.shares, { t1: { id: 'i', at: 1, n: 2, extra: 'kept' } });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('数据目录 0700；已经存在而别人读得到的只提醒不改', () => {
    const dir = path.join(tmp(), 'nested', 'data');
    try {
      ensureDataDir(dir);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      fs.chmodSync(dir, 0o755);
      const warns: string[] = [];
      const orig = console.warn;
      console.warn = (...a: unknown[]) => { warns.push(a.join(' ')); };
      try { ensureDataDir(dir); } finally { console.warn = orig; }
      assert.equal(warns.length, 1);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o755);
    } finally { fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }); }
  });

  it('app.close() 会把没写的 state 落盘（退出时靠它）', async () => {
    const h = await startServer();
    const file = path.join(h.dataDir, 'state.json');
    h.app.state.data.quota.fake = { fh: { utilization: 0.1, resetsAt: null }, sd: null, at: 1 };
    h.app.state.save();
    await h.app.close();
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).quota.fake.at, 1);
    await h.close();
  });
});

describe('非 macOS：缩略图 / 格式转换安静地退回', () => {
  it('大图缩略图给原图、不生成文件；HEIC 之类明确报错', async () => {
    const dir = tmp();
    try {
      const m = createMedia({ dataDir: dir, platform: 'linux' });
      const big = makePng(300, 200, true);
      const { s } = await m.putImage(big, 'image/png');
      const t = await m.thumbFile(s);
      assert.equal(t!.mime, 'image/png');
      assert.equal(t!.path, (await m.imageFile(s))!.path);
      assert.ok(!fs.existsSync(path.join(dir, 'img', `${s}.t.jpg`)));
      await assert.rejects(m.toJpeg(Buffer.from('x')), /转不了/);
      assert.equal(await m.thumbFile('0'.repeat(40)), null);
      await assert.rejects(m.putImage(Buffer.from('x'), 'image/heic'), /不支持/);
      assert.equal(HOME.length > 0, true);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
