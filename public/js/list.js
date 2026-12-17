// 会话列表：分组、折叠、搜索、跑完了没看的橙点
import { KB, PER_GROUP, RM, S, isDesk, listShown } from './state.js';
import { $, $$, anim, esc, setHTML, tilde } from './util.js';
import { api } from './api.js';
import { BN, iconHTML, mergeBackends } from './backends.js';
import { applyBk } from './bkswitch.js';
import { renderInput } from './composer.js';
import { go } from './route.js';
import { hasDraft } from './draft.js';
import { notify, saveUnread } from './notify.js';
import { closeStream } from './stream.js';
import { hideQuota, renderRing, setQuota } from './quota.js';
import { closeViewer } from './viewer.js';
import { renderOpts } from './opts.js';
import { swFresh } from './switcher.js';
import { SH } from './share.js';
import { leavePanels } from './panel/index.js';

// 离开时它已经不在跑 = 结果看到了（电脑上跑的、推送断了靠轮询切回空闲的，都收不到 end）
export function leaveCur() { const c = S.cur; if (c && c.id && !c.running && !c.ext) S.seenEnd.add(c.id); }
export function showList() {
  SH.dotId = null;   // 再进同一个会话也重新查一遍有没有分享出去的链接
  leaveCur(); closeStream(); hideQuota(); closeViewer(true); S.cur = null; leavePanels();
  $('#chat').hidden = true; $('#list').hidden = false;
  document.title = BN();
  if (S.list) renderList();
  loadList();
}
export async function loadList() {
  const j = await api('/api/sessions');
  if (S.vtDone) await S.vtDone;
  if (j.error) { if (!S.list) setHTML($('#groups'), `<div class="empty">${esc(j.error)}</div>`); return; }
  S.list = j;
  for (const [b, q] of Object.entries(j.quota || {})) if (!(S.cur && S.cur.running && S.cur.b === b)) setQuota(b, q);   // 跑着的那个后端以推送为准
  if (j.backends && mergeBackends(j.backends)) { applyBk(); if (S.cur) renderInput(); }   // 当前后端的模型表变了：转盘和 chip 重画
  trackDone(j.items);
  swFresh();
  if (listShown()) renderList();
  renderRing();
  if (S.cur && !S.cur.id) renderOpts(); // 新会话的文件夹那一行要用列表里的 folders
}
// 列表里看到本服务跑的会话（r=1；别的程序在跑的 r=2 会时断时续，不算）从「在跑」变成「没在跑」，
// 而当时没开着它看 → 标一个橙点（打开就消），窗口在后台就弹通知
function trackDone(items) {
  const now = new Set(items.filter((x) => x.r === 1).map((x) => x.id)), prev = S.runIds;
  S.runIds = now; if (!prev) return;
  let ch = false;
  for (const id of prev) {
    if (now.has(id)) continue;
    if (S.seenEnd.delete(id)) continue;                    // 开着看它跑完的
    if (S.cur && S.cur.id === id && !$('#chat').hidden) continue;
    const x = items.find((y) => y.id === id); if (!x) continue;
    S.unread.add(id); ch = true; notify(x.t, '跑完了', id);
  }
  S.seenEnd.clear();
  if (ch) saveUnread();
}

