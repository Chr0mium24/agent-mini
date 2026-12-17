// 配色：声明式面板直接用页面的变量；HTML 面板在 iframe 里读不到它们，所以把当前值（含后端配色、深浅色）量出来用 postMessage 送过去
const VARS = ['--bg', '--ink', '--mute', '--line', '--bubble', '--card', '--acc', '--accbg', '--wave', '--ok', '--err', '--flag'];
export function themeVars() {
  const cs = getComputedStyle(document.getElementById('pnl') || document.documentElement), out = {};
  for (const k of VARS) { const v = cs.getPropertyValue(k).trim(); if (v) out[k] = v; }
  return out;
}
/** 深浅色或后端配色变了：等样式算完再通知 */
export function watchTheme(fn) {
  let t = 0;
  const go = () => { clearTimeout(t); t = setTimeout(fn, 60); };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', go);
  new MutationObserver(go).observe(document.documentElement, { attributes: true, attributeFilter: ['data-bk', 'class'] });
}
