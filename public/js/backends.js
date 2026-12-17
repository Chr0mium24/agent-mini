// 后端表：名字、图标、能力、模型。页面里按后端名字做的区别只允许出现在这个文件的图标表（和 css/themes.css）里；
// 其余地方一律看 caps（quota / compact / ultra）或这里的函数。
// 表来自 index.html 里的 BOOT.backends（首帧就有），/api/sessions 回来时再更新 models / def。
import { EFFORTS, S, lsJSON } from './state.js';

// 三个自己画的中性字形（24×24，跟着文字色）。没有登记的后端用名字的首字母
const GLYPHS = {
  claude: '<path d="M5.5 4.5h13a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6.2l-4 3.5v-3.5H5.5a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><circle cx="8.5" cy="11" r="1.2" fill="currentColor"/><circle cx="12" cy="11" r="1.2" fill="currentColor"/><circle cx="15.5" cy="11" r="1.2" fill="currentColor"/>',
  codex: '<rect x="2.5" y="4.5" width="19" height="15" rx="3.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15h4.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  pi: '<path d="M4 7h16M9 7v11M15.2 7v8.5a2.5 2.5 0 0 0 2.5 2.5H19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
};
const letter = (name) => {
  const c = String(name || '?').trim().charAt(0).toUpperCase() || '?';
  const e = c.replace(/[&<>"']/g, '?');
  return `<circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" stroke-width="1.9"/><text x="12" y="16.2" text-anchor="middle" font-size="12" font-weight="700" fill="currentColor" font-family="-apple-system,'PingFang SC','Helvetica Neue',sans-serif">${e}</text>`;
};
/** 左上角按钮一面的内容（svg 里面的东西） */
export const iconSVG = (id) => GLYPHS[id] || letter((bkInfo(id) || {}).name || id);

const NO_CAPS = { quota: false, compact: false, ultra: false };
export const bkInfo = (id) => S.backends.find((b) => b.id === id) || null;
export const hasBk = (id) => !!bkInfo(id);
export const bkName = (id) => (bkInfo(id) || {}).name || id || 'agent-mini';
export const BN = () => bkName(S.bk);
export const capsOf = (id) => ({ ...NO_CAPS, ...((bkInfo(id) || {}).caps || {}) });
// 模型表：线上是 [id, 显示名] 的数组；也容忍 { id, label }
export const modelsOf = (id) => ((bkInfo(id) || {}).models || []).map((m) => (Array.isArray(m) ? m : [m.id, m.label || m.id]));
export const curModels = () => modelsOf(S.bk);
/** 按切换顺序的下一个后端（最后一个接回第一个） */
export function nextBk(id = S.bk) {
  const l = S.backends, i = l.findIndex((b) => b.id === id);
  return l.length ? l[(i + 1) % l.length].id : id;
}

/** 浏览器顶栏颜色 = 当前配色的 --bg；只有跟当前明暗匹配的那个 meta 起作用 */
export function syncThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (!bg) return;
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) if (matchMedia(m.media).matches) m.content = bg;
}
/** 换后端：配色（css/themes.css 里的 html[data-bk]）+ 顶栏颜色 */
export function applyTheme() {
  document.documentElement.dataset.bk = S.bk;
  syncThemeColor();
}

/** /api/sessions 带回来的后端表：同 id 的更新 models / def / caps / name。返回当前后端的模型表是不是变了 */
export function mergeBackends(src) {
  const arr = Array.isArray(src) ? src : Object.entries(src || {}).map(([id, v]) => ({ id, ...(v || {}) }));
  let changed = false;
  for (const n of arr) {
    const b = n && bkInfo(n.id); if (!b) continue;
    if (n.id === S.bk && JSON.stringify([b.models, b.def]) !== JSON.stringify([n.models || b.models, n.def || b.def])) changed = true;
    for (const k of ['name', 'caps', 'models', 'def']) if (n[k] != null) b[k] = n[k];
  }
  return changed;
}

// 模型名的短写：转盘里有就用显示名的第一个词；没有（别的程序开的会话用了转盘外的模型）就从 id 里挑一个像名字的词
export function shortModel(m) {
  const f = curModels().find((x) => x[0] === m);
  if (f) return f[1].split(' ')[0];
  const t = String(m || '').split('/').pop().split('-').filter((w) => w && w.toLowerCase() !== S.bk && !/^v?\d[\d.]*$/.test(w));
  return t.find((w) => /[a-z]{4,}/i.test(w)) || t[0] || BN();
}

// 现在这个会话（id 为空 = 新会话）该选哪个模型 / 强度：
// 会话自己存的 > 会话文件里记的 > 这个后端的默认（用户上次在转盘里选的 > 适配器给的）。
// 模型不在转盘的 4 个里（比如删掉的）：同名的优先，没有就用默认
export function selFor(id) {
  const b = S.cur ? S.cur.b : S.bk, info = bkInfo(b) || {};
  const ms = modelsOf(b).map((m) => m[0]);
  const saved = id ? lsJSON('sel:' + id, null) : null, own = saved && typeof saved === 'object' ? saved : null;
  const c = S.cur && S.cur.id ? S.cur : {};
  const d0 = lsJSON('selDefault:' + b, null) || {}, d1 = info.def || {};
  const effort = (...a) => a.find((e) => EFFORTS.includes(e)) || 'high';
  const def = { model: [d0.model, d1.model].find((m) => ms.includes(m)) || ms[0] || null, effort: effort(d0.effort, d1.effort) };
  const m = (own && own.model) || c.model || def.model, tail = (x) => String(x || '').split('/').pop();
  const sel = { model: ms.includes(m) ? m : ms.find((x) => tail(x) === tail(m)) || def.model, effort: effort(own && own.effort, c.effort, def.effort) };
  if (own && own.ultra && capsOf(b).ultra) sel.ultra = true;
  return sel;
}
