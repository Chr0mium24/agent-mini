// 存成图片：这一条回复克隆到屏幕外排好版 → SVG foreignObject → canvas → PNG
// 图片转成 data URL（本机文件走文件端口，那边对同主机名的页面放了 CORS），网页预览 / 音视频换成占位。
// 手机（https 下能分享文件）→ 系统分享面板（存相册、发微信）；否则下载，手机上再用看图器打开，长按也能存
import { S, isDesk } from './state.js';
import { $, $$, buzz, flashOk } from './util.js';
import { FBASE } from './media.js';
import { openViewer } from './viewer.js';

// 样式表是外部文件：把规则文本收集起来放进 SVG（foreignObject 里的东西看不到页面的样式表）
function pageCSS() {
  let t = '';
  for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) t += r.cssText + '\n'; } catch {} }
  return t;
}
// 能 fetch 的只有同源和 blob / data：CSP 的 connect-src 不放别的，硬 fetch 会在控制台留一条违规报告。
// 外站的图直接放弃（换成占位），本机文件走 /api/fimg
const fetchable = (u) => { try { const x = new URL(u, location.href); return x.origin === location.origin || x.protocol === 'blob:' || x.protocol === 'data:'; } catch { return false; } };

const blobURL = (b) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(b); });
const stamp = () => { const d = new Date(), p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
async function renderShot(src) {
  const cs = getComputedStyle(document.documentElement);
  const vars = ['--bg', '--ink', '--mute', '--line', '--bubble', '--card', '--edge', '--acc', '--codebg'].map((v) => `${v}:${cs.getPropertyValue(v).trim()}`).join(';');
  const PAD = 24, W = Math.round(Math.min(760, Math.max(300, src.getBoundingClientRect().width))) + PAD * 2;
  const box = document.createElement('div'); box.className = 'shot';
  box.style.cssText = `${vars};position:fixed;left:-20000px;top:0;width:${W}px;padding:${PAD}px ${PAD}px ${PAD - 4}px;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,"PingFang SC","Noto Sans SC","Helvetica Neue",sans-serif;-webkit-text-size-adjust:100%`;
  const a = document.createElement('div'); a.className = 'a'; a.style.margin = '0';
  a.appendChild(src.cloneNode(true)); box.appendChild(a);
  $$('.cp,.hvx,.hvo', a).forEach((e) => e.remove());
  const ph = (t) => { const d = document.createElement('div'); d.className = 'mph'; d.textContent = t; return d; };
  $$('.hvw', a).forEach((e) => { const f = $('iframe', e); e.replaceWith(ph((f && f.title) || '网页')); });
  $$('video,audio', a).forEach((e) => e.replaceWith(ph(decodeURIComponent((e.getAttribute('src') || '').split('#')[0].split('/').pop()) || '媒体')));
  for (const im of $$('img', a)) {
    try {
      let u = im.currentSrc || im.src;
      if (u.startsWith(FBASE + '/f/')) u = '/api/fimg?p=' + encodeURIComponent(decodeURIComponent(u.slice(FBASE.length + 2).split(/[?#]/)[0]));
      if (!fetchable(u)) throw new Error('cross-origin');
      const r = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined });
      if (!r.ok) throw new Error(r.status);
      im.removeAttribute('loading'); im.src = await blobURL(await r.blob());
    } catch { im.replaceWith(ph(im.alt || '图片')); }
  }
  document.body.appendChild(box);
  try {
    await Promise.all($$('img', a).map((im) => im.decode().catch(() => {})));
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const H = Math.ceil(box.getBoundingClientRect().height);
    const out = box.cloneNode(true);
    out.style.position = 'static'; out.style.left = '0';
    const st = document.createElement('style'); st.textContent = pageCSS(); out.prepend(st);
    // 回复里贴的终端输出常带 \x1b 颜色转义：XML 不认这些字符，整张 SVG 会解析失败，先删掉
    const xml = new XMLSerializer().serializeToString(out).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="100%" height="100%">${xml}</foreignObject></svg>`;
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('svg')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
    // 超长的回复降分辨率，不截断。iOS 画布上限是面积 16,777,216 像素、边长 16384，超了就画不出来；还不行再降两次
    let k = Math.min(Math.max(2, devicePixelRatio || 1), 3, 16384 / H, 16384 / W, Math.sqrt(16.7e6 / (W * H)));
    for (let tries = 0; ; tries++, k *= 0.7) {
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * k)); c.height = Math.max(1, Math.round(H * k));
      const g = c.getContext('2d');
      try {
        if (!g) throw new Error('canvas');
        const draw = () => { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = cs.getPropertyValue('--bg').trim() || '#fff'; g.fillRect(0, 0, c.width, c.height); g.setTransform(k, 0, 0, k, 0, 0); g.drawImage(img, 0, 0, W, H); };
        draw(); await new Promise((r) => setTimeout(r, 60)); draw(); // Safari 第一次画 foreignObject 里的图常是空的
        const blob = await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('toBlob'))), 'image/png'));
        return { blob, w: c.width, h: c.height };
      } catch (e) { c.width = c.height = 0; if (tries >= 2) throw e; }
    }
  } finally { box.remove(); }
}
export async function shotReply(a, btn) {
  if (btn.classList.contains('busy')) return;
  btn.classList.add('busy');
  try {
    const { blob, w, h } = await renderShot($('.am', a) || a), name = `${S.bk}-${stamp()}.png`;
    const file = new File([blob], name, { type: 'image/png' });
    if (!isDesk() && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); btn.classList.remove('busy'); flashOk(btn, true); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }   // 用户自己关了分享面板
    }
    const u = URL.createObjectURL(blob), l = document.createElement('a');
    l.href = u; l.download = name; document.body.appendChild(l); l.click(); l.remove();
    btn.classList.remove('busy'); flashOk(btn, true);
    if (!isDesk()) openViewer({ dataset: { w, h }, src: u, getBoundingClientRect: () => a.getBoundingClientRect() }, null);
    setTimeout(() => URL.revokeObjectURL(u), 120000);
  } catch (e) { console.warn('shot', e); buzz([8, 40, 8]); }
  finally { btn.classList.remove('busy'); }
}
