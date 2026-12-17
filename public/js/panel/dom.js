// 面板模块共用的小工具：造元素、图标、数学、文件地址。不 import 任何别的模块。
export const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const same = (a, b) => String(a) === String(b);

const svg = (d, w = 22, a = 'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"') =>
  `<svg viewBox="0 0 24 24" width="${w}" height="${w}" ${a}>${d}</svg>`;
export const I = {
  tick: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  x: svg('<path d="M7 7l10 10M17 7L7 17"/>', 20),
  undo: svg('<path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"/>', 20),
  grip: svg('<path d="M5 9h14M5 15h14"/>'),
};

/** 面板里引用的图片 → 取图地址（服务器只给本会话工作目录下、文件端口也肯给的图片） */
export const fileURL = (sid, path) => `/api/panel/file?id=${encodeURIComponent(sid)}&p=${encodeURIComponent(path)}`;
