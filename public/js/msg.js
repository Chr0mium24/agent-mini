// 聊天里一条条消息的 HTML，以及排队的消息、发送时的飞行动画
import { EASE, S } from './state.js';
import { $, $$, esc, fmtDur, hhmm, nearEnd, tilde, toEnd } from './util.js';
import { RE } from './markdown.js';
import { fileURL, md } from './media.js';
import { splitNote } from './panel/notes.js';

export const imgSrc = (s, thumb) => S.localImg.get(s) || `/api/img?s=${s}${thumb ? '&t=1' : ''}`;
// 消息末尾一行行的「📎 /绝对路径」= 附件，气泡里画成小块
export function splitAtt(t) {
  const L = String(t || '').split('\n'), fs = [];
  while (L.length && RE.att.test(L[L.length - 1])) fs.unshift(L.pop().match(RE.att)[1]);
  if (!fs.length) return { t, fs };
  while (L.length && !L[L.length - 1].trim()) L.pop();
  return { t: L.join('\n'), fs };
}
const attHTML = (fs, top) => fs.length ? `<div class="fls${top ? ' only' : ''}">` + fs.map((p) => `<a class="fl" href="${esc(fileURL(p) || '#')}" target="_blank" rel="noopener" title="${esc(tilde(p))}"><svg width="14" height="14"><use href="#i-clip"/></svg><span>${esc(p.split('/').pop())}</span></a>`).join('') + '</div>' : '';
const AA = '<div class="aa"><button class="ab" data-act="copy" aria-label="复制"><svg width="15" height="15"><use href="#i-copy"/></svg></button><button class="ab" data-act="shot" aria-label="存成图片"><svg width="16" height="16"><use href="#i-save"/></svg></button><button class="ab" data-act="share" aria-label="分享"><svg width="16" height="16"><use href="#i-share"/></svg></button></div>';
const aaHTML = (x) => (x.ms ? AA.replace(/<\/div>$/, () => `<span class="ad">${fmtDur(x.ms)}</span></div>`) : AA);
// 复制整条用的原文：去掉 choices 块。跟排版一样逐行认围栏，哪里出现都去掉（旧正则在 choices 不在末尾时会吞掉中间的正文）
export function copySrc(t) {
  const L = String(t || '').split('\n'), out = [];
  for (let i = 0; i < L.length; i++) {
    const m = L[i].match(/^\s*```\s*([\w+-]*)/);
    if (!m) { out.push(L[i]); continue; }
    let j = i + 1; while (j < L.length && !/^\s*```/.test(L[j])) j++;
    if (m[1] !== 'choices') out.push(...L.slice(i, j + 1));
    else {
      while (out.length && !out[out.length - 1].trim()) out.pop();
      while (j + 1 < L.length && !L[j + 1].trim()) j++;
      if (out.length && j + 1 < L.length) out.push('');
    }
    i = j;
  }
  return out.join('\n').trim();
}
// 压缩分界：服务器只给 {r:'x'}，字由这里写
export const foldHTML = (open) => `<div class="x fold${open ? ' on' : ''}"><span>上下文已压缩</span><svg class="cv" width="14" height="14"><use href="#i-d"/></svg></div>`;
export function msgHTML(x, pend, idx) {
  if (x.r === 'u') {
    const im = x.im || [], pc = pend ? ' ' + (pend === true ? 'pend' : pend) + (x.ack ? ' s-' + x.ack : '') : ''; let h = '';
    const ak = x.ack === 'ok' ? '<svg class="ak" width="11" height="11"><use href="#i-ok"/></svg>' : x.ack === 'slow' || x.ack === 'fail' ? '<i class="ak no">!</i>' : '';
    const ut = x.ts || ak ? `<span class="ut">${x.ts ? hhmm(x.ts) : ''}${ak}</span>` : ''; // 有字放字气泡旁边，只有图放图旁边；后面跟回执
    const note = splitNote(x.t);
    if (note && note.submit) return `<div class="u pnsub${pc}"${x.cid ? ` data-cid="${x.cid}"` : ''}>${ut}<svg class="ps" width="15" height="15"><use href="#i-ok"/></svg>已提交面板「${esc(note.title)}」</div>`;
    const text = note ? note.rest : x.t || '';
    const sp = splitAtt(text), body = sp.t, fh = attHTML(sp.fs, !body.trim());
    if (im.length) {
      const multi = im.length > 1;
      h += `<div class="bim${multi ? ' multi' : ''}${text ? '' : ' solo'}${pc}"${x.cid ? ` data-cid="${x.cid}"` : ''}>` + im.map((m) => {
        let sz = '';
        if (!multi && m.w && m.h) { const r = Math.min(1, 220 / m.w, 240 / m.h); sz = ` style="width:${Math.round(m.w * r)}px;height:${Math.round(m.h * r)}px"`; }
        return `<img src="${imgSrc(m.s, true)}" data-s="${m.s}" data-w="${m.w || 0}" data-h="${m.h || 0}"${sz} loading="lazy" decoding="async" alt="">`;
      }).join('') + (text ? '' : ut) + '</div>';
    }
    if (text) {
      const m = body.match(/^((?:>[^\n]*\n)+)\n*/);   // 开头的 > 行 = 引用
      h += m && m[0].length < body.length
        ? `<div class="u${pc}"${x.cid ? ` data-cid="${x.cid}"` : ''}>${ut}<div class="uq">${esc(m[1].replace(/^> ?/gm, '').trim())}</div>${esc(body.slice(m[0].length))}${fh}</div>`
        : `<div class="u${pc}"${x.cid ? ` data-cid="${x.cid}"` : ''}>${ut}${esc(body)}${fh}</div>`;
    }
    return h;
  }
  if (x.r === 'a') return idx == null ? `<div class="a">${md.render(x.t)}</div>` : `<div class="a" data-i="${idx}"><div class="am">${md.render(x.t)}</div>${copySrc(x.t) ? aaHTML(x) : ''}</div>`; // 只有选项块的回复没东西可复制，不带按钮
  if (x.r === 'e') return `<div class="e">${esc(x.t)}</div>`;
  return '<div class="x"><span>上下文已压缩</span></div>';
}

