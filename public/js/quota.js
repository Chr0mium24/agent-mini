// 额度：发送键 / 新建键的外圈、长按弹出的额度卡片、电脑版侧栏底部。只有 caps.quota 的后端才显示
import { CTX_FULL, QC, S, isDesk } from './state.js';
import { $, $$, anim, buzz, fmtK, fmtReset, setHTML } from './util.js';
import { api } from './api.js';
import { capsOf } from './backends.js';

export const curQ = () => (capsOf(S.bk).quota ? S.quota[S.bk] || null : null);   // 不报额度的后端：圈和卡片都不出
/** 记下某个后端的额度；比手上的旧就不理（列表、推送、主动问回来的顺序不一定） */
export function setQuota(b, q) { if (q && (!S.quota[b] || S.quota[b].at <= q.at)) S.quota[b] = q; }

export function quotaUsed(w) {
  if (!w) return null;
  if (w.resetsAt && Date.now() > w.resetsAt * 1000) return null;   // 窗口已经重置、还没拿到新数：不知道，别画成 0
  return Math.min(1, Math.max(0, w.utilization || 0));
}
// 圈只有一个：5 小时、7 天（有月窗口的还有月）哪个用掉的比例高就显示哪个（都要看就长按）
function quotaTop(q) { const v = q ? [quotaUsed(q.fh), quotaUsed(q.sd), quotaUsed(q.mo)].filter((x) => x != null) : []; return v.length ? Math.max(...v) : null; }
let ringWas = null;
export function renderRing(pulse) {
  const used = quotaTop(curQ()), pct = used == null ? null : Math.round(used * 100);
  if (pct === ringWas) pulse = false;   // 跑着的时候推送很密，数没变就别跳
  ringWas = pct;
  $('#qsFg').setAttribute('stroke-dasharray', used == null ? `0 ${QC.toFixed(1)}` : `${(used * QC).toFixed(1)} ${QC.toFixed(1)}`);
  $('#sendBtn').classList.toggle('low', used != null && used >= 0.8);
  const NC = 2 * Math.PI * 23.5;
  $('#nrFg').setAttribute('stroke-dasharray', used == null ? `0 ${NC.toFixed(1)}` : `${(used * NC).toFixed(1)} ${NC.toFixed(1)}`);
  $('#newBtn').classList.toggle('low', used != null && used >= 0.8);
  $('#newBtn').classList.toggle('nq', !used); $('#sendBtn').classList.toggle('nq', !used); // 没数据 / 0%：零长度的圆头线帽会画出一个点
  if (pulse) anim($('.qs'), [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }], { duration: 520, easing: 'ease-out' });
  renderSide();
}

// 别处（桌面 App、终端）用掉的额度服务器不发消息就不知道。只在用户自己要看的时候问一次：长按发送键 / 长按 ＋ / 点电脑版侧栏的额度条
// （服务器为此可能要发一条最小的请求，所以不定时问；它手上的数不到一分钟也不会真去问）
export function askQuota() {
  const b = S.bk;
  if (!capsOf(b).quota || S.askingQ) return;
  S.askingQ = true;
  api('/api/quota?b=' + encodeURIComponent(b)).then((j) => {
    S.askingQ = false;
    if (!j || j.error || !j.quota) return;
    setQuota(b, j.quota); renderRing();   // 新数也会从推送过来，可能已经先到了：卡片照样要重画
    const card = $('#qcard'); if (!card.hidden && !card.dataset.closing) { card.innerHTML = qcardRows(); card.offsetWidth; $$('.b i', card).forEach((i) => { i.style.width = i.dataset.w + '%'; }); }
  }, () => { S.askingQ = false; });
}

