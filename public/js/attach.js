// 附件：选图 / 选文件 → 压缩 → 上传（缩略图从灰白模糊「显影」）。拖进来、粘贴进来也走这里
import { EASE, IMG_EDGE, KB, MAX_IMG, S } from './state.js';
import { $, $$, anim, buzz, esc, nextSeq } from './util.js';
import { authLost } from './api.js';
import { fileURL } from './media.js';
import { edgeTray, renderInput } from './composer.js';
import { saveDraft } from './draft.js';
import { openViewer } from './viewer.js';
import { pump, renderOut, saveOut } from './outbox.js';


// 图片走原来的压缩 + 看图；别的文件（PDF、代码、表格……）原样传到电脑上，消息末尾带一行「📎 路径」让后端自己去读
const MAX_DOC = 10, DOC_MAX = 200e6;
const isImg = (f) => /^image\//.test(f.type) && f.type !== 'image/svg+xml';
const extOf = (n) => (String(n).match(/\.([^./]{1,8})$/) || [0, 'file'])[1];
export function addFiles(files) {
  if (!S.cur) return;
  for (const f of files) {
    if (isImg(f)) {
      if (S.att.filter((a) => !a.doc).length >= MAX_IMG) continue;
      const a = { id: nextSeq(), file: f, url: URL.createObjectURL(f), p: 0, s: null, w: 0, h: 0, err: null, fresh: true };
      S.att.push(a); prepare(a);
    } else {
      if (S.att.filter((a) => a.doc).length >= MAX_DOC) continue;
      const a = { id: nextSeq(), file: f, doc: true, name: f.name || 'file', p: 0, s: null, err: null, fresh: true };
      S.att.push(a); prepareDoc(a);
    }
  }
  renderTray();
}
async function prepareDoc(a) {
  try {
    if (a.file.size > DOC_MAX) throw new Error('太大');
    setP(a, 0.05);
    const j = await upload(a, a.file, '/api/file', { 'Content-Type': 'application/octet-stream', 'X-Name': encodeURIComponent(a.name) });
    if (!attLive(a)) return;
    a.s = j.p; setP(a, 1);
  } catch (e) { if (attLive(a)) attEnd(a, e); return; }
  attEnd(a);
}
// 发出去的字：末尾一行一个附件
export function withDocs(text, att) {
  const d = att.filter((a) => a.doc); if (!d.length) return text;
  return (text ? text + '\n\n' : '') + d.map((a) => '📎 ' + a.s).join('\n');
}
const thEl = (a) => $(`#tray .th[data-id="${a.id}"]`);
const attEls = (a) => $$(`#tray .th[data-id="${a.id}"],#msgs [data-up="${a.id}"]`);   // 框里的缩略图 / 已经发上去、还在传的气泡
export const attLive = (a) => S.att.includes(a) || !!a.out;
export function setP(a, p) { a.p = p; for (const el of attEls(a)) el.style.setProperty('--p', p); }
const attImg = (a) => { for (const el of attEls(a)) { const im = $('img', el); if (im) im.src = a.url; } };
export function attEnd(a, err) {
  if (err) a.err = String(err.message || err);
  for (const el of attEls(a)) el.classList.add(err ? 'err' : 'ok');
  renderInput(); saveDraft();
  if (a.out) { saveOut(); if (err) renderOut(); else pump(a.out.cur); }
}
async function prepare(a) {
  try {
    const { blob, w, h, heif } = await compress(a.file);
    if (!attLive(a)) return;
    a.w = w; a.h = h;
    if (heif) { URL.revokeObjectURL(a.url); a.url = URL.createObjectURL(blob); attImg(a); }   // 解开了：缩略图马上能看
    setP(a, 0.15);
    const j = await upload(a, blob);
    if (!attLive(a)) return;
    a.s = j.s; if (!a.w) { a.w = j.w; a.h = j.h; }
    // 服务器替浏览器转了格式（HEIC 等）：本地那张显示不出来，换成服务器的缩略图
    if (j.conv) { URL.revokeObjectURL(a.url); a.url = `/api/img?s=${j.s}&t=1`; attImg(a); }
    setP(a, 1);
  } catch (e) { if (attLive(a)) attEnd(a, e); return; }
  attEnd(a);
}
// HEIC：浏览器不认，交给 worker 里的 libheif 解开压小（解码器约 500 KB，第一次用到才下载）；失败或超时返回 null
const heif = { w: null, n: 0, cb: new Map(), idle: 0 };
function heifStop() { if (heif.w) heif.w.terminate(); heif.w = null; for (const f of [...heif.cb.values()]) f(null); }
async function heifShrink(file) {
  try { if (!/^ftyp(hei|hev|mif1|msf1)/.test(new TextDecoder('latin1').decode(await file.slice(4, 12).arrayBuffer()))) return null; } catch { return null; }
  return new Promise((resolve) => {
    clearTimeout(heif.idle);
    try {
      if (!heif.w) {
        heif.w = new Worker(new URL('../heif-worker.js', import.meta.url));   // /a/<版本号>/heif-worker.js；解码器在它旁边
        heif.w.onmessage = (e) => { const f = heif.cb.get(e.data.id); if (f) f(e.data.blob ? { blob: e.data.blob, w: e.data.w, h: e.data.h, heif: true } : null); };
        heif.w.onerror = heifStop;
      }
      const id = ++heif.n, t = setTimeout(heifStop, 45000);
      heif.cb.set(id, (r) => { clearTimeout(t); heif.cb.delete(id); resolve(r); if (!heif.cb.size) { clearTimeout(heif.idle); heif.idle = setTimeout(heifStop, 30000); } });   // 闲 30 秒就关，把内存还给手机
      heif.w.postMessage({ id, file, edge: IMG_EDGE });
    } catch { resolve(null); }
  });
}
// 长边缩到 1568（各家模型看图的上限差不多），转 JPEG；小图原样发
async function compress(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return (await heifShrink(file)) || { blob: file, w: 0, h: 0 }; }   // 都解不了就传原图，服务器再转
  const w = bmp.width, h = bmp.height, k = Math.min(1, IMG_EDGE / Math.max(w, h));
  if (k === 1 && file.size <= 450e3 && /^image\/(jpeg|png|webp|gif)$/.test(file.type)) { bmp.close(); return { blob: file, w, h }; }
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return { blob, w: c.width, h: c.height };
}
function upload(a, blob, url = '/api/upload', hdr = { 'Content-Type': blob.type || 'image/jpeg' }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); a.xhr = x;
    x.open('POST', url); for (const [k, v] of Object.entries(hdr)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) setP(a, 0.15 + 0.8 * e.loaded / e.total); };
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} if (x.status === 401) authLost(); if (x.status === 200 && (j.s || j.p)) resolve(j); else reject(new Error(j.error || 'HTTP ' + x.status)); };
    x.onerror = () => reject(new Error('上传失败'));
    x.onabort = () => reject(new Error('abort'));
    x.send(blob);
  });
}
export function renderTray() {
  const rm = (a) => `<button type="button" class="rm" data-rm="${a.id}" aria-label="移除"><svg width="10" height="10"><use href="#i-x"/></svg></button>`;
  $('#tray').innerHTML = S.att.map((a) => a.doc
    ? `<div class="th doc${a.s ? ' ok' : ''}${a.err ? ' err' : ''}" data-id="${a.id}" style="--p:${a.p}" title="${esc(a.err ? a.name + '：' + a.err : a.name)}"><span class="im"><b>${esc(extOf(a.name))}</b><span class="fn">${esc(a.name)}</span><i class="pb"></i></span>${rm(a)}</div>`
    : `<div class="th${a.s ? ' ok' : ''}${a.err ? ' err' : ''}" data-id="${a.id}" style="--p:${a.p}"><span class="im"><img src="${a.url}" alt=""><i class="pb"></i></span>${rm(a)}</div>`).join('');
  for (const a of S.att) if (a.fresh) { a.fresh = false; anim(thEl(a), [{ opacity: 0, transform: 'translateY(14px) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE }); }
  edgeTray(); renderInput(); saveDraft();
}
function removeAtt(a) {
  S.att = S.att.filter((x) => x !== a);
  if (a.xhr && !a.s) a.xhr.abort();
  if (a.url) URL.revokeObjectURL(a.url);
  const p = anim(thEl(a), [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.6)' }], { duration: 180 });
  if (p) p.finished.then(renderTray, renderTray); else renderTray();
}
export function clearAtt() {
  for (const a of S.att) { if (a.xhr && !a.s) a.xhr.abort(); if (a.url) URL.revokeObjectURL(a.url); }
  S.att = []; renderTray();
}
export function retryAtt(a) { a.err = null; setP(a, 0); if (a.doc) prepareDoc(a); else prepare(a); }

export function initAttach() {
  if (KB) $('#file').removeAttribute('accept');
  // 电脑：曲别针，点了选任意文件。手机：点 = 选图（直接进相册）；按住 = 任意文件（PDF、代码、表格……）
  // 弹文件框要「用户刚操作过」：触屏上 pointerdown 不算、pointerup 才算，所以按满时间只变色，松手那一下再弹
  const b = $('#pick'), f = $('#file');
  const choose = (any) => { if (any) f.removeAttribute('accept'); else f.setAttribute('accept', 'image/*'); f.click(); };
  const P = { t: 0, arm: false, done: 0 };
  const arm = () => { if (P.arm) return; P.arm = true; b.classList.add('arm'); buzz(10); };
  const reset = () => { clearTimeout(P.t); P.t = 0; P.arm = false; b.classList.remove('arm'); };
  if (!KB) {
    b.addEventListener('pointerdown', (e) => { if (e.button) return; reset(); P.t = setTimeout(arm, 450); });
    b.addEventListener('pointerup', (e) => {
      const hit = document.elementFromPoint(e.clientX, e.clientY), inside = hit && hit.closest('#pick') === b;
      if (!inside) P.done = Date.now();             // 滑出按钮再松手 = 取消（触屏指针被按钮捕获，补的 click 还会落在按钮上，靠 done 挡掉）
      else if (P.arm) { P.done = Date.now(); choose(true); }
      reset();
    });
    b.addEventListener('pointercancel', () => { if (!P.arm) reset(); else setTimeout(reset, 600); });   // 被浏览器收走时留一会，后面若补 click 还能用上
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); arm(); });   // 安卓长按先到的是这个
  }
  b.onclick = (e) => {
    if (KB) return choose(true);
    if (Date.now() - P.done < 800) return;           // 按住松手已经处理过，浏览器补的 click 不算
    if (P.arm) { reset(); return choose(true); }       // pointerup 被吞了（pointercancel）的兜底
    choose(false);
  };
  $('#file').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
  // 粘贴文件：焦点不在输入框（电脑上随手 Cmd+V）也收
  document.addEventListener('paste', (e) => {
    if (!S.cur || $('#chat').hidden || e.target === $('#q')) return;
    const fs = [...((e.clipboardData && e.clipboardData.files) || [])];
    if (fs.length) { e.preventDefault(); addFiles(fs); }
  });
  // 浏览器解不了的图：先藏住裂图图标（灰底占位），传完换成服务器缩略图再显示
  $('#tray').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
  $('#tray').addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = ''; }, true);
  $('#tray').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { const a = S.att.find((x) => x.id === +rm.dataset.rm); if (a) removeAtt(a); return; }
    const th = e.target.closest('.th'); if (!th) return;
    const a = S.att.find((x) => x.id === +th.dataset.id);
    if (a && a.doc) { if (a.s) window.open(fileURL(a.s), '_blank', 'noopener'); return; }
    openViewer($('img', th), null);
  });
  // ---------- 拖文件进来（电脑）：松手就进附件栏；拖的是文件夹就不收 ----------
  let n = 0;
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const ok = () => S.cur && !$('#chat').hidden && $('#viewer').hidden;
  document.addEventListener('dragenter', (e) => { if (!hasFiles(e) || !ok()) return; e.preventDefault(); if (n++ === 0) { $('#drop').hidden = false; anim($('#drop'), [{ opacity: 0 }, { opacity: 1 }], { duration: 120 }); } });
  document.addEventListener('dragover', (e) => { if (!hasFiles(e) || !ok()) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--n <= 0) { n = 0; $('#drop').hidden = true; } });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); n = 0; $('#drop').hidden = true;
    if (!ok()) return;
    const items = [...(e.dataTransfer.items || [])];
    const fs = items.length
      ? items.filter((it) => it.kind === 'file' && !(it.webkitGetAsEntry && it.webkitGetAsEntry() && it.webkitGetAsEntry().isDirectory)).map((it) => it.getAsFile()).filter(Boolean)
      : [...e.dataTransfer.files];
    if (fs.length) { addFiles(fs); if (KB) $('#inp').focus({ preventScroll: true }); }
  });
}
