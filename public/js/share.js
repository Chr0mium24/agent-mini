// 只读分享：最后一条回复下面那排小键里的分享键。点 = 直接分享此刻；长按（电脑右键）= 这个会话已分享出去的链接（时间 · 剩几天 · 复制 · ×）
// 分享 = 服务器把此刻的会话冻结成静态页（之后接着聊，链接里看不到；看的人不能接着聊）。上次分享后没有新内容就还是上次那条链接。
// 手机弹系统分享面板，电脑（或没有分享面板的 http 页面）直接复制、图标闪一下勾。有链接在外面时图标带一个小点。× 点两下 = 撤销，链接立刻 404
import { RM, S, isDesk } from './state.js';
import { $, $$, SE, anim, buzz, copyText, esc, flashOk } from './util.js';
import { api } from './api.js';
import { closeGrid } from './dial.js';
import { hideQuota } from './quota.js';

export const SH = { open: false, id: null, list: [], cache: {}, err: '', dotId: null, ready: null, held: false, timer: 0, busyId: null };
// 还剩多久：一天以上按天（向上取整，刚建好是 7天），不到一天按小时
const shLeft = (exp) => { const ms = exp - Date.now(); return ms > 864e5 ? Math.ceil(ms / 864e5) + '天' : Math.max(1, Math.ceil(ms / 36e5)) + '小时'; };
const shWhen = (ms) => { const d = new Date(ms), p = (x) => String(x).padStart(2, '0'), t = p(d.getHours()) + ':' + p(d.getMinutes()); return d.toDateString() === new Date().toDateString() ? t : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${t}`; };
const shAlive = (l) => (l || []).filter((x) => !x.exp || x.exp > Date.now());
// 小点：当前会话有链接在外面
const SHSEL = '.ab[data-act="share"]';
// 现在看得见的那一个（只有最后一条回复的那排里显示）。消息区重画后按钮是新的，所以小点 / 忙 / 等点 这些状态每次重画都补一遍
const shBtn = () => $$('#msgs>.a[data-i] ' + SHSEL).pop() || null;
export function shDot() {
  const c = S.cur, b = shBtn(); if (!b) return;
  const id = c && c.id;
  b.classList.toggle('has', !!(id && shAlive(SH.cache[id]).length));
  b.classList.toggle('busy', !!(id && SH.busyId === id));
  b.classList.toggle('rdy', !!(id && SH.ready && SH.ready.id === id));
  b.classList.toggle('act', SH.open);
}
export function shFetch(id) {
  return api('/api/shares?id=' + id).then((j) => {
    if (j.error || !Array.isArray(j.items)) return;
    SH.cache[id] = j.items; shDot();
    if (SH.open && SH.id === id) { SH.list = j.items; renderShare(); }
  });
}
function renderShare() {
  SH.list = shAlive(SH.list);
  $('#shp').innerHTML = SH.list.map((x) => `<div class="shr" data-t="${esc(x.t)}"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" title="${esc(x.url)}">${shWhen(x.at)}</a>` + (x.exp ? `<span class="shd">${shLeft(x.exp)}</span>` : '') +
    `<button class="shc" aria-label="复制链接"><svg width="15" height="15"><use href="#i-copy"/></svg></button><button class="shx" aria-label="撤销"><svg width="11" height="11"><use href="#i-x"/></svg></button></div>`).join('') +
    (SH.err ? `<div class="she">${esc(SH.err)}</div>` : SH.list.length ? '' : '<div class="shz">没有分享出去的链接</div>');
}
function openShare(err) {
  const cur = S.cur, b = shBtn(); if (!cur || !cur.id || !b) return;
  closeGrid(true); hideQuota();
  const p = $('#shp'), r = b.getBoundingClientRect(), id = cur.id;
  Object.assign(SH, { open: true, id, list: SH.cache[id] || [], err: err || '' });
  renderShare(); shDot(); SH.sy = SE.scrollTop;
  p.style.maxHeight = ''; p.hidden = false;
  // 贴着按钮：下面放得下就放下面，不然放上面；左右不出屏幕。缩放原点对着按钮
  const W = document.documentElement.clientWidth, H = innerHeight, pw = p.offsetWidth, ph = p.offsetHeight;
  const left = Math.max(8, Math.min(r.left, W - pw - 8)), below = !(r.top > H / 2 && r.top - 14 >= ph);   // 按钮在下半屏（通常如此，底下是输入框）就往上开
  p.style.left = left + 'px'; p.style.right = 'auto';
  p.style.top = (below ? r.bottom + 6 : Math.max(8, r.top - 6 - ph)) + 'px';
  p.style.maxHeight = Math.max(120, below ? H - r.bottom - 14 : r.top - 14) + 'px';
  p.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px ${below ? '-6px' : 'calc(100% + 6px)'}`;
  p.getAnimations().forEach((a) => a.cancel());
  anim(p, [{ transform: 'scale(.15)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 170, easing: 'cubic-bezier(.25,1.2,.5,1)' });
  shFetch(id);
}
export function closeShare(now) {
  if (!SH.open) return; SH.open = false;
  const p = $('#shp'); shDot();
  if (now || RM) { p.getAnimations().forEach((a) => a.cancel()); p.hidden = true; return; }
  p.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.15)' }], { duration: 130, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => { if (!SH.open) { p.hidden = true; p.getAnimations().forEach((a) => a.cancel()); } }, () => {});
}
// 把链接交出去：手机系统分享面板，不行就复制。返回 true = 交出去了（或用户自己关了面板）
async function shHand(url, title) {
  if (!isDesk() && navigator.share && isSecureContext) {
    try { await navigator.share({ title: title || '', url }); return true; }
    catch (e) { if (e && e.name === 'AbortError') return true; }   // 用户自己关了分享面板；别的错（比如手势过期）退回复制
  }
  const ok = await copyText(url);
  if (ok) { const b = shBtn(); if (b) flashOk(b, true); }
  return ok;
}
async function shareNow() {
  const cur = S.cur; if (!cur || !cur.id || SH.busyId) return;
  const id = cur.id;
  // 上一次链接做好了、但等服务器的工夫手势过期（iOS 不让弹分享 / 复制）：图标亮着等这一下，点了立刻交出去。只等一分钟，过了就当新的一次
  const rd = SH.ready; SH.ready = null; shDot();
  if (rd && rd.id === id && Date.now() - rd.at < 6e4) { if (!(await shHand(rd.url, cur.title))) openShare('复制不了，点下面的复制键'); return; }
  SH.busyId = id; shDot();
  let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
  const pj = api('/api/share', { id, tz });   // 快照里的时间按手机的时区写（服务器的时区可能不一样）
  // 要走复制的（电脑 / 没有系统分享面板）：Safari 只认点击当场发起的复制，等服务器回来就不让了。
  // 所以现在就把「还没到的链接」交给剪贴板（ClipboardItem 收 Promise），到了自动写进去；不支持的浏览器照旧等回来再复制
  let cw = null;
  if ((isDesk() || !navigator.share) && isSecureContext && window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
    try { cw = navigator.clipboard.write([new ClipboardItem({ 'text/plain': pj.then((j) => (j.error ? Promise.reject(new Error(j.error)) : new Blob([j.url], { type: 'text/plain' }))) })]).then(() => true, () => false); } catch { cw = null; }
  }
  const j = await pj;
  SH.busyId = null; shDot();
  if (j.error) { if (S.cur && S.cur.id === id) openShare(j.error); return; }
  SH.cache[id] = [{ t: j.t, at: j.at, exp: j.exp, url: j.url }].concat((SH.cache[id] || []).filter((x) => x.t !== j.t));
  shDot(); buzz(8);
  if (cw && await cw) { const b = S.cur && S.cur.id === id && shBtn(); if (b) flashOk(b, true); return; }
  if (!S.cur || S.cur.id !== id) return;   // 等的时候切走了：链接已经在那个会话的列表里
  if (await shHand(j.url, cur.title)) return;
  SH.ready = { id, url: j.url, at: Date.now() }; shDot();
  setTimeout(() => { if (SH.ready && SH.ready.url === j.url) { SH.ready = null; shDot(); } }, 6e4);
}
async function shareDrop(row, x) {
  if (!x.classList.contains('arm')) { x.classList.add('arm'); buzz(8); clearTimeout(x._t); x._t = setTimeout(() => x.classList.remove('arm'), 2500); return; }
  const t = row.dataset.t, id = SH.id; row.classList.add('go');
  const j = await api('/api/unshare', { t });
  if (j.error) { row.classList.remove('go'); x.classList.remove('arm'); return; }   // 网络错：留着这一行，可以再点；ok:false = 服务器上已经没有了，照样从列表里拿掉
  SH.cache[id] = (SH.cache[id] || []).filter((y) => y.t !== t); shDot();
  if (SH.ready && SH.ready.id === id) SH.ready = null;
  if (SH.open && SH.id === id) { SH.list = SH.cache[id]; renderShare(); }
}

export function initShare() {
  { // 点 = 分享；按住 0.45 秒 / 右键 = 已有的链接。按住松手后浏览器还会补一个 click，那一下不算。按钮随消息区重画会换新的，所以挂在消息区上
    const box = $('#msgs'), on = (e) => e.target.closest && e.target.closest(SHSEL);
    const hold = () => { SH.held = true; buzz(8); if (!SH.open) openShare(); };
    box.addEventListener('pointerdown', (e) => { if (!on(e)) return; SH.held = false; clearTimeout(SH.timer); if (e.button === 0) SH.timer = setTimeout(hold, 450); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave', 'pointermove']) box.addEventListener(ev, (e) => { if (ev !== 'pointermove' || !on(e)) clearTimeout(SH.timer); });
    box.addEventListener('contextmenu', (e) => { if (!on(e)) return; e.preventDefault(); clearTimeout(SH.timer); if (!SH.held) { SH.held = e.button !== 2; if (!SH.open) openShare(); } });
    box.addEventListener('click', (e) => {
      if (!on(e)) return;
      if (SH.held && e.detail) { SH.held = false; return; }
      SH.held = false;
      if (SH.open) closeShare(); else shareNow();
    });
    addEventListener('scroll', () => { if (SH.open && Math.abs(SE.scrollTop - SH.sy) > 40) closeShare(); }, { passive: true });   // 面板是钉在屏幕上的，页面滚走了就收起
  }
  $('#shp').addEventListener('click', (e) => {
    const row = e.target.closest('.shr'), it = row && SH.list.find((y) => y.t === row.dataset.t); if (!it) return;
    const c = e.target.closest('.shc'); if (c) { copyText(it.url).then((ok) => flashOk(c, ok)); return; }
    const x = e.target.closest('.shx'); if (x) shareDrop(row, x);
  });
  document.addEventListener('pointerdown', (e) => { if (SH.open && !e.target.closest('#shp') && !e.target.closest(SHSEL)) closeShare(); });
  addEventListener('keydown', (e) => { if (SH.open && e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); closeShare(); } }, true);
}
