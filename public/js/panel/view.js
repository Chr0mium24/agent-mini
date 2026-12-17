// 面板这一栏的页面：标签、逐项的小条、正文（声明式面板由这里画）、底部按钮，以及手机上「对话 ↔ 临时应用」的整页切换。
// 数据和同步在 store.js；HTML 面板的 iframe 在 frames.js；这里只管画和点。
import { capsOf } from '../backends.js';
import { S, isDesk, lsJSON } from '../state.js';
import { $ } from '../util.js';
import { el, fileURL } from './dom.js';
import { makeField } from './fields/index.js';
import { initFrames, mountFrame, pushLive, sendThemes, stopMedia } from './frames.js';
import { PN, flush, hooks, mark } from './store.js';
import { submitPanel } from './submit.js';
import { watchTheme } from './theme.js';

const COLUMN = matchMedia('(min-width: 1180px)');
/** 电脑版够宽时，面板是对话右边并排的一栏（对话和面板同时看得见） */
export const isColumn = () => isDesk() && COLUMN.matches;
export const inPanel = () => document.documentElement.classList.contains('inpl');
/** 电脑版右栏被用户收起来了（按会话记在本机 localStorage；不影响服务器上的面板，也不影响别的设备） */
const COLKEY = 'pnlcol';
const collapsedIds = () => lsJSON(COLKEY, []);
const isCollapsed = () => collapsedIds().includes(PN.sid);
/** 现在用户看得见面板吗 */
const seen = () => !!PN.apps.size && (isColumn() ? !isCollapsed() : inPanel());
const cur = () => PN.apps.get(PN.cur) || null;
const root = document.documentElement;

let drawn = '';                       // 正文 / 标签现在对着哪个面板
let shown = '';                       // 声明式正文里现在画的是哪一项
let held = false, owed = false;       // 用户正按着 / 打字：这时不重画，欠着，放开再补

// ---------- 整体：有没有面板、手机上切到哪边 ----------
/** 这个会话有没有面板可看：后端要支持（caps.panels），而且真有面板 */
const available = () => !!S.cur && capsOf(S.cur.b).panels && PN.apps.size > 0;
export function refreshVisible() {
  const on = available();
  root.classList.toggle('hasp', on);
  root.classList.toggle('pcol', on && isColumn() && isCollapsed());
  $('#pnl').hidden = !on;
  $('#pbtn').hidden = !on;
  if (!on && inPanel()) setInPanel(false);
  if (on && !cur()) usePanel([...PN.apps.keys()][0]);
}
/** 收起 / 展开电脑版右栏（只动本机的显示，面板数据留在服务器上；删除只给 AI 的 close_panel） */
export function setCollapsed(v) {
  const ids = new Set(collapsedIds());
  if (v) ids.add(PN.sid); else ids.delete(PN.sid);
  try { localStorage.setItem(COLKEY, JSON.stringify([...ids].slice(-100))); } catch { /* 存不了就算了 */ }
  $('#pbtn').classList.remove('dot');
  refreshVisible();
}
export function setInPanel(a) {
  root.classList.toggle('inpl', a);
  $('#pbtn').classList.remove('dot');
  if (a) { const i = $('#inp'); if (i) i.blur(); } else stopMedia();
}
function pulse() { if (available() && !seen()) $('#pbtn').classList.add('dot'); }

// ---------- 标签 ----------
function tabs() {
  $('#ptabs').replaceChildren(...[...PN.apps.values()].map((a) => {
    const b = el('button', (a.id === PN.cur ? 'on' : '') + (a.dot ? ' dot' : ''), a.title || a.id);
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', a.id === PN.cur);
    b.onclick = () => { if (a.id !== PN.cur) usePanel(a.id); };
    return b;
  }));
}
/** 切到某个面板；HTML 的 iframe 一直活着不重载，每个面板各记各的滚动位置 */
export function usePanel(id) {
  const a = PN.apps.get(id);
  if (!a) return;
  const old = cur();
  if (old && drawn === old.id) old.top = $('#pbody').scrollTop;
  stopMedia();
  PN.cur = id; drawn = id; a.dot = 0; shown = ''; owed = held = false;
  mark(id);   // 告诉服务器用户现在在看这个
  for (const x of PN.apps.values()) if (x.frame) x.frame.style.visibility = x.id === id ? 'inherit' : 'hidden';
  const html = a.kind === 'html';
  $('#pbody').hidden = html; $('#pstrip').hidden = html;
  $('#pframes').style.pointerEvents = html ? 'auto' : 'none';
  tabs(); foot(); errBar();
  if (!html) { render(); $('#pbody').scrollTop = a.top; }
}

