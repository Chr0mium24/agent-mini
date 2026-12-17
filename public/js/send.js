// 发送：开新的一轮、回执、排队、停止、立即发送，以及压缩 / 完成时的小动画
import { EASE, RM, S } from './state.js';
import { $, $$, buzz, nearEnd, newCid, nextSeq, toEnd } from './util.js';
import { api } from './api.js';
import { capsOf } from './backends.js';
import { CHECK } from './status.js';
import { captureFly, dropStaleQueue, foldHTML, playFly, renderQueue, splitAtt } from './msg.js';
import { askNotify } from './notify.js';
import { hideQuota } from './quota.js';
import { withQuote } from './quote.js';
import { renderChat } from './chat.js';
import { openStream } from './stream.js';
import { renderTray, withDocs } from './attach.js';
import { saveDraft } from './draft.js';
import { docTitle } from './notify.js';
import { holdSend, mustHold, outOf, pump, saveOut, unOut } from './outbox.js';
import { panelNote } from './panel/note.js';

// 有没提交的面板时，消息前面带一行方括号的附注：用户在看哪个面板、停在哪一项（气泡里藏起来，见 msg.js）。斜杠命令和只有图片的不带
const withNote = (t) => (t && !t.startsWith('/') ? panelNote() + t : t);
export async function sendText(text, fromInput) {
  const cur = S.cur; text = (text || '').trim();
  if (!cur || cur.running || cur.ext) return;
  const att = fromInput ? S.att.slice() : [];
  if (!text && !att.length) return;
  if (fromInput && mustHold(cur, att)) return holdSend(cur, text, att);
  if (fromInput) text = withNote(withDocs(withQuote(cur, text), att));
  const imgs = att.filter((a) => !a.doc);
  askNotify();
  const fly = fromInput && !RM ? captureFly(!!text) : null;
  if (fromInput) {
    $('#inp').value = '';
    for (const a of imgs) if (a.url.startsWith('blob:')) S.localImg.set(a.s, a.url); // 本地已有原图，气泡直接用，不闪
    S.att = []; renderTray(); saveDraft();
  }
  hideQuota();
  await launch(cur, text, imgs.map((a) => ({ s: a.s, w: a.w, h: a.h })), fly);
}
// 开新的一轮
export async function launch(cur, text, im, fly, cid) {
  dropStaleQueue(cur);
  cur.pending = cur.pending.filter((p) => p.st !== 'fail');   // 上一条没发出去、也没点重发：作废
  const p = { t: text, im, ts: Date.now(), cid: cid || newCid(), st: 'sending' };
  cur.pending.push(p); cur.running = true; cur.status = 'think'; cur.live = ''; cur.ink = null; cur.err = null; cur.wrap = null; cur.stopping = false; cur.tok = cur.tokShown = 0;
  renderChat(true);
  if (fly) playFly(fly);
  await postSend(cur, p);
}
// 回执：气泡先是「发送中」（淡、没有「思考中」）；服务器确认收到（接口成功，或推送里已经有这一轮的动静）→ 时间旁一个小勾，才出「思考中」。
// 8 秒还没回 → 时间旁红色 !（请求还挂着，回来了照样变勾）；失败 → 红 !，点气泡重发（带同一个 cid，服务器认得出是同一条，不会发两遍）
export async function postSend(cur, p) {
  p.st = 'sending'; p.at = Date.now();
  const slow = setTimeout(() => { if (p.st === 'sending') { p.st = 'slow'; if (S.cur === cur) renderChat(nearEnd()); } }, 8000);
  const j = await api('/api/send', { id: cur.id, cwd: cur.cwd, text: p.t, images: p.im.map((m) => m.s), im: p.im, model: cur.sel.model, effort: cur.sel.effort, ultra: !!cur.sel.ultra && capsOf(cur.b).ultra, cid: p.cid, b: cur.b });
  clearTimeout(slow);
  if (S.cur !== cur) { if (!j.error && !cur.id) cur.id = j.id; if (!j.error) { p.st = 'ok'; saveOut(); } else if (!cur.id) cur.running = false; pump(cur); return; }   // 已经离开：后面等着的改在后台发
  if (j.error) {
    if (p.st === 'ok') return;
    p.st = 'fail'; cur.running = false; cur.status = '';
    cur.err = j.error === 'busy' ? '这个会话正在跑，这条没发出去' : `没发出去（${j.error}），点气泡重发`;
    renderChat(true); return;
  }
  ackPending(cur);
  const text = p.t;
  if (!cur.id) {
    cur.id = j.id; cur.title = (text || '图片').slice(0, 40);
    localStorage.setItem('sel:' + j.id, JSON.stringify(cur.sel));
    history.replaceState(null, '', '#/s/' + j.id);
    openStream(j.id);
    const tt = $('#ttl'); tt.textContent = cur.title; tt.classList.remove('faint'); docTitle();
    saveOut();
  }
  pump(cur);
}
// 面板提交：服务器已经把结果当一条消息发了（或排进队列）。这里只把页面的状态跟上——和 enqueue 里「刚好跑完了，服务器直接开了新一轮」一样
export function adoptSent(cur, j) {
  if (j.queued || j.dup || S.cur !== cur) return;
  cur.pending.push({ t: j.text, im: [], ts: Date.now(), cid: j.cid, st: 'ok' });
  Object.assign(cur, { running: true, status: 'think', live: '', ink: null, err: null, wrap: null, stopping: false, tok: 0, tokShown: 0 });
  renderChat(true);
}
export function ackPending(cur) {
  let ch = false;
  for (const p of cur.pending) if (p.st && p.st !== 'ok') { p.st = 'ok'; ch = true; }
  if (!ch) return;
  if (!cur.running) { cur.running = true; cur.status = cur.status || 'think'; cur.err = null; }
  if (S.cur === cur) renderChat(nearEnd());
}
export function retrySend(cid) {
  const cur = S.cur, p = cur && cur.pending.find((x) => x.cid === cid && x.st === 'fail');
  if (!p || cur.running || cur.ext) return;
  buzz(8);
  Object.assign(cur, { running: true, status: 'think', live: '', ink: null, err: null, wrap: null, stopping: false, tok: 0, tokShown: 0 });
  postSend(cur, p);
  renderChat(true);
}
export async function stop() {
  const cur = S.cur; if (!cur || !cur.id) return;
  cur.stopping = true;
  for (const o of outOf(cur).reverse()) if (!o.busy) unOut(o);   // 还在传的也一样
  if (cur.queue.length) restoreQueue(cur);   // 停止 = 排队的也不发了，字和图放回输入框
  await api('/api/stop', { id: cur.id });
}
function restoreQueue(cur) { const q = cur.queue; cur.queue = []; backToInput(q); renderQueue(); }
// 排队的字放回输入框（放在已有的字前面），图放回缩略图栏
function backToInput(q) {
  const docs = [];
  const t = q.map((x) => { const r = splitAtt(x.t || ''); docs.push(...r.fs); return r.t; }).filter(Boolean).join(' '), inp = $('#inp');
  if (t) { inp.value = inp.value.trim() ? t + ' ' + inp.value : t; saveDraft(); }
  for (const x of q) for (const m of x.im || []) S.att.push({ id: nextSeq(), file: null, url: `/api/img?s=${m.s}&t=1`, p: 1, s: m.s, w: m.w, h: m.h, err: null, fresh: true });
  for (const d of docs) if (!S.att.some((a) => a.doc && a.s === d)) S.att.push({ id: nextSeq(), file: null, doc: true, name: d.split('/').pop(), s: d, p: 1, err: null, fresh: true });
  renderTray();
}
// 取消一条排队的：服务器确认撤回了才放回输入框（没确认就是已经发出去了）
async function unqueue(row) {
  const cur = S.cur, qid = row && row.dataset.qid;
  if (!cur || !cur.id || !qid || qid.startsWith('tmp')) return;
  const it = cur.queue.find((x) => String(x.qid) === qid);   // 先拿住：「qu」推送可能比回应先到
  row.classList.add('go'); buzz(8);
  const j = await api('/api/unqueue', { id: cur.id, qid });
  if (S.cur !== cur) return;
  if (!j.ok) { row.classList.remove('go'); return; }
  cur.queue = cur.queue.filter((x) => String(x.qid) !== qid);
  if (it) backToInput([it]);
  renderQueue();
}
// 正在跑时追加：进队列，这一轮跑完一起发
export async function queueText() {
  const cur = S.cur; if (!cur || !cur.running || !cur.id || cur.ext) return;
  let text = $('#inp').value.trim(); const att = S.att.slice();
  if (!text && !att.length) return;
  if (mustHold(cur, att)) return holdSend(cur, text, att);
  text = withNote(withDocs(withQuote(cur, text), att));
  const imgs = att.filter((a) => !a.doc);
  const fly = !RM ? captureFly(!!text) : null;
  $('#inp').value = '';
  for (const a of imgs) if (a.url.startsWith('blob:')) S.localImg.set(a.s, a.url);
  S.att = []; renderTray(); hideQuota(); saveDraft();
  await enqueue(cur, text, imgs.map((a) => ({ s: a.s, w: a.w, h: a.h })), fly);
}
export async function enqueue(cur, text, im, fly) {
  const item = { qid: 'tmp' + (nextSeq()), t: text, im };
  cur.queue.push(item); renderQueue(true);
  if (fly) playFly(fly, 'qd');
  const j = await api('/api/send', { id: cur.id, text, images: im.map((m) => m.s), im, model: cur.sel.model, effort: cur.sel.effort, ultra: !!cur.sel.ultra && capsOf(cur.b).ultra, queue: true, cid: item.qid, b: cur.b });
  if (S.cur !== cur) return;
  if (j.queued) { item.sent = true; return; }   // 服务器的「qu」推送带着 cid，到了就把这条本地的换掉
  cur.queue = cur.queue.filter((x) => x !== item); renderQueue();
  if (j.error) { if (!$('#inp').value) { $('#inp').value = text; saveDraft(); } cur.err = j.error === 'busy' ? '这个会话正在跑' : j.error; renderChat(true); return; }
  // 刚好跑完了：服务器直接开了新一轮
  cur.pending.push({ t: text, im, ts: Date.now() }); cur.running = true; cur.status = 'think'; cur.live = ''; cur.ink = null; cur.err = null; cur.wrap = null; cur.stopping = false; cur.tok = cur.tokShown = 0;
  renderChat(true);
}
// 立即发送：打断这一轮，排队的马上发
export function sendNow(b) {
  const cur = S.cur; if (!cur || !cur.id || !cur.queue.length) return;
  b.classList.add('go'); buzz(8);
  api('/api/now', { id: cur.id });
}

