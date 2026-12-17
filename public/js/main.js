// 页面入口。所有模块顶层只定义函数；事件绑定和启动都在各自的 init*() 里，由这里按固定顺序调用：
// 先电脑版 / 手机版的 class 和配色，再各块的事件，最后恢复没发出去的东西、按地址栏路由。
import { S, listShown } from './state.js';
import { $, nextSeq } from './util.js';
import { checkBuild, onAuthLost } from './api.js';
import { initDesk } from './desk.js';
import { initBkSwitch } from './bkswitch.js';
import { initRoute, route } from './route.js';
import { initList, loadList } from './list.js';
import { initChat, refreshChat } from './chat.js';
import { initOpts } from './opts.js';
import { initComposer } from './composer.js';
import { initQuota } from './quota.js';
import { initQuote } from './quote.js';
import { initAttach } from './attach.js';
import { initOutbox, reviveOut, saveOut } from './outbox.js';
import { initSend } from './send.js';
import { initViewer } from './viewer.js';
import { initDial } from './dial.js';
import { initSwitcher } from './switcher.js';
import { initShare, shFetch } from './share.js';
import { initKeys } from './keys.js';
import { saveDraft } from './draft.js';
import { docTitle } from './notify.js';
import { initPanels, syncPanels } from './panel/index.js';

// 登录失效、要跳走之前：还没得到回执的消息和已经传好的图放回输入框，连同挂着的附件一起存进草稿，登录回来原样在
onAuthLost(() => {
  const c = S.cur;
  if (c) {
    const lost = c.pending.filter((p) => p.st && p.st !== 'ok'), inp = $('#inp');
    const t = lost.map((p) => p.t).filter(Boolean).join('\n');
    if (t) inp.value = [t, inp.value].filter(Boolean).join('\n');
    for (const p of lost) for (const m of p.im || []) S.att.push({ id: nextSeq(), file: null, url: `/api/img?s=${m.s}&t=1`, s: m.s, w: m.w, h: m.h, p: 1, err: null });
    saveDraft();
  }
  saveOut();
});

function boot() {
  if (!S.backends.length) {   // 这台电脑上一个能用的命令行工具都没有：说明页（要装哪些）
    $('#list').hidden = true; $('#nobk').hidden = false;
    document.title = 'agent-mini';
    return;
  }
  initDesk();
  initBkSwitch();
  initRoute();
  initList(); initChat(); initOpts(); initComposer(); initQuota(); initQuote(); initAttach(); initOutbox(); initSend();
  initViewer(); initDial(); initSwitcher(); initShare(); initKeys(); initPanels();
  // 回到前台：问版本号、重查分享链接、刷新列表和当前会话
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkBuild();
    if (S.cur && S.cur.id && !$('#chat').hidden) shFetch(S.cur.id);
    if (listShown()) loadList();
    if (S.cur && S.cur.id && !$('#chat').hidden) { refreshChat(); syncPanels(); }
  });
  addEventListener('focus', () => { if (S.unseenDone) { S.unseenDone = false; docTitle(); } });
  reviveOut();
  route();
}
boot();