export const wsOf = (x) => x.f || (x.app ? '~' : x.g);   // 这条会话在哪个文件夹；适配器自己的组（app）没有文件夹，当在 home
const ofBk = (x) => x.b === S.bk;
// recent：1 = 「最近」里的行（文件夹名写在行尾）；2 = 同一条在上面「最近」里已经有了（标题飞过去的动画一页只能有一个起点）
function itemHTML(x, showGroup, recent) {
  const meta = (recent === 1 ? '' : showGroup ? x.g : x.f) || '';   // 列表行不写日期时间
  const cls = (S.vtId === x.id && recent !== 2 ? ' vt' : '') + (S.cur && S.cur.id === x.id ? ' on' : '');
  return `<a class="it${cls}" href="#/s/${x.id}" title="${esc(x.t)}"><div class="t"><span${x.r ? ' class="shim"' : ''}>${esc(x.t)}</span>${hasDraft(x.id) ? '<svg class="dr" width="13" height="13"><use href="#i-pen"/></svg>' : ''}${S.unread.has(x.id) && !x.r ? '<i class="dot"></i>' : ''}${recent === 1 ? `<em class="wk">${esc(wsOf(x))}</em>` : ''}</div>${meta ? `<div class="m">${esc(meta)}</div>` : ''}</a>`;
}
// 折叠的组底下压着一摞纸：越多越厚
function stackHTML(n) { const k = n >= 10 ? 3 : n >= 2 ? 2 : 1; return `<div class="stk" style="height:${k * 5 + 1}px">${'<i></i>'.repeat(k)}</div>`; }
const REC = '/recent';   // 「最近」在 collapsed 里的键；带斜杠，不会和文件夹名撞
// 混合模式的行：行首带后端图标（落地前透明），行尾写文件夹名
function mixItemHTML(x) {
  const cls = S.cur && S.cur.id === x.id ? ' on' : '';
  return `<a class="it mixc${cls}" href="#/s/${x.id}" data-b="${esc(x.b)}" title="${esc(x.t)}"><span class="bic" data-b="${esc(x.b)}">${iconHTML(x.b)}</span><div class="t"><span${x.r ? ' class="shim"' : ''}>${esc(x.t)}</span>${hasDraft(x.id) ? '<svg class="dr" width="13" height="13"><use href="#i-pen"/></svg>' : ''}${S.unread.has(x.id) && !x.r ? '<i class="dot"></i>' : ''}</div><em class="wk">${esc(wsOf(x))}</em></a>`;
}
export function renderList() {
  const box = $('#groups'); const q = $('#q').value.trim().toLowerCase();
  if (S.mix && S.backends.length < 2) { S.mix = false; try { localStorage.removeItem('mix'); } catch {} }
  const all = (S.list && S.list.items) || [];
  const items = S.mix ? all : all.filter(ofBk);
  if (q) {
    const hit = items.filter((x) => x.t.toLowerCase().includes(q) || x.g.toLowerCase().includes(q)).slice(0, 150);
    setHTML(box, hit.length ? hit.map((x) => (S.mix ? mixItemHTML(x) : itemHTML(x, true))).join('') : '<div class="empty">没有</div>');
    markKb();
    return;
  }
  if (S.mix) {
    const list = items.slice().sort((a, b) => b.m - a.m).slice(0, 300);
    let h = `<div class="grp mixh"><span><b>全部会话</b></span><span><i>${list.length}</i></span></div>`;
    h += list.map(mixItemHTML).join('') || '<div class="empty">还没有会话</div>';
    setHTML(box, h);
    markKb();
    return;
  }
  const groups = new Map();
  for (const x of items) { if (!groups.has(x.g)) groups.set(x.g, []); groups.get(x.g).push(x); }
  let h = '';
  // 手机首页最上面一段「最近」：不分文件夹，最新 6 条。它不是文件夹，所以没有 + 和条数；下面各文件夹里照样有这几条
  const rec = !isDesk() && groups.size > 1 && items.length > 6 ? items.slice(0, 6) : [], recOn = new Set();
  const gname = (g, closed, arr) => (closed && arr.some((x) => x.r) ? `<b class="shim">${esc(g)}</b>` : `<b>${esc(g)}</b>`);   // 折起来时里面有在跑的：组名流光；展开就只有那一行流光
  if (rec.length) {
    const closed = !!S.collapsed[REC];
    h += `<div class="grp${closed ? ' closed' : ''}" data-g="${REC}"><span><svg class="cv" width="16" height="16"><use href="#i-d"/></svg>${gname('最近', closed, rec)}</span></div>`;
    if (closed) h += stackHTML(rec.length);
    else { rec.forEach((x) => recOn.add(x.id)); h += '<div class="gi">' + rec.map((x) => itemHTML(x, false, 1)).join('') + '</div>'; }
  }
  for (const [g, arr] of groups) {
    const closed = !!S.collapsed[g];
    // 电脑版：组名悬停出一个 +，在这个文件夹里开新会话
    const gc = arr[0].app ? '~' : (arr[0].c || '~');
    h += `<div class="grp${closed ? ' closed' : ''}" data-g="${esc(g)}"><span><svg class="cv" width="16" height="16"><use href="#i-d"/></svg>${gname(g, closed, arr)}</span><span><button class="gn" data-cwd="${esc(gc)}" aria-label="新会话" title="${esc(tilde(gc))}"><svg width="14" height="14"><use href="#i-plus"/></svg></button><i>${arr.length}</i></span></div>`;
    if (closed) { h += stackHTML(arr.length); continue; }
    const lim = S.showAll[g] ? arr.length : PER_GROUP;
    h += '<div class="gi">' + arr.slice(0, lim).map((x) => itemHTML(x, false, recOn.has(x.id) ? 2 : 0)).join('');
    if (arr.length > lim) h += `<div class="more" data-more="${esc(g)}">+${arr.length - lim}</div>`;
    h += '</div>';
  }
  setHTML(box, h || '<div class="empty">还没有会话</div>');
  markKb();
}
// 搜索框里 ↑↓ 选、Enter 打开（快速切换）；有字时默认是第一条
function markKb() {
  const rows = $$('#groups .it'), q = $('#q').value.trim();
  const i = S.kb != null ? S.kb : (q && KB ? 0 : -1);
  rows.forEach((r, k) => r.classList.toggle('kb', k === i));
  if (S.kb != null && rows[i]) rows[i].scrollIntoView({ block: 'nearest' });
}
const grpEl = (k) => $$('.grp', $('#groups')).find((e) => e.dataset.g === k);
function toggleGroup(g) {
  const k = g.dataset.g, closing = !S.collapsed[k];
  if (closing) S.collapsed[k] = 1; else delete S.collapsed[k];
  localStorage.setItem('collapsed:' + S.bk, JSON.stringify(S.collapsed));
  const gi = g.nextElementSibling;
  if (closing && !RM && gi && gi.classList.contains('gi')) {
    const h = gi.offsetHeight; gi.style.overflow = 'hidden'; g.classList.add('closed');
    gi.animate([{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: Math.min(420, 220 + h / 5), easing: 'cubic-bezier(.5,0,.3,1)', fill: 'forwards' })
      .finished.then(() => {
        renderList();
        const st = grpEl(k) && grpEl(k).nextElementSibling;
        if (st && st.classList.contains('stk')) anim(st, [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'ease-out' });
      }, () => {});
    return;
  }
  renderList();
  const ng = grpEl(k), ngi = ng && ng.nextElementSibling;
  if (!closing && !RM && ngi && ngi.classList.contains('gi')) {
    const h = ngi.offsetHeight; ngi.style.overflow = 'hidden';
    ngi.animate([{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: Math.min(420, 220 + h / 5), easing: 'cubic-bezier(.3,0,.2,1)' })
      .finished.then(() => { ngi.style.overflow = ''; }, () => {});
  }
}

export function initList() {
  setInterval(() => { if (listShown() && !document.hidden) loadList(); }, 15000);
  $('#q').addEventListener('input', () => { S.kb = null; renderList(); });
  $('#q').addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const rows = $$('#groups .it'), q = $('#q');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!rows.length) return; e.preventDefault();
      const i = S.kb != null ? S.kb : (q.value.trim() ? 0 : -1);
      S.kb = Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))); markKb();
    } else if (e.key === 'Enter') {
      if (S.kb == null && !q.value.trim()) return;
      const r = rows[S.kb != null ? S.kb : 0]; if (!r) return;
      e.preventDefault();
      if (isDesk()) { q.value = ''; S.kb = null; renderList(); }
      go(r.getAttribute('href'), r);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      S.kb = null;
      if (q.value) { q.value = ''; renderList(); } else { q.blur(); if (KB && S.cur && !$('#chat').hidden) $('#inp').focus(); }
    }
  });
  $('#groups').addEventListener('click', (e) => {
    const gn = e.target.closest('.gn');
    if (gn) { e.stopPropagation(); go('#/n/' + (gn.dataset.cwd === '~' ? '~' : encodeURIComponent(gn.dataset.cwd))); return; }
    const g = e.target.closest('.grp'); const more = e.target.closest('.more'); const it = e.target.closest('.it');
    if (it && (e.metaKey || e.ctrlKey || e.shiftKey || e.button)) return; // Cmd/Ctrl 点 = 新标签页打开，照浏览器默认
    if (g && !g.classList.contains('mixh')) toggleGroup(g);
    else if (g) return;
    else if (more) { S.showAll[more.dataset.more] = 1; renderList(); }
    else if (it) { e.preventDefault(); go(it.getAttribute('href'), it); }
  });
  $('#newBtn').onclick = () => go('#/n/~'); // 新会话直接建在 home（建的是当前后端的）
}
