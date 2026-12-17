// 消息最前面那一行方括号的系统附注（面板）。不依赖页面，服务器的测试也直接 import 它核对格式：
//   用户在对话里说话时带的：[面板 id「标题」：用户当前停在「第二项」（i2）]
//   用户点提交时服务器发的：[面板 id「标题」：用户点了「提交」提交，已存档为「名字」；用户当前停在…]  后面跟着「结果：…」
// 聊天气泡里前一种藏起来，后一种只画一行「已提交」（见 msg.js）。
export const NOTE = /^\[面板 [\w-]+「([^」\n]*)」：([^\]\n]*)\]\n?/;
export function splitNote(t) {
  const m = NOTE.exec(t || '');
  return m ? { title: m[1], what: m[2], rest: String(t).slice(m[0].length), submit: /^用户点了「[^」]*」提交/.test(m[2]) } : null;
}

const one = (s) => String(s).replace(/[\s「」[\]]+/g, ' ').trim().slice(0, 40);
/** 用户在对话里说话时带的附注：他在看哪个面板、停在哪一项。没有没提交的面板就不带（返回空字符串） */
export function focusNote(apps, curId) {
  const open = [...apps.values()].filter((a) => !a.state.sent);
  if (!open.length) return '';
  const a = open.find((x) => x.id === curId) || open[0];
  let where = '用户最近在看这个面板';
  if (a.kind === 'decl' && a.items && a.items.length > 1) {
    const it = a.items.find((i) => i.id === a.state.focus);
    if (it) where = `用户当前停在「${one(it.title)}」（${it.id}）`;
  }
  return `[面板 ${a.id}「${one(a.title)}」：${where}]\n`;
}
