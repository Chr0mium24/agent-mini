// 附件没传完就点了发送：气泡先上去，传完自动发
// S.out 按先后排；同一个会话里前一条没走，后一条就等着，不插队。o = { oid, cid, cur, t, att, ts }
import { RM, S } from './state.js';
import { $, buzz, esc, newCid, nextSeq } from './util.js';
import { api } from './api.js';
import { capsOf } from './backends.js';
import { QX_BTN, captureFly, msgHTML, playFly } from './msg.js';
import { askNotify } from './notify.js';
import { hideQuota } from './quota.js';
import { withQuote } from './quote.js';
import { attKeep, loadDraft, saveDraft } from './draft.js';
import { renderTray, retryAtt, withDocs } from './attach.js';
import { renderChat, refreshChat } from './chat.js';
import { renderOpts } from './opts.js';
import { renderInput } from './composer.js';
import { enqueue, launch } from './send.js';

export const outOf = (cur) => S.out.filter((o) => o.cur === cur);
export const mustHold = (cur, att) => att.some((a) => !a.s) || outOf(cur).length > 0;
export function holdSend(cur, text, att) {
  text = withQuote(cur, text);
  askNotify(); hideQuota();
  const fly = !RM ? captureFly(!!text) : null, o = { oid: nextSeq(), cid: newCid(), cur, t: text, att, ts: Date.now() };
  for (const a of att) { a.out = o; a.fresh = false; }
  S.out.push(o);
  cur.pending = cur.pending.filter((p) => p.st !== 'fail'); cur.err = null;
  $('#inp').value = ''; S.att = []; renderTray(); saveDraft(); saveOut();
  for (const a of att) if (a.err) retryAtt(a);
  renderChat(true);
  if (fly) playFly(fly, 'up');
  pump(cur);
}
function retryOut(o) { for (const a of o.att) if (a.err && !a.s) retryAtt(a); renderOut(); }
function outHTML(o) {
  const im = o.att.filter((a) => !a.doc), docs = o.att.filter((a) => a.doc), bad = o.att.find((a) => a.err); let h = '';
  const cls = (a) => (a.s ? ' ok' : '') + (a.err ? ' err' : '');
  if (im.length) h += `<div class="bim up${im.length > 1 ? ' multi' : ''}">` + im.map((a) => {
    let sz = '';
    if (im.length === 1 && a.w && a.h) { const r = Math.min(1, 220 / a.w, 240 / a.h); sz = ` style="width:${Math.round(a.w * r)}px;height:${Math.round(a.h * r)}px"`; }
    return `<span class="upi${cls(a)}" data-up="${a.id}" style="--p:${a.p}"><img src="${a.url}"${sz} alt=""><i class="pb"></i></span>`;
  }).join('') + '</div>';
  const fl = docs.length ? `<div class="fls${o.t ? '' : ' only'}">` + docs.map((a) => `<span class="fl upd${cls(a)}" data-up="${a.id}" style="--p:${a.p}"><svg width="14" height="14"><use href="#i-clip"/></svg><span>${esc(a.name)}</span><i class="pb"></i></span>`).join('') + '</div>' : '';
  if (o.t) h += msgHTML({ r: 'u', t: o.t }, 'up').replace(/<\/div>$/, () => fl + '</div>'); else if (fl) h += `<div class="u up">${fl}</div>`;
  if (bad) h += `<button type="button" class="oe">没传上去（${esc(bad.err)}），点这里重传</button>`;
  return `<div class="qrow" data-oid="${o.oid}">${QX_BTN}<div class="qcol">${h}</div></div>`;
}
export function renderOut() {
  const cur = S.cur, old = $('#obox'); if (old) old.remove();
  const os = cur ? outOf(cur) : []; if (!os.length) return;
  $('#msgs').insertAdjacentHTML('beforeend', `<div class="qbox" id="obox">${os.map(outHTML).join('')}</div>`);
}
function dropOut(o) {
  S.out = S.out.filter((x) => x !== o);
  for (const a of o.att) { a.out = null; if (a.s && !a.doc && a.url.startsWith('blob:')) S.localImg.set(a.s, a.url); }   // 本地已有原图，气泡直接用，不闪
  saveOut();
}
// × 撤回：字和图放回输入框，传了一半的接着传
export function unOut(o) {
  dropOut(o); const inp = $('#inp');
  if (o.t) inp.value = inp.value.trim() ? o.t + ' ' + inp.value : o.t;
  S.att.push(...o.att); renderTray(); renderOut(); renderOpts(); renderInput();
}
const outIm = (o) => o.att.filter((a) => !a.doc).map((a) => ({ s: a.s, w: a.w, h: a.h }));
// 排头那条传完了就发；上一条还没回执、或者电脑上正在跑，就等下一次来叫（postSend、refreshChat 会叫）
export function pump(cur) {
  const o = outOf(cur)[0]; if (!o || o.busy || o.att.some((a) => !a.s)) return;
  if (S.cur !== cur) return cur.running && !cur.id ? undefined : bgSend(cur, o);   // 新会话的第一条还没拿到 id：等 postSend 来叫
  if (cur.ext || (cur.running && !cur.id) || cur.pending.some((p) => p.st && p.st !== 'ok')) return;
  dropOut(o);
  const text = withDocs(o.t, o.att), im = outIm(o);
  if (cur.running) { renderOut(); enqueue(cur, text, im).then(() => pump(cur)); } else launch(cur, text, im, null, o.cid);
}
// 已经离开那个会话（回了列表、开了别的）：在后台发；发不出去隔一会再试
async function bgSend(cur, o) {
  o.busy = true;
  const body = { id: cur.id, cwd: cur.cwd, text: withDocs(o.t, o.att), images: outIm(o).map((m) => m.s), im: outIm(o), model: cur.sel.model, effort: cur.sel.effort, ultra: !!cur.sel.ultra && capsOf(cur.b).ultra, cid: o.cid, b: cur.b };
  let j = await api('/api/send', body);
  if (j.error === 'busy' && cur.id) j = await api('/api/send', { ...body, queue: true });
  o.busy = false;
  if (j.error) { setTimeout(() => pump(o.cur), 15000); return; }
  dropOut(o);
  if (!cur.id) { cur.id = j.id; localStorage.setItem('sel:' + j.id, JSON.stringify(cur.sel)); saveOut(); }
  if (S.cur === o.cur) { renderOut(); refreshChat(true); }   // 发的时候又点回来了
  pump(o.cur);
}
// 网页被关掉 / 刷新时还没走的：字和已经传好的附件记在本地，下次打开放回那个会话的草稿（没传完的要重新选）
let outKey = null;   // 每个页面一份，刷新后由 reviveOut 收回草稿
const OUT_KEY = () => outKey || (outKey = 'outbox:' + newCid());
export function saveOut() {
  try {
    if (!S.out.length) return localStorage.removeItem(OUT_KEY());
    localStorage.setItem(OUT_KEY(), JSON.stringify(S.out.map((o) => ({ k: o.cur.id || 'new', t: o.t, a: o.att.filter((a) => a.s).map(attKeep) }))));
  } catch {}
}
export function reviveOut() {
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith('outbox:'))) {
    let L = []; try { L = JSON.parse(localStorage.getItem(key)) || []; } catch {}
    localStorage.removeItem(key);
    for (const x of L.reverse()) {
      const d = loadDraft({ id: x.k === 'new' ? null : x.k });
      try { localStorage.setItem('draft:' + x.k, JSON.stringify({ t: [x.t, d.t].filter(Boolean).join('\n'), q: d.q || '', a: (x.a || []).concat(Array.isArray(d.a) ? d.a : []) })); } catch {}
    }
  }
}

export function initOutbox() {
  $('#msgs').addEventListener('click', (e) => {
    const row = e.target.closest('#obox .qrow'), o = row && S.out.find((x) => x.oid === +row.dataset.oid); if (!o || o.busy) return;
    if (e.target.closest('.qx')) { buzz(8); unOut(o); } else if (e.target.closest('.oe')) { buzz(8); retryOut(o); }
  });
  $('#msgs').addEventListener('error', (e) => { if (e.target.closest && e.target.closest('.upi')) e.target.style.visibility = 'hidden'; }, true);
  $('#msgs').addEventListener('load', (e) => { if (e.target.closest && e.target.closest('.upi')) e.target.style.visibility = ''; }, true);
  // 切到别的 App 时上传可能被系统掐断：回来自动接着传
  document.addEventListener('visibilitychange', () => { if (!document.hidden) for (const o of S.out) if (o.att.some((a) => a.err === '上传失败')) retryOut(o); });
}