// 压缩：旧消息压扁成一道折痕
export function squash() {
  if (RM) return;
  const box = $('#msgs');
  const pivot = $$('.u.pend', box).filter((e) => /^\/compact\b/.test(e.textContent)).pop() || $('#live') || $('#st');
  if (!pivot) return;
  const kids = [...box.children]; const idx = kids.indexOf(pivot); if (idx <= 0) return;
  const wrap = document.createElement('div'); wrap.className = 'folded open';
  box.insertBefore(wrap, pivot); kids.slice(0, idx).forEach((e) => wrap.appendChild(e));
  const h = wrap.offsetHeight; wrap.style.overflow = 'hidden'; wrap.style.transformOrigin = '50% 100%';
  wrap.animate([{ height: h + 'px', opacity: 1, transform: 'scaleY(1)' }, { height: '0px', opacity: 0, transform: 'scaleY(.15)' }], { duration: 950, easing: 'cubic-bezier(.6,0,.4,1)', fill: 'forwards' })
    .finished.then(() => { wrap.classList.remove('open'); wrap.style.overflow = ''; wrap.getAnimations().forEach((a) => a.cancel()); }, () => {});
  const t = document.createElement('div'); t.innerHTML = foldHTML(false); const f = t.firstElementChild;
  box.insertBefore(f, pivot);
  f.animate([{ opacity: 0, transform: 'scaleX(.2)' }, { opacity: 1, transform: 'none' }], { duration: 500, delay: 600, easing: EASE, fill: 'backwards' });
}
// 回复完成：画一个对勾，手机轻震
export function doneMark() {
  if (RM) return;
  const box = $('#msgs'); const el = document.createElement('div'); el.className = 'status'; el.innerHTML = CHECK;
  const atEnd = nearEnd(); box.appendChild(el); if (atEnd) toEnd();
  el.firstElementChild.animate([{ transform: 'scale(.3)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
  $('path', el).animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 420, delay: 80, easing: 'ease-out', fill: 'forwards' });
  setTimeout(() => { if (el.isConnected) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 350, fill: 'forwards' }).finished.then(() => el.remove(), () => {}); }, 1400);
}

export function initSend() {
  $('#msgs').addEventListener('click', (e) => { const b = e.target.closest('#now'); if (b) return sendNow(b); const x = e.target.closest('#qbox .qx'); if (x) unqueue(x.closest('.qrow')); });
}