// 电脑版侧栏底部：5 小时 / 7 天（有的话还有月）额度（已用）+ 这个会话的上下文
export function renderSide() {
  if (!isDesk()) return;
  const q = curQ(), c = S.cur && S.cur.ctx;
  const row = (name, l, cls, mid, right) => `<div class="r"><span>${name}</span><div class="b"><i class="${cls}" style="width:${l == null ? 0 : Math.max(l > 0 ? 2 : 0, Math.round(l * 100))}%"></i></div><span>${mid}</span><span>${right}</span></div>`;
  const qrow = (name, w) => {
    const l = quotaUsed(w), r = w && w.resetsAt && Date.now() < w.resetsAt * 1000 ? fmtReset(w.resetsAt * 1000) : '';
    return row(name, l, l != null && l >= 0.8 ? 'hi' : '', l == null ? '—' : Math.round(l * 100) + '%', r);
  };
  let h = capsOf(S.bk).quota ? qrow('5 小时', q && q.fh) + qrow('7 天', q && q.sd) + (q && q.mo != null ? qrow('月', q.mo) : '') : '';
  if (c && c.used != null) { const full = Math.min(c.win || CTX_FULL, CTX_FULL); h += row('上下文', Math.min(1, c.used / full), 'uc', fmtK(c.used), '/ ' + fmtK(full)); }
  setHTML($('#sq'), h);
}

// 长按发送键 / 首页的 ＋：额度卡片从按钮里弹出来
function qcardRows() {
  const q = curQ();
  const row = (name, w) => {
    const l = quotaUsed(w);
    const r = w && w.resetsAt && Date.now() < w.resetsAt * 1000 ? fmtReset(w.resetsAt * 1000) : '';
    return `<div class="r"><span>${name}</span><div class="b"><i${l >= 0.8 ? ' class="hi"' : ''} data-w="${l == null ? 0 : Math.round(l * 100)}"></i></div><span>${l == null ? '—' : Math.round(l * 100) + '%'}</span><span>${r}</span></div>`;
  };
  return row('5 小时', q && q.fh) + row('7 天', q && q.sd) + (q && q.mo != null ? row('月', q.mo) : '');
}
function showQuota(btn) {
  const card = $('#qcard');
  card.innerHTML = qcardRows(); askQuota();
  const r = btn.getBoundingClientRect(), L = Math.max(8, Math.min(r.right - 262, innerWidth - 270)), up = r.top > innerHeight / 2;   // 发送键在底下往上弹，＋ 在顶上往下弹
  card.style.left = L + 'px';
  card.style.top = up ? 'auto' : r.bottom + 8 + 'px';
  card.style.bottom = up ? innerHeight - r.top + 8 + 'px' : 'auto';
  card.style.transformOrigin = `${r.left + r.width / 2 - L}px ` + (up ? `calc(100% + ${r.height / 2 + 8}px)` : `${-r.height / 2 - 8}px`);
  card.getAnimations().forEach((a) => a.cancel()); delete card.dataset.closing;
  card.hidden = false;
  anim(card, [{ transform: 'scale(.08)', opacity: 0, borderRadius: '50%' }, { transform: 'none', opacity: 1, borderRadius: '14px' }], { duration: 160, easing: 'cubic-bezier(.25,1.25,.5,1)' });
  card.offsetWidth; $$('.b i', card).forEach((i) => { i.style.width = i.dataset.w + '%'; });
}
export function hideQuota() {
  const c = $('#qcard'); if (c.hidden || c.dataset.closing) return;
  const a = anim(c, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.1)' }], { duration: 150, easing: 'ease-in' });
  if (!a) { c.hidden = true; return; }
  c.dataset.closing = '1';
  a.finished.then(() => { c.hidden = true; delete c.dataset.closing; }, () => {});
}

export function initQuota() {
  $('#sq').addEventListener('click', askQuota);
  document.addEventListener('click', (e) => { if (!e.target.closest('#qcard')) hideQuota(); });
  for (const sb of [$('#sendBtn'), $('#newBtn')]) {
    // 按下立刻有反馈（外圈胀开、按钮压下），按住 150ms 弹卡片；弹过的这一下不算点
    let lpT = null, lpFired = false;
    const lpEnd = () => { clearTimeout(lpT); sb.classList.remove('press'); };
    sb.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      lpFired = false; clearTimeout(lpT); sb.classList.add('press');
      lpT = setTimeout(() => {
        if (!capsOf(S.bk).quota) return;   // 不报额度的后端没有卡片，就是个普通按钮
        lpFired = true; sb.classList.remove('press'); buzz(10); showQuota(sb);
      }, 150);
    });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) sb.addEventListener(t, lpEnd);
    sb.addEventListener('click', (e) => { if (lpFired && e.detail) { e.preventDefault(); e.stopImmediatePropagation(); } lpFired = false; }, true);
    sb.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}