// 排队的消息：每条一行，紧挨气泡一个 × 取消（字和图回到输入框）；最后一行再往左一个橙色 ↑ = 立即发送
const NOW_BTN = '<button class="now" id="now" aria-label="立即发送"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M12 19V6M6 11.5L12 5.5l6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
export const QX_BTN = '<button class="qx" aria-label="取消"><svg width="12" height="12" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg></button>';
// 服务器上的队列只活在一轮里；没在跑时留在本地的（除了还没送到服务器的那条）都是残影
export const dropStaleQueue = (cur) => { cur.queue = cur.queue.filter((x) => String(x.qid).startsWith('tmp') && !x.sent); };
export const queueHTML = (cur) => `<div class="qbox" id="qbox">${cur.queue.map((x, i, q) => `<div class="qrow" data-qid="${esc(String(x.qid))}">${i === q.length - 1 ? NOW_BTN : ''}${QX_BTN}<div class="qcol">${msgHTML({ r: 'u', t: x.t, im: x.im }, 'qd')}</div></div>`).join('')}</div>`;
export function renderQueue(scroll) {
  const cur = S.cur; if (!cur) return;
  const box = $('#msgs'), atEnd = nearEnd(), old = $('#qbox'); if (old) old.remove();
  if (cur.running && cur.queue.length) { const st = $('#st'); if (st) st.insertAdjacentHTML('afterend', queueHTML(cur)); else box.insertAdjacentHTML('beforeend', queueHTML(cur)); }
  if (scroll || atEnd) toEnd();
}

// ---------- 发送：输入框里的字和缩略图飞成气泡 ----------
export function captureFly(hasText) {
  const inp = $('#inp'); const r = inp.getBoundingClientRect();
  return { hasText, x: r.left + parseFloat(getComputedStyle(inp).paddingLeft || '0'), cy: r.top + r.height / 2, thumbs: $$('#tray .th:not(.doc)').map((t) => t.getBoundingClientRect()) };
}
export function playFly(f, cls = 'pend') {
  const u = f.hasText && $$('#msgs .u.' + cls).pop(), bim = f.thumbs.length && $$('#msgs .bim.' + cls).pop();
  if (u) {
    const r = u.getBoundingClientRect(), bg = getComputedStyle(u).backgroundColor;
    u.animate([{ transform: `translate(${f.x - (r.left + 14)}px,${f.cy - (r.top + r.height / 2)}px)`, backgroundColor: 'rgba(0,0,0,0)' }, { transform: 'none', backgroundColor: bg }], { duration: 480, easing: EASE });
  }
  if (bim) $$('img', bim).forEach((img, i) => {
    const from = f.thumbs[i]; const to = img.getBoundingClientRect(); if (!from || !to.width) return;
    img.animate([{ transformOrigin: '0 0', transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${from.width / to.width},${from.height / to.height})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: 480, easing: EASE });
  });
}
