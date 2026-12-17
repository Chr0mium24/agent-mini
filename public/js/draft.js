// 草稿：每个会话一份（还没发过的新会话共用一份），存在 localStorage：输入框的字、挂着的引用、已传好的图和文件。
// 刷新 / 关掉重开 / 自动换新后都在；发出去就清。列表里有草稿的会话标题后面一支小铅笔
import { S, listShown } from './state.js';
import { $ } from './util.js';
import { renderList } from './list.js';

const draftKey = (c) => 'draft:' + ((c && c.id) || 'new');
export const hasDraft = (id) => { try { return !!localStorage.getItem('draft:' + id); } catch { return false; } };
export const attKeep = (a) => (a.doc ? { d: 1, n: a.name, s: a.s } : { s: a.s, w: a.w, h: a.h });
export function saveDraft() {
  const c = S.cur; if (!c || S.draftLock) return;
  const v = $('#inp').value, at = S.att.filter((a) => a.s).map(attKeep);
  const k = draftKey(c), had = hasDraft(c.id || 'new');
  try { if (v.trim() || c.quote || at.length) localStorage.setItem(k, JSON.stringify({ t: v, q: c.quote || '', a: at })); else localStorage.removeItem(k); } catch {}
  if (c.id && had !== hasDraft(c.id) && listShown() && S.list) { clearTimeout(S.drT); S.drT = setTimeout(renderList, 300); }
}
export function loadDraft(c) {
  const raw = localStorage.getItem(draftKey(c)); if (!raw) return {};
  let o = null; try { o = JSON.parse(raw); } catch {}
  return o && typeof o === 'object' ? o : { t: raw };
}
