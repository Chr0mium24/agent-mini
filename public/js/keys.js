// 键盘（电脑）
// Esc：先关最上面那层（大图 / 全屏预览 / 会话单 / 模型格子 / 额度卡片），都没有且在跑 = 停止（同 Claude Code 的习惯）
// ⌘K / Ctrl+K 搜会话（↑↓ Enter）；⌘⇧O / Ctrl+Shift+O 新会话；Alt+↑↓ 上一个 / 下一个会话；没在打字时直接敲字 = 打进输入框
import { KB, S, isDesk, listShown } from './state.js';
import { $, $$ } from './util.js';
import { hvClose } from './media.js';
import { closeViewer } from './viewer.js';
import { SW, closeSw } from './switcher.js';
import { FP, closeFp } from './opts.js';
import { GR, closeGrid } from './dial.js';
import { hideQuota } from './quota.js';
import { stop } from './send.js';
import { go } from './route.js';

export const editable = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
export function initKeys() {
  const vEl = $('#viewer');
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const k = e.key, mod = e.metaKey || e.ctrlKey;
    if (k === 'Escape') {
      if (!vEl.hidden) return closeViewer();
      const fs = $('.hv.fs'); if (fs) return hvClose(fs);
      if (SW.open) return closeSw();
      if (FP.open) return closeFp();
      if (GR.open) return closeGrid();
      if (!$('#qcard').hidden) return hideQuota();
      if (S.cur && S.cur.running && !$('#chat').hidden && !S.cur.stopping) { e.preventDefault(); stop(); }
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && k.toLowerCase() === 'k') {
      e.preventDefault();
      if (!isDesk() && S.cur && !$('#chat').hidden) { location.hash = ''; setTimeout(() => $('#q').focus(), 400); return; }
      $('#q').focus(); $('#q').select(); return;
    }
    if (mod && e.shiftKey && !e.altKey && k.toLowerCase() === 'o') { e.preventDefault(); go('#/n/~'); return; }
    if (e.altKey && !mod && (k === 'ArrowUp' || k === 'ArrowDown') && listShown()) {
      const t = document.activeElement; if (editable(t) && t !== $('#q') && t.value) return; // 有字时留给光标
      const rows = $$('#groups .it'); if (!rows.length) return;
      e.preventDefault();
      const i = rows.findIndex((r) => r.classList.contains('on'));
      const r = rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (k === 'ArrowDown' ? 1 : -1)))];
      r.scrollIntoView({ block: 'nearest' }); go(r.getAttribute('href'), r);
      return;
    }
    // 随手敲字：焦点不在任何输入框、也没开着大图 / 预览时，字直接进输入框（空格留给翻页）
    if (KB && !mod && !e.altKey && k.length === 1 && k !== ' ' && S.cur && !$('#chat').hidden && !editable(document.activeElement) && vEl.hidden && !$('.hv.fs') && !GR.open) {
      $('#inp').focus({ preventScroll: true });
    }
  });
}
