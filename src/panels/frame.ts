// HTML 面板的页面：AI 写的 HTML 在这里跑，装进页面里的 <iframe sandbox="allow-scripts">（没有 same-origin：碰不到聊天页、cookie、接口）。
// 这个文档自己带一条严格的 CSP 头（见 FRAME_CSP）：连不了网、不能弹窗、不能提交表单，图片只收 data: / blob:，
// 而且头里的 sandbox 保证就算有人直接在浏览器里打开这个地址，它也是个没有同源权限的页面。
// 为什么不用 srcdoc：srcdoc 的文档会继承聊天页的 CSP（script-src 只认 nonce），AI 的内联脚本和 onclick 都会被拦；这个文档有自己的头，不继承。
import type { PanelRec } from './types.ts';

export const FRAME_CSP = [
  'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:',
  'media-src data: blob:', 'font-src data:', "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "frame-ancestors 'self'",
].join('; ');

/** 放进 <script> 里的 JSON：< 转义（防 </script>），行分隔符换掉 */
export const inJs = (o: unknown): string => JSON.stringify(o ?? null).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, ' ');

export interface FrameAssets { css: string; js: string }
export function frameDoc(rec: PanelRec, a: FrameAssets): string {
  const boot = { id: rec.id, rev: rec.rev, data: rec.data ?? {}, state: rec.state.values };
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${a.css.replace(/<\/style/gi, '<\\/style')}</style>
<script>window.PANEL=${inJs(boot)}</script>
<script>${a.js.replace(/<\/script/gi, '<\\/script')}</script>
</head><body class="kit">
${rec.html ?? ''}
</body></html>`;
}
