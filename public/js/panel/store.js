// 面板的数据和同步：页面手里这个会话的面板（apps），用户动过还没存的改动（pend），和服务器之间的快照 / 存盘 / 事件。
// 服务器说了算：AI 的改动、别的设备的选择都以服务器发来的为准；用户在这边刚动过、还没存上的改动叠在最上面，不会被盖掉。
// 这个模块不碰 DOM，要重画时通知 hooks（view.js 登记）。
import { api } from '../api.js';

export const PN = {
  sid: '', b: '',
  /** 面板 id → { id, kind, title, about, submit, rev, items, data, state, filed, err, fresh, dot, top, frame, hold } */
  apps: new Map(),
  /** 用户现在看的那个 */
  cur: '',
  /** 这个页面的标记：服务器广播别的设备的改动时带上它，自己的改动不用再收一遍 */
  from: 'd' + Math.random().toString(36).slice(2, 10),
  /** 动过还没存上的改动：面板 id → { v, done, values, focus, err } */
  pend: new Map(),
  saveT: 0, retryT: 0,
};
/** view.js 登记：changed(app, info) 面板来了 / 变了；removed(id) 没了；synced() 整体对齐过一遍 */
export const hooks = { changed() {}, removed() {}, synced() {} };

// ---------- 存盘：只带动过的字段 ----------
function mergeDelta(into, d) {
  if (d.v) { into.v ||= {}; for (const [i, fv] of Object.entries(d.v)) into.v[i] = { ...(into.v[i] || {}), ...fv }; }
  if (d.done) into.done = { ...(into.done || {}), ...d.done };
  if (d.values) into.values = { ...(into.values || {}), ...d.values };
  if (d.focus) into.focus = d.focus;
  if (d.err) into.err = d.err;
  return into;
}
/** 记一笔改动（d 可以是空的：只是告诉服务器用户现在在看这个面板），稍后一起存 */
export function mark(pid, d = {}) {
  PN.pend.set(pid, mergeDelta(PN.pend.get(pid) || {}, d));
  clearTimeout(PN.saveT);
  PN.saveT = setTimeout(flush, 250);
}
function takeBody() {
  const panels = Object.fromEntries(PN.pend);
  PN.pend = new Map();
  return { id: PN.sid, from: PN.from, cur: PN.cur, panels };
}
export const hasPend = () => PN.pend.size > 0;
/** 立刻把没存的存上。存不上（断网等）就放回去，几秒后再试 */
export async function flush() {
  clearTimeout(PN.saveT);
  if (!PN.sid || !PN.pend.size) return true;
  const body = takeBody();
  const j = await api('/api/panel/state', body);
  if (j.error) {
    if (PN.sid === body.id) {   // 还在这个会话里：放回去，新的改动盖在旧的上面
      for (const [pid, d] of Object.entries(body.panels)) PN.pend.set(pid, mergeDelta(d, PN.pend.get(pid) || {}));
      clearTimeout(PN.retryT);
      PN.retryT = setTimeout(flush, j.auth ? 60000 : 3000);
    }
    return false;
  }
  return true;
}
/** 离开页面时（pagehide）：能发多少发多少 */
export function beacon() {
  if (!PN.sid || !PN.pend.size) return;
  try { navigator.sendBeacon('/api/panel/state', new Blob([JSON.stringify(takeBody())], { type: 'application/json' })); } catch {}
}
/** 提交用：要一并带上的没存的改动（取走，失败时用 putBack 放回） */
export function takePend() { return takeBody(); }
export function putBack(body) {
  for (const [pid, d] of Object.entries(body.panels)) PN.pend.set(pid, mergeDelta(d, PN.pend.get(pid) || {}));
}

// ---------- 把改动并进本地状态 ----------
/** 服务器发来的一份增量（别的设备的选择） */
export function applyDelta(app, d) {
  const s = app.state;
  if (app.kind === 'decl') {
    for (const [i, fv] of Object.entries(d.v || {})) s.values[i] = { ...(s.values[i] || {}), ...fv };
    for (const [i, on] of Object.entries(d.done || {})) { if (on) s.done[i] = 1; else delete s.done[i]; }
    if (d.focus) s.focus = d.focus;
  } else if (d.values) Object.assign(s.values, d.values);
  if ('sent' in d) s.sent = d.sent ? 1 : 0;
}
/** 用户动过还没存上的，叠回服务器给的状态上面 */
function overlayPend(app) {
  const d = PN.pend.get(app.id);
  if (d) applyDelta(app, { ...d, sent: undefined });
  if (d && (d.v || d.values || d.done)) app.state.sent = 0;
}

// ---------- 快照和事件 ----------
function put(v, extra = {}) {
  const old = PN.apps.get(v.id);
  const app = old || { id: v.id, fresh: new Set(), dot: 0, top: 0, frame: null, hold: false };
  const before = old ? JSON.stringify([old.state, old.title, old.submit, old.err]) : '';
  const specChanged = !old || old.rev !== v.rev;
  Object.assign(app, { kind: v.kind, title: v.title, about: v.about, submit: v.submit, rev: v.rev, items: v.items, data: v.data, filed: v.filed, err: v.err || '' });
  app.state = v.state;
  overlayPend(app);
  PN.apps.set(v.id, app);
  const stateChanged = before !== JSON.stringify([app.state, app.title, app.submit, app.err]);
  hooks.changed(app, { isNew: !old, specChanged, stateChanged, added: extra.added, live: extra.live });
}
function remove(id) {
  PN.apps.delete(id); PN.pend.delete(id);
  hooks.removed(id);
}
export function reset() {
  clearTimeout(PN.saveT); clearTimeout(PN.retryT);
  for (const id of [...PN.apps.keys()]) remove(id);
  PN.sid = ''; PN.b = ''; PN.cur = ''; PN.pend = new Map();
  hooks.synced();
}
/** 拉一遍快照对齐（打开会话时、推送重连时、回到前台时） */
export async function sync() {
  const sid = PN.sid;
  if (!sid) return;
  const j = await api('/api/panel?id=' + sid);
  if (PN.sid !== sid || j.error || !Array.isArray(j.panels)) return;
  const ids = new Set(j.panels.map((p) => p.id));
  for (const id of [...PN.apps.keys()]) if (!ids.has(id)) remove(id);
  for (const p of j.panels) put(p);
  if (!PN.apps.has(PN.cur)) PN.cur = PN.apps.has(j.cur) ? j.cur : [...PN.apps.keys()][0] || '';
  hooks.synced();
}
export async function open(sid, b) {
  if (PN.sid === sid) return sync();
  reset();
  PN.sid = sid; PN.b = b;
  return sync();
}
/** SSE 推来的面板事件 */
export function onEvent(d) {
  if (d.k === 'panel' && d.panel) {
    put(d.panel, { added: d.added, live: d.live });
    if (!PN.cur || !PN.apps.has(PN.cur)) PN.cur = d.id;
    hooks.synced();
  } else if (d.k === 'pclose') {
    remove(d.id);
    if (PN.cur === d.id) PN.cur = [...PN.apps.keys()][0] || '';
    hooks.synced();
  } else if (d.k === 'pstatus') {
    const app = PN.apps.get(d.id);
    if (!app || d.from === PN.from) return;
    const before = JSON.stringify(app.state);
    applyDelta(app, d);
    overlayPend(app);
    if (d.filed) app.filed = d.filed;
    if (JSON.stringify(app.state) !== before) hooks.changed(app, { isNew: false, specChanged: false, stateChanged: true, remote: d });
  }
}
