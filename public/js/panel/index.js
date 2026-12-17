// 临时应用面板：AI 用 MCP 工具开的小应用，在聊天页右边一栏（电脑）或整页切换（手机）里，和对话是两条线。
// 外面只用这里导出的几个：initPanels / openPanels / leavePanels / onPanelEvent / syncPanels / panelNote / panelsRecheck。
import { PN, beacon, flush, onEvent, open, reset, sync } from './store.js';
import { initView, refreshVisible } from './view.js';

export { panelNote } from './note.js';

export function initPanels() {
  initView();
  addEventListener('pagehide', beacon);
  // 切到别的标签页 / 回到桌面时先把没存的存上
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
}
/** 打开某个会话时：先拉面板快照（再由 SSE 推后面的变化；重连时会再对一遍） */
export function openPanels(sid, b) { return sid ? open(sid, b) : leavePanels(); }
export function leavePanels() { flush(); reset(); refreshVisible(); }
export const syncPanels = sync;
/** 会话的后端确定下来（或换了）：重新判断按钮该不该显示 */
export const panelsRecheck = refreshVisible;
export const onPanelEvent = onEvent;
export const panelsSession = () => PN.sid;
