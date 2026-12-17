// 聊天页：打开会话、读会话、整页重绘、滚动
import { EASE, KB, RM, S, isDesk } from './state.js';
import { $, anim, copyText, daysFor, esc, flashOk, nearEnd, shortPath, SE, tilde, toEnd } from './util.js';
import { api } from './api.js';
import { selFor } from './backends.js';
import { setBk } from './bkswitch.js';
import { FBASE, RE, hvClose, hvOpen, openDoc } from './media.js';
import { copySrc, dropStaleQueue, foldHTML, imgSrc, msgHTML, queueHTML } from './msg.js';
import { statusHTML } from './status.js';
import { docTitle } from './notify.js';
import { inkRender } from './live.js';
import { loadDraft } from './draft.js';
import { leaveCur, loadList, renderList } from './list.js';
import { SH, shDot, shFetch } from './share.js';
import { closeStream, openStream } from './stream.js';
import { hideQuota, setQuota } from './quota.js';
import { renderQuote } from './quote.js';
import { clearAtt, renderTray } from './attach.js';
import { pump, renderOut } from './outbox.js';
import { ackPending } from './send.js';
import { renderOpts } from './opts.js';
import { renderInput, resetCtx } from './composer.js';
import { saveUnread } from './notify.js';
import { shotReply } from './export-image.js';
import { openViewer } from './viewer.js';
import { retrySend } from './send.js';
import { leavePanels, openPanels, panelsRecheck } from './panel/index.js';