// ---------- 声明式面板 ----------
const left = (a) => a.items.filter((i) => !a.state.done[i.id]);
const now = (a) => a.items.find((i) => i.id === a.state.focus) || a.items[0];
function strip() {
  const a = cur(), box = $('#pstrip');
  if (!a || a.kind !== 'decl') return;
  const it = now(a);
  box.hidden = a.items.length < 2;
  box.replaceChildren(...a.items.map((x, n) => {
    const isNew = [...a.fresh].some((k) => k.startsWith(x.id + '/')) && x !== it;
    const b = el('button', (a.state.done[x.id] ? 'done ' : '') + (x === it ? 'on ' : '') + (isNew ? 'new' : ''), n + 1);
    b.setAttribute('aria-label', x.title);
    b.onclick = () => go(x.id);
    return b;
  }));
  const on = box.querySelector('.on');
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  foot();
}
function go(id) {
  const a = cur();
  if (!a) return;
  a.state.focus = id; mark(a.id, { focus: id });
  render();
}
function render() {
  const a = cur();
  if (!a || a.kind !== 'decl') return;
  const it = now(a), body = $('#pbody');
  if (!it) return;
  a.state.focus = it.id;
  if (shown !== it.id) body.scrollTop = 0;
  shown = it.id;
  const pid = a.id, vals = () => (a.state.values[it.id] ||= {});
  const lone = a.items.length === 1 && (it.title === a.title || it.fields.some((f) => f.label));   // 只有一项时，标签和字段名已经说清了
  body.replaceChildren(...(lone ? [] : [el('h2', '', it.title)]), ...it.fields.map((f) => {
    const e = makeField(it.fields.length === 1 && a.items.length > 1 ? { ...f, label: '' } : f, { url: (p) => fileURL(PN.sid, p) });
    e.fresh = new Set((f.options || []).map((o) => o.id).filter((o) => a.fresh.has(`${it.id}/${o}`)));
    e.value = vals()[f.id];
    const change = () => {
      const v = e.value, st = a.state;
      (st.values[it.id] ||= {})[f.id] = v;
      const had = st.done[it.id];
      delete st.done[it.id]; st.sent = 0;
      mark(pid, { v: { [it.id]: { [f.id]: v } }, ...(had ? { done: { [it.id]: 0 } } : {}) });
      strip();
    };
    e.addEventListener('change', change); e.addEventListener('input', change);
    return e;
  }));
  strip();
  // 刚被 AI 加的选项闪一下，之后不再标
  const fresh = a.fresh;
  if (seen()) setTimeout(() => { for (const k of fresh) if (k.startsWith(it.id + '/')) fresh.delete(k); }, 1800);
}
/** 手按着、正在打字时不重画（会打断用户），放开了再补 */
const typing = () => !!document.activeElement && document.activeElement.matches('#pbody :is(textarea,input:not([type=range],[type=checkbox]))');
function free() {
  held = false;
  if (!owed) return;
  owed = false;
  const a = cur();
  if (a && a.kind === 'decl') render();
}
function redraw(a) {
  if (a.id !== PN.cur || a.kind !== 'decl') return;
  if (held || typing()) { owed = true; return; }
  render();
}

