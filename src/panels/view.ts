// 面板 → 给页面的样子（SSE 事件和快照里用）
import type { PanelRec, PanelView } from './types.ts';

export function viewOf(rec: PanelRec, err?: string): PanelView {
  const v: PanelView = { id: rec.id, kind: rec.kind, title: rec.title, about: rec.about, submit: rec.submit, rev: rec.rev, state: rec.state };
  if (rec.kind === 'decl') v.items = rec.items;
  else v.data = rec.data;
  if (rec.filed) v.filed = rec.filed;
  if (err) v.err = err;
  return v;
}
