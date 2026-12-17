// 路由（列表 ↔ 聊天用 View Transition，标题飞过去）
import { RM, S, isDesk } from './state.js';
import { $, $$ } from './util.js';
import { closeTmpDocs } from './media.js';
import { closeShare } from './share.js';
import { closeGrid } from './dial.js';
import { closeSw } from './switcher.js';
import { closeFp } from './opts.js';
import { openChat } from './chat.js';
import { showList } from './list.js';

export const isChatHash = (h) => /^#\/(s|n)\//.test(h);
export function vt(fn, back) {
  if (RM || !document.startViewTransition) { fn(); return; }
  document.documentElement.classList.toggle('back', !!back);
  const t = document.startViewTransition(fn);
  // 过渡期间飞行中的元素被替换会中断动画，列表重绘要等它放完
  S.vtDone = t.finished.catch(() => {}).then(() => {
    S.vtDone = null;
    document.documentElement.classList.remove('back');
    S.vtId = null; $$('.it.vt').forEach((e) => e.classList.remove('vt'));
  });
}
export function route() {
  closeShare(true); closeGrid(true); closeSw(true); closeFp(); S.fsU = null; closeTmpDocs();
  const h = location.hash;
  let m;
  if ((m = h.match(/^#\/s\/([0-9a-f-]{36})$/))) return openChat(m[1]);
  if ((m = h.match(/^#\/n\/(.*)$/))) return openChat(null, decodeURIComponent(m[1]));
  // 电脑版没有单独的列表页：右边直接是一个新会话（在 home）
  if (isDesk()) { if (S.cur && !S.cur.id && !S.cur.items.length && S.cur.cwd === '~' && !$('#chat').hidden) return; return openChat(null, '~'); }
  showList();
}
export function go(hash, row) {
  if (isDesk()) { if (location.hash !== hash) { history.pushState(null, '', hash); route(); } return; } // 电脑版：右边直接换，不做整页滑动
  S.fromList = true; S.vtId = null;
  $$('.it.vt').forEach((e) => e.classList.remove('vt'));
  if (row) row.classList.add('vt');
  vt(() => { history.pushState(null, '', hash); route(); });
}
export function initRoute() {
  // 返回列表时浏览器会先把页面滚回上一条历史记录的位置（列表页是 0），View Transition 拍到的旧画面就成了「已经滚到顶」；
  // 手动管：快照里的聊天页停在原来的位置，滑出去的是原样
  history.scrollRestoration = 'manual';
  addEventListener('hashchange', () => {
    if (!isDesk() && !isChatHash(location.hash) && !$('#chat').hidden) { S.vtId = S.cur && S.cur.id; vt(route, true); }
    else route();
  });
  // 直接打开的会话（没有「上一页 = 列表」）：原地换成列表。不用 location.replace('#')：跳到空锚点会先把页面滚到顶
  $('#back').onclick = () => {
    if (S.fromList) return history.back();
    S.vtId = S.cur && S.cur.id; history.replaceState(null, '', '#'); vt(route, true);
  };
}
