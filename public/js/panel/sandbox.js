// HTML 面板的 iframe：沙箱只给 allow-scripts，**不给 same-origin**（给了它就能读聊天页的 cookie 和接口）。
// 这个模块不碰 DOM，测试直接 import 它核对。
export const FRAME_SANDBOX = 'allow-scripts';
export const frameURL = (sid, pid, rev) => `/api/panel/frame?id=${encodeURIComponent(sid)}&p=${encodeURIComponent(pid)}&v=${rev}`;

/** 造 iframe：src 指向服务器上带独立 CSP 头的页面（为什么不用 srcdoc 见 src/panels/frame.ts） */
export function makeFrame(doc, sid, app) {
  const f = doc.createElement('iframe');
  f.setAttribute('sandbox', FRAME_SANDBOX);
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.title = app.title;
  f.src = frameURL(sid, app.id, app.rev);
  return f;
}
