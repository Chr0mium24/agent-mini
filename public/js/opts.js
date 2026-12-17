// 输入框上面一行：回复末尾的快捷选项；新会话还没发第一条时换成「在哪个文件夹开」，和翻电脑上文件夹的小面板
import { EASE, KB, S, isDesk } from './state.js';
import { $, anim, esc, strHash, tilde } from './util.js';
import { api } from './api.js';
import { choicesOf } from './markdown.js';
import { renderChat } from './chat.js';
import { outOf } from './outbox.js';
import { sendText } from './send.js';

// 选项：输入框上面一行小胶囊，横着滑；× 收起，到下一条回复才再出现（按会话记住收起的是哪一组）
const optxGet = (cur) => (cur.id ? localStorage.getItem('optx:' + cur.id) : S.optx);
// 新会话还没发第一条：这一行换成文件夹，点哪个就在哪开（默认 ~）。最前面「自定义」= 去电脑上挑；后面是用过的，30 天里开得多的排前面
function folderOpts(cur, box) {
  const fl = ((S.list && S.list.folders) || []).slice(), home = fl.length && fl[0].l === '~' ? fl[0].cwd : null;
  const sel = cur.cwd === '~' || cur.cwd === home ? (home || '~') : cur.cwd;
  if (!fl.length) fl.push({ cwd: '~', l: '~' });
  const n = new Map(), since = Date.now() - 30 * 864e5;
  for (const x of (S.list && S.list.items) || []) if (x.m > since) n.set(x.c, (n.get(x.c) || 0) + 1);
  fl.sort((a, b) => (n.get(b.cwd) || 0) - (n.get(a.cwd) || 0));
  if (!fl.some((f) => f.cwd === sel)) fl.unshift({ cwd: sel, l: tilde(sel).replace(/^~\//, '') });
  const key = 'f\u0001' + sel + '\u0001' + fl.map((f) => f.cwd).join('|');
  if (box.dataset.k === key) return;
  const fresh = !box.dataset.k || !box.dataset.k.startsWith('f\u0001');
  box.dataset.k = key;
  const base = (f) => f.l === '~' ? '~' : f.l.split('/').pop(), name = (f) => (fl.some((y) => y !== f && base(y) === base(f)) ? f.l.split('/').slice(-2).join('/') : base(f));   // 重名的带上一级
  const at = fresh || !$('.osc', box) ? 0 : $('.osc', box).scrollLeft;
  box.innerHTML = `<div class="osc"><button class="opt fdir"><svg width="16" height="16"><use href="#i-dir"/></svg>自定义</button>${fl.map((f) => `<button class="opt fo${f.cwd === sel ? ' on' : ''}" data-cwd="${esc(f.cwd)}" title="${esc(tilde(f.cwd))}">${esc(name(f))}</button>`).join('')}</div>`;
  const sc = $('.osc', box), on = $('.on', sc); sc.scrollLeft = at;   // 重画后停在原处；选中的那个没露出来就滑到它
  if (on) { const a = sc.getBoundingClientRect(), b = on.getBoundingClientRect(); if (b.left < a.left || b.right > a.right - 28) sc.scrollLeft += b.left - a.left - 60; }
  edgeOpts();
  if (fresh) anim(box, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
}
export function renderOpts() {
  const cur = S.cur, box = $('#opts'); let opts = null, key = '';
  if (cur && !cur.id && !cur.items.length && !cur.running && !cur.pending.length) return folderOpts(cur, box);
  closeFp();
  if (cur && !cur.running && !cur.pending.length && !outOf(cur).length) {
    const last = cur.items[cur.items.length - 1];
    if (last && last.r === 'a') opts = choicesOf(last.t);
    if (!opts && cur.wrap) opts = cur.wrap.opts;
    if (opts) key = strHash((last && last.t || '') + '\u0001' + opts.join('\n'));
    if (opts && optxGet(cur) === key) opts = null;
  }
  if (!opts) { box.innerHTML = ''; box.dataset.k = ''; return; }
  if (box.dataset.k === key) return; // 同一组不重画，横向滑到哪就停在哪
  box.dataset.k = key;
  box.innerHTML = `<div class="osc">${opts.map((o) => `<button class="opt">${esc(o)}</button>`).join('')}</div>` +
    '<button class="ox" aria-label="收起"><svg width="13" height="13"><use href="#i-x"/></svg></button>';
  edgeOpts();
  anim(box, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
}
// 右边还有没露出来的选项 → 右缘渐隐
export function edgeOpts() { const s = $('#opts .osc'); if (s) s.classList.toggle('tail', s.scrollLeft + s.clientWidth < s.scrollWidth - 2); }
// 新会话开在哪个文件夹
function pickCwd(c) {
  const cur = S.cur; if (!cur || cur.id) return;
  const home = S.list && S.list.folders && S.list.folders[0] && S.list.folders[0].l === '~' ? S.list.folders[0].cwd : null;
  cur.cwd = c === home ? '~' : c;
  history.replaceState(null, '', '#/n/' + (cur.cwd === '~' ? '~' : encodeURIComponent(cur.cwd)));
  renderChat(false); if (KB) $('#inp').focus();
}
// 「自定义」：一层一层翻电脑上的文件夹。点一行进去，‹ 上一级，「选这个」= 就在现在这层开。下次打开停在上次翻到的地方
export const FP = { open: false, p: '', up: null, n: 0 };
async function fpGo(p) {
  const n = ++FP.n, j = await api('/api/dirs?p=' + encodeURIComponent(p)).catch(() => ({ error: '没连上' }));
  if (n !== FP.n || !FP.open) return;
  if (j.error && p !== '~' && !FP.p) return fpGo('~');   // 上次停的地方没了
  if (!j.error) { FP.p = j.p; FP.up = j.up; try { localStorage.setItem('fpDir', j.p); } catch {} }
  else if (p[0] === '/') { FP.p = p; FP.up = p.replace(/\/[^/]*$/, '') || '/'; }   // 打不开的那层：‹ 能退回去，不给选
  const t = tilde(FP.p) || '~', i = t.lastIndexOf('/') + 1;
  $('#fpk').innerHTML = `<div class="fp-fh"><button class="fp-fb" aria-label="上一级"${FP.up ? '' : ' disabled'}><svg width="22" height="22"><use href="#i-back"/></svg></button><span class="fp-fp"><i>${esc(t.slice(0, i))}</i><b>${esc(t.slice(i))}</b></span><button class="fp-fk"${j.error ? ' hidden' : ''}>选这个</button></div>`
    + `<div class="fp-fl">${j.error ? `<div class="empty">${esc(j.error)}</div>` : j.dirs.map((d) => `<button class="fp-fr">${esc(d)}</button>`).join('') || '<div class="empty">里面没有文件夹了</div>'}</div>`;
}
function openFp() {
  const p = $('#fpk'), o = $('#opts').getBoundingClientRect(), f = $('.foot').getBoundingClientRect();
  if (document.activeElement === $('#inp') && !KB) $('#inp').blur();
  FP.open = true; FP.p = ''; FP.up = null; p.innerHTML = '';
  p.style.bottom = (f.bottom - o.top + 4) + 'px';
  if (isDesk()) { p.style.left = (o.left + 36) + 'px'; p.style.right = ''; p.style.width = '360px'; } else { p.style.left = p.style.right = '10px'; p.style.width = ''; }
  p.getAnimations().forEach((a) => a.cancel()); p.hidden = false;
  anim(p, [{ opacity: 0, transform: 'translateY(8px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.3,1)' });
  let at = '~'; try { at = localStorage.getItem('fpDir') || '~'; } catch {}
  fpGo(at);
}
export function closeFp() { if (!FP.open) return; FP.open = false; FP.n++; $('#fpk').hidden = true; }

export function initOpts() {
  $('#opts').addEventListener('scroll', edgeOpts, { capture: true, passive: true });
  addEventListener('resize', edgeOpts);
  $('#opts').addEventListener('click', (e) => {
    const box = $('#opts');
    if (e.target.closest('.ox')) {
      const cur = S.cur, k = box.dataset.k; if (!cur || !k) return;
      S.optx = k; if (cur.id) localStorage.setItem('optx:' + cur.id, k);
      const done = () => { if (box.dataset.k === k) { box.innerHTML = ''; box.dataset.k = ''; } };
      const a = anim(box, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(6px)' }], { duration: 150, easing: 'ease-in' });
      if (a) a.finished.then(done, done); else done();
      return;
    }
    if (e.target.closest('.fdir')) return FP.open ? closeFp() : openFp();
    const fo = e.target.closest('.fo'); if (fo) return pickCwd(fo.dataset.cwd);
    const b = e.target.closest('.opt'); if (b) sendText(b.textContent);
  });
  $('#fpk').addEventListener('click', (e) => {
    if (e.target.closest('.fp-fb')) { if (FP.up) fpGo(FP.up); return; }
    if (e.target.closest('.fp-fk')) { const c = FP.p; closeFp(); return pickCwd(c); }
    const r = e.target.closest('.fp-fr'); if (r) fpGo(FP.p.replace(/\/$/, '') + '/' + r.textContent);
  });
  document.addEventListener('pointerdown', (e) => { if (FP.open && !e.target.closest('#fpk') && !e.target.closest('.fdir')) closeFp(); });
}