// ---------- 底部按钮、提交 ----------
function foot() {
  const a = cur(), g = $('#pgo');
  if (!a) return;
  const html = a.kind === 'html', L = html ? [] : left(a), it = html ? null : now(a);
  const last = html || a.items.length === 1 || !L.length || (L.length === 1 && L[0] === it);
  g.textContent = a.state.sent ? '已提交' : last ? a.submit : '定了，下一项';
  g.className = 'pgo' + (last ? ' sub' : '');
  g.disabled = !!a.state.sent;
}
function notice(text) {
  const box = $('#perr');
  box.textContent = text; box.hidden = false;
  setTimeout(errBar, 4000);
}
async function submit(a) {
  stopMedia();
  a.state.sent = 1; foot();
  await flush();   // 先把没存的存上
  const j = await submitPanel(a);
  if (j.error) {
    a.state.sent = 0; foot();
    notice(j.error === 'busy' ? '这个会话正在跑，稍后再提交' : `没提交成功（${j.error}）`);
    return;
  }
  a.state.sent = 1; a.filed = j.name || a.filed; foot();
  const next = [...PN.apps.values()].find((x) => !x.state.sent && x !== a);
  if (next) usePanel(next.id);
  if (!isColumn() && !next) setInPanel(false);   // 手机上提交完回到对话，看 AI 干活
}
function errBar() {
  const a = cur(), box = $('#perr');
  box.hidden = !(a && a.err);
  if (a && a.err) box.textContent = `这个面板的脚本出错了：${a.err}（已记下，下次对话时 AI 能看到）`;
}

// ---------- HTML 面板的 iframe ----------
function reloadFrame(a) {
  a.late = false;
  mountFrame(a, $('#pframes')).style.visibility = a.id === PN.cur ? 'inherit' : 'hidden';
}

// ---------- store 的通知 ----------
hooks.changed = (a, info) => {
  if (info.added) for (const [i, o] of info.added) a.fresh.add(`${i}/${o}`);
  if (a.kind === 'html') {
    if (info.specChanged) { if (a.hold) a.late = true; else reloadFrame(a); }
    else if (info.live) pushLive(a, info.live);
    else if (info.remote && info.remote.values) pushLive(a, { values: info.remote.values });
  }
  refreshVisible();   // 第一个面板来了：这里会选中它
  if (a.id !== PN.cur) { if (info.isNew || info.specChanged) a.dot = 1; tabs(); }
  else if (info.specChanged || info.stateChanged) { tabs(); foot(); errBar(); redraw(a); }
  if (info.live || info.specChanged || info.isNew) pulse();
};
hooks.removed = (id) => {
  const a = PN.apps.get(id);
  if (a && a.frame) a.frame.remove();
  if (drawn === id) { drawn = ''; $('#pbody').replaceChildren(); }
};
hooks.synced = () => {
  for (const a of PN.apps.values()) if (a.kind === 'html' && !a.frame) reloadFrame(a);
  refreshVisible();
  const a = cur();
  if (a && drawn !== a.id) usePanel(a.id); else { tabs(); foot(); }
};

// ---------- 启动 ----------
export function initView() {
  $('#pbtn').onclick = () => { if (isColumn()) setCollapsed(false); else setInPanel(!inPanel()); };
  $('#pgo').onclick = () => {
    const a = cur();
    if (!a || a.state.sent) return;
    navigator.vibrate?.(8);
    if (a.kind === 'html') return void submit(a);
    const it = now(a);
    a.state.done[it.id] = 1; mark(a.id, { done: { [it.id]: 1 } });
    if (left(a).length) { const n = a.items.indexOf(it); return go([...a.items.slice(n + 1), ...a.items].find((i) => !a.state.done[i.id]).id); }
    strip(); submit(a);
  };
  // 右上角的 × 只是「收起」：手机回到对话，电脑把右栏收成角落按钮；面板数据还在，再点按钮就能展开。删除只由 AI 的 close_panel 做
  $('#pclose').onclick = () => {
    if (!cur()) return;
    if (isColumn()) setCollapsed(true); else setInPanel(false);
  };
  const body = $('#pbody');
  body.addEventListener('pointerdown', () => { held = true; });
  for (const n of ['pointerup', 'pointercancel']) addEventListener(n, () => { if (held) setTimeout(() => typing() || free()); });
  body.addEventListener('focusin', () => { if (typing()) held = true; });
  body.addEventListener('focusout', () => setTimeout(() => typing() || free()));
  initFrames({ submit, changed: () => foot(), err: () => errBar(), reload: (a) => reloadFrame(a) });
  watchTheme(sendThemes);
  COLUMN.addEventListener('change', () => { refreshVisible(); sendThemes(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && inPanel() && !isColumn()) setInPanel(false); });
}
