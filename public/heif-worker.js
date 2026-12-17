// 在手机上把 HEIC 解开、按方向摆正、缩小、压成 JPEG 再传（安卓 Chrome 不认 HEIC，原图走公网中转要等十几秒一张）
// 解码器 libheif-js 1.23.5（LGPL-3.0，见 heif-LICENSE）；文件和这个 worker 都在 /a/<版本号>/ 下，用相对路径取，升级时直接换文件
importScripts('heif.js');   // 相对 worker 自己的地址：同在 /a/<版本号>/ 下
let mod = null;
const load = () => mod || (mod = (async () => {
  const r = await fetch('heif.wasm'); if (!r.ok) throw new Error('wasm ' + r.status);
  const wasmBinary = await r.arrayBuffer();
  let m; await new Promise((ok, no) => { m = libheif({ wasmBinary, onRuntimeInitialized: ok, onAbort: no }); });
  return [m];
})());
async function shrink(file, edge) {
  const [m] = await load();
  const imgs = new m.HeifDecoder().decode(new Uint8Array(await file.arrayBuffer()));
  const im = imgs.find((x) => x.is_primary()) || imgs[0]; if (!im) throw new Error('decode');
  try {
    const W = im.get_width(), H = im.get_height(), px = new ImageData(W, H);
    if (!await new Promise((r) => im.display(px, r))) throw new Error('decode');
    const k = Math.min(1, edge / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k);
    const bmp = await createImageBitmap(px, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0); bmp.close();
    return { blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }), w, h };
  } finally { for (const x of imgs) x.free(); }
}
let q = Promise.resolve();   // 一张一张来：1200 万像素解开要 50 MB
onmessage = (e) => { const { id, file, edge } = e.data; q = q.then(() => shrink(file, edge)).then((r) => postMessage({ id, ...r }), (x) => postMessage({ id, err: String(x && x.message || x) })); };
