// 推送（SSE）：全局事件（额度、列表变了）+ 当前会话的事件（状态、字、上下文、结束）
import { S, listShown } from './state.js';
import { $ } from './util.js';
import { checkBuild } from './api.js';
import { SW } from './switcher.js';
import { loadList } from './list.js';
import { renderChat, refreshChat } from './chat.js';
import { renderQueue, dropStaleQueue } from './msg.js';
import { scheduleLive } from './live.js';
import { setStatus, updateTok } from './status.js';
import { renderInput, setCtx, ctxPct } from './composer.js';
import { renderRing, setQuota } from './quota.js';
import { ackPending, doneMark, squash } from './send.js';
import { notify } from './notify.js';
import { buzz, nearEnd } from './util.js';
import { onPanelEvent, openPanels, panelsSession, syncPanels } from './panel/index.js';

export function closeStream() { if (S.es) { S.es.close(); S.es = null; } }
export function openStream(id) {
  closeStream();
  const es = new EventSource('/api/stream' + (id ? '?id=' + id : ''));
  S.es = es;
  es.onopen = () => { checkBuild(); syncPanels(); }; // 服务重启后推送会自动重连，正好借这个时机看看是不是换了新版；断开期间错过的面板变化也对一遍
  es.onmessage = (ev) => {
    const d = JSON.parse(ev.data); const cur = S.cur;
    if (d.k === 'q') { setQuota(d.b, d.q); if (d.b === S.bk) renderRing(true); return; }
    if (d.k === 'l') { if (listShown() || SW.open) { clearTimeout(S.lT); S.lT = setTimeout(loadList, 250); } return; } // 有会话开跑 / 跑完：侧栏跟着变
    if (!cur || cur.id !== id) return;
    // 面板：这个会话还没拉过快照（新会话里 AI 开的第一个面板）就先拉；拉过的按增量并进去
    if (/^p(anel|close|status)$/.test(d.k)) { if (panelsSession() !== id) openPanels(id, cur.b); else onPanelEvent(d); return; }
    if (/^(run|s|d|t|c|x|next|end)$/.test(d.k)) ackPending(cur);   // 这一轮已经有动静 = 服务器收到了
    switch (d.k) {
      case 'run': {
        const was = cur.running && $('#st');
        cur.running = true; cur.status = d.s; cur.sdet = d.d || ''; if (d.live) cur.live = d.live;
        cur.tok = cur.tokShown = d.tok || 0; cur.queue = d.queue || [];
        if (was) { setStatus(d.s); renderQueue(); if (cur.live) scheduleLive(); } else renderChat(nearEnd());
        break;
      }
      case 'idle': { const had = cur.queue.length; dropStaleQueue(cur); if (cur.running) refreshChat(); else if (had) renderQueue(); break; }   // 以为还在跑：刷新，按服务器的记录决定是不是真结束了
      case 's': cur.status = d.t; cur.sdet = d.d || ''; setStatus(d.t); break;
      case 't': cur.tok = d.n; updateTok(); break;
      case 'qu': { const cids = new Set(d.q.map((x) => x.cid)); cur.queue = d.q.concat(cur.queue.filter((x) => String(x.qid).startsWith('tmp') && !cids.has(x.qid))); renderQueue(); break; }
      case 'next': {
        // 这一轮完了，排队的接着发：这一轮先挪进历史（马上显示），再从文件刷新对齐
        for (const p of cur.pending) cur.items.push({ r: 'u', t: p.t, im: p.im });
        if (cur.live) cur.items.push({ r: 'a', t: cur.live });
        dropStaleQueue(cur);
        Object.assign(cur, { pending: [d.pend], queue: cur.queue, live: '', ink: null, status: '思考中', tok: 0, tokShown: 0, stopping: false, err: d.err || null, wrap: null });
        renderChat(true); refreshChat();
        break;
      }
      case 'd': cur.live += d.t; scheduleLive(); break;
      case 'c': cur.ctx = { used: d.used, win: d.win || (cur.ctx && cur.ctx.win) }; if (d.model) cur.model = d.model; renderInput(); break;
      case 'x':
        cur.ctx = { used: d.used ?? null, win: cur.ctx && cur.ctx.win }; cur.foldOpen = false;   // 压缩完不一定知道用了多少：不知道就先不画
        squash(); setCtx(ctxPct(), true);
        cur.status = 'compact'; setStatus('compact'); renderInput();
        break;
      case 'end': {
        const ok = !d.err && !cur.stopping;
        cur.running = false; cur.status = ''; cur.sdet = ''; if (d.err) cur.err = d.err;
        dropStaleQueue(cur); cur.tok = cur.tokShown = 0;
        S.seenEnd.add(id);   // 开着看它跑完的，列表里不用再标橙点
        if (ok) buzz([12, 60, 18]);
        if (!document.hasFocus()) S.unseenDone = true;
        refreshChat(true).then(() => {
          if (S.cur !== cur) return;
          cur.live = ''; renderChat(nearEnd());
          if (ok) doneMark();
          if (ok) { const a = [...cur.items].reverse().find((x) => x.r === 'a'); notify(cur.title, a ? a.t.replace(/```choices[\s\S]*$/, '').replace(/\s+/g, ' ').trim() : '', cur.id); }
        });
        break;
      }
      case 'reload': refreshChat(); break;
    }
  };
}
