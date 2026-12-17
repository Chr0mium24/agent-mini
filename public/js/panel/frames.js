// HTML 面板的 iframe 这一头：造 iframe、收它发来的话（存 / 提交 / 要图 / 报错）、给它送配色和 AI 改的值。
// iframe 在沙箱里（sandbox.js），和页面之间只有 postMessage；这里认「来源窗口 = 某个面板的 iframe」，别的来源一概不理。
import { PN, mark } from './store.js';
import { fileURL } from './dom.js';
import { makeFrame } from './sandbox.js';
import { themeVars } from './theme.js';

const MAX_FILE = 8e6;   // 图片转成 data 地址送进 iframe：太大的不送
let host = { submit() {}, changed() {}, err() {}, reload() {} };

export function mountFrame(app, box) {
  if (app.frame) app.frame.remove();
  const f = makeFrame(document, PN.sid, app);
  f.addEventListener('load', () => sendTheme(f));
  app.frame = f; app.hold = false; app.late = false;
  box.append(f);
  return f;
}
const win = (app) => (app.frame ? app.frame.contentWindow : null);
export function sendTheme(f) { if (f && f.contentWindow) f.contentWindow.postMessage({ k: 'theme', vars: themeVars() }, '*'); }
export function sendThemes() { for (const a of PN.apps.values()) sendTheme(a.frame); }
/** AI 改了值 / data（不重载）：直接送进去 */
export function pushLive(app, live) {
  const w = win(app);
  if (w) w.postMessage({ k: 'set', values: (live && live.values) || {}, data: live && live.data }, '*');
}
export function stopMedia() { for (const a of PN.apps.values()) { const w = win(a); if (w) w.postMessage({ k: 'stop' }, '*'); } }

function toDataURL(blob) {
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
}
async function sendFile(app, rid, path) {
  let url = '', error = '';
  try {
    const r = await fetch(fileURL(PN.sid, path));
    if (!r.ok) throw new Error('读不到这张图（只能用本会话工作目录下的图片）');
    const b = await r.blob();
    if (b.size > MAX_FILE) throw new Error('图片太大了（超过 8 MB）');
    url = await toDataURL(b);
  } catch (e) { error = (e && e.message) || '读不到这张图'; }
  const w = win(app);
  if (w) w.postMessage({ k: 'file', rid, url, error }, '*');
}

function onMessage(e) {
  const app = [...PN.apps.values()].find((a) => a.frame && a.frame.contentWindow === e.source);
  if (!app) return;
  const m = e.data;
  if (!m || typeof m !== 'object') return;
  if (m.k === 'ready') sendTheme(app.frame);
  else if (m.k === 'held') { app.hold = !!m.v; if (!app.hold && app.late) host.reload(app); }
  else if (m.k === 'save' || m.k === 'submit') {
    const v = m.state && typeof m.state === 'object' ? m.state : {}, cur = app.state.values, changed = {};
    for (const k of Object.keys(v)) if (JSON.stringify(v[k]) !== JSON.stringify(cur[k])) changed[k] = v[k];
    if (Object.keys(changed).length) {
      Object.assign(cur, changed); app.state.sent = 0;
      mark(app.id, { values: changed }); host.changed(app);
    }
    if (m.k === 'submit' && !app.state.sent) host.submit(app);
  } else if (m.k === 'file') sendFile(app, m.rid, String(m.path || ''));
  else if (m.k === 'err') { const t = String(m.t || '').slice(0, 300); app.err = t; mark(app.id, { err: t }); host.err(app); }
}
export function initFrames(h) { host = h; addEventListener('message', onMessage); }