export function openChat(id, cwd) {
  if (S.cur && S.cur.id !== id) leaveCur();
  closeStream(); hideQuota();
  $('#list').hidden = true; $('#chat').hidden = false;
  const li = id && S.list && S.list.items.find((x) => x.id === id);
  S.cur = { id, cwd: cwd || null, items: [], start: 0, title: li ? li.t : '', running: false, status: '', live: '', ink: null, ctx: null, wrap: null,
    model: null, effort: null, err: null, pending: [], queue: [], tok: 0, tokShown: 0, foldOpen: false, loaded: false, stopping: false };
  // 这个会话是哪边的：列表里有就看列表（没有的等 /api/session 回来再定），新会话跟当前后端
  S.cur.b = li ? li.b : S.bk;
  if (S.cur.b !== S.bk) setBk(S.cur.b, true);
  S.cur.b = S.bk;
  S.cur.sel = selFor(id);
  if (id) for (const o of S.out) if (o.cur.id === id) o.cur = S.cur;   // 离开时还在传的：接回来
  S.draftLock = true;   // 换会话时清附件栏，别把空的存进新会话的草稿
  clearAtt(); $('#qsel').hidden = true;
  resetCtx();
  const d = loadDraft(S.cur);
  $('#inp').value = d.t || '';
  S.cur.quote = d.q || null; renderQuote();
  for (const x of Array.isArray(d.a) ? d.a : []) {
    if (!x || !x.s) continue;
    S.att.push(x.d ? { id: ++S.seq, file: null, doc: true, name: x.n || 'file', s: x.s, p: 1, err: null }
      : { id: ++S.seq, file: null, url: `/api/img?s=${x.s}&t=1`, s: x.s, w: x.w, h: x.h, p: 1, err: null });
  }
  if (S.att.length) renderTray();
  S.draftLock = false;
  if (!id) { $('#ttl').textContent = tilde(cwd); }
  if (id && S.unread.delete(id)) saveUnread();
  renderChat(true);
  if (id) { openPanels(id, S.cur.b); refreshChat(true); openStream(id); } else { leavePanels(); openStream(null); }
  if (isDesk()) { if (S.list) renderList(); else loadList(); }
  if (KB) requestAnimationFrame(() => { if (!$('#chat').hidden && document.activeElement !== $('#q')) $('#inp').focus({ preventScroll: true }); });
}
export async function refreshChat(scrollEnd) {
  const cur = S.cur; if (!cur || !cur.id) return;
  const j = await api('/api/session?id=' + cur.id);
  if (S.cur !== cur || j.error) return;
  const atEnd = nearEnd(); const first = !cur.loaded; cur.loaded = true;
  Object.assign(cur, { items: j.items, start: j.start, ctx: j.ctx, wrap: j.wrap, model: j.model, effort: j.effort, cwd: j.cwd });
  if (j.title) cur.title = j.title;
  cur.ext = !!j.ext;
  clearTimeout(cur.extTimer);
  if (cur.ext) cur.extTimer = setTimeout(() => { if (S.cur === cur) refreshChat(); }, 8000);
  if (j.b && j.b !== cur.b) { cur.b = j.b; setBk(j.b, true); cur.sel = selFor(cur.id); }
  panelsRecheck();   // 后端确定了：面板的按钮该不该显示按它的 caps
  if (j.quota) setQuota(cur.b, j.quota);
  if (j.running) { cur.running = true; cur.status = j.status; cur.sdet = j.sdet || ''; cur.live = j.live || ''; cur.tok = cur.tokShown = j.tok || 0; cur.queue = j.queue || []; }
  else if (!cur.running) cur.live = '';
  cur.pending = cur.pending.filter((p) => !j.items.some((x) => x.r === 'u' && (x.t || '') === p.t && (x.im || []).length === p.im.length));
  // 以服务器为准：它说没在跑、而且发出的消息都已经写进记录 → 这一轮早结束了（推送断开时漏了 end/next），切回空闲、清掉队列
  if (j.running) ackPending(cur);
  else for (const p of cur.pending) if ((p.st === 'sending' || p.st === 'slow') && Date.now() - p.at > 10000) { p.st = 'fail'; cur.running = false; cur.err = '服务器没收到，点气泡重发'; }
  if (!j.running) { dropStaleQueue(cur); if (cur.running && !cur.pending.length) { cur.running = false; cur.status = ''; cur.live = ''; cur.tok = cur.tokShown = 0; } }
  if (!localStorage.getItem('sel:' + cur.id)) cur.sel = selFor(cur.id);
  renderChat(scrollEnd || atEnd);
  pump(cur);
  if (first) anim($('#msgs'), [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
}
async function loadEarlier() {
  const cur = S.cur; if (!cur || !cur.start) return;
  const j = await api('/api/session?id=' + cur.id + '&end=' + cur.start);
  if (S.cur !== cur || j.error) return;
  const h0 = SE.scrollHeight;
  cur.items = j.items.concat(cur.items); cur.start = j.start;
  renderChat(false);
  SE.scrollTop += SE.scrollHeight - h0;
}
export function renderChat(scrollEnd) {
  const cur = S.cur; if (!cur) return;
  const tt = $('#ttl');
  if (cur.id || cur.title) { tt.textContent = cur.title || '…'; tt.classList.remove('faint'); }
  else { tt.textContent = tilde(cur.cwd); tt.classList.add('faint'); }
  const cw = $('#cwd'), cwt = cur.id && cur.cwd ? shortPath(cur.cwd) : '';
  if (cw.textContent !== cwt) { cw.textContent = cwt; cw.title = tilde(cur.cwd); }
  docTitle();
  if (cur.id && SH.dotId !== cur.id) { SH.dotId = cur.id; SH.ready = null; shFetch(cur.id); }
  const items = cur.items;
  const earlier = cur.start > 0 ? '<button class="earlier" id="earlier">更早</button>' : '';
  // 最后一次压缩之前的消息收进折痕里，点折痕展开
  let k = -1; for (let i = items.length - 1; i >= 0; i--) if (items[i].r === 'x') { k = i; break; }
  const all = items.concat(cur.pending.map((p) => ({ r: 'u', ts: p.ts })));
  const tm = daysFor(all), seg = (a, b) => { let s = ''; for (let i = a; i < b; i++) s += (tm.get(i) || '') + msgHTML(items[i], false, i); return s; };
  let h = '';
  if (k >= 0) {
    let j = k; if (k > 0 && items[k - 1].r === 'u' && /^\/compact\b/.test(items[k - 1].t || '')) j = k - 1;
    h += `<div class="folded${cur.foldOpen ? ' open' : ''}">${earlier}${seg(0, j)}</div>`;
    h += foldHTML(cur.foldOpen);
    h += seg(j, k) + seg(k + 1, items.length);
  } else h += earlier + seg(0, items.length);
  cur.pending.forEach((p, i) => { h += (tm.get(items.length + i) || '') + msgHTML({ r: 'u', t: p.t, im: p.im, ts: p.ts, ack: p.st || 'ok', cid: p.cid }, true); });
  const acked = !cur.pending.some((p) => p.st && p.st !== 'ok');
  if (!cur.running && cur.ext) h += statusHTML('remote');
  if (cur.running && acked) {
    if (cur.live) h += '<div class="a" id="live"></div>';
    h += statusHTML(cur.status || 'think');
    if (cur.queue.length) h += queueHTML(cur);
  }
  if (cur.err) h += `<div class="e">${esc(cur.err)}</div>`;
  // 没在跑、内容也没变就不重画：网页预览重画一次就要重载一次（切回网页时会刷新一下）
  const box = $('#msgs');
  if (cur.running || h !== box._h) {
    box.innerHTML = h; box._h = h;
    if (S.fsU) { const c = $(`.hv[data-u="${CSS.escape(S.fsU)}"]`, box); if (c) c.classList.add('fs'); else S.fsU = null; }
  }
  const live = $('#live'); if (live) inkRender(live, cur.live);
  const e = $('#earlier'); if (e) e.onclick = loadEarlier;
  renderOut(); renderOpts(); renderInput(); shDot();
  if (scrollEnd) toEnd();
  updateToBot();
}
// 往上翻远了（离底部超过一屏左右）才出「回到底部」
export function updateToBot() {
  const b = $('#tobot'), show = !!S.cur && !$('#chat').hidden && SE.scrollHeight - SE.scrollTop - SE.clientHeight > Math.max(500, SE.clientHeight * 0.8);
  if (b.hidden !== show) return;
  b.hidden = !show;
  if (show) anim(b, [{ opacity: 0, transform: 'translateY(8px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE });
}

export function initChat() {
  $('#tobot').onclick = () => { SE.scrollTo({ top: SE.scrollHeight, behavior: RM ? 'auto' : 'smooth' }); };
  $('#msgs').addEventListener('click', (e) => {
    const cp = e.target.closest('.cp');
    if (cp) { const c = cp.parentElement.querySelector('code'); if (c) copyText(c.textContent).then((ok) => flashOk(cp, ok)); return; }
    const ab = e.target.closest('.ab');
    if (ab) {
      const a = ab.closest('.a'), it = S.cur && a && S.cur.items[+a.dataset.i];
      if (ab.dataset.act === 'share') return;   // 分享键有自己的一套（点 / 长按），见 share.js
      if (!it || it.r !== 'a') return;
      if (ab.dataset.act === 'copy') copyText(copySrc(it.t)).then((ok) => flashOk(ab, ok));
      else shotReply(a, ab);
      return;
    }
    const fb = e.target.closest('.s-fail[data-cid]'); if (fb) return retrySend(fb.dataset.cid);
    const img = e.target.closest('.bim img'); if (img) return openViewer(img, img.dataset.s ? imgSrc(img.dataset.s, false) : null);
    const mi = e.target.closest('.mimg'); if (mi) return openViewer(mi, null);
    const hx = e.target.closest('.hvx'); if (hx) return hvClose(hx.parentElement);
    const hv = e.target.closest('.hv'); if (hv) return hvOpen(hv);
    const dl = e.target.closest('a[href]');
    if (dl && dl.href.startsWith(FBASE + '/f/') && !e.metaKey && !e.ctrlKey && !e.shiftKey) { const u = dl.href.replace(/[?#].*$/, ''); if (RE.doc.test(u)) { e.preventDefault(); return openDoc(u); } }
    const f = e.target.closest('.x.fold'); if (!f || !S.cur) return;
    const box = $('#msgs'); const y0 = f.getBoundingClientRect().top;
    S.cur.foldOpen = !S.cur.foldOpen; renderChat(false);
    const f2 = $('.x.fold', box); if (!f2) return;
    SE.scrollTop += f2.getBoundingClientRect().top - y0; // 折痕留在原位，旧消息往上展开
    if (S.cur.foldOpen) anim(f2.previousElementSibling, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
  });
  // 图片加载完会把内容撑高：原来在底部就继续贴底
  let stick = true;
  addEventListener('scroll', () => { if ($('#chat').hidden) return; stick = nearEnd(); hideQuota(); updateToBot(); }, { passive: true });
  for (const ev of ['load', 'loadedmetadata']) $('#msgs').addEventListener(ev, (e) => { if (/^(IMG|VIDEO)$/.test(e.target.tagName) && stick) toEnd(); }, true);
}
