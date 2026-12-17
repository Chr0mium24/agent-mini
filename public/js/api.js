// 接口调用 + 登录失效 + 版本检查
import { BOOT, S } from './state.js';
import { $ } from './util.js';

// 登录失效（接口 401，比如 cookie 过期或被删掉）：跳到 / 让服务器给登录页。
// 跳之前先让各模块把没发出去的草稿存好（onAuthLost 登记的函数）。
// 跳过一次、回来接口还是 401（比如页面能开、接口不认）就不再跳：否则 页面 → 401 → 跳 → 页面 → … 死循环
const AUTH_KEY = 'am:auth';
let authHook = null;
export function onAuthLost(fn) { authHook = fn; }
export function authLost() {
  try {
    const t = +(sessionStorage.getItem(AUTH_KEY) || 0);
    if (t && Date.now() - t < 60000) return false;
    sessionStorage.setItem(AUTH_KEY, String(Date.now()));
  } catch { return false; }
  try { if (authHook) authHook(); } catch {}
  location.replace('/');   // 不带 #：同一个地址只多个 # 是页内跳转，不会重新加载
  return true;
}

// 网络断了（fetch 直接抛错）也返回 {error}：以前这里一抛，发送就卡在「思考中」永远不回来
export async function api(url, body) {
  let r;
  try { r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}); }
  catch { return { error: '网络断了', net: true }; }
  if (r.status === 401) { authLost(); return { error: '登录失效', auth: true }; }
  if (r.ok) { try { sessionStorage.removeItem(AUTH_KEY); } catch {} }
  const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
  if (!r.ok && !j.error) j.error = 'HTTP ' + r.status;
  return j;
}

// 部署后自动换新：回到前台、推送重连时问一下服务器的版本号，变了就刷新（正在打字、在看大图或全屏预览时先不刷）
let buildAt = 0;
export async function checkBuild() {
  if (!BOOT.build || Date.now() - buildAt < 5000) return;
  buildAt = Date.now();
  const j = await api('/api/build').catch(() => ({}));
  if (!j.b || j.b === BOOT.build) return;
  if (document.activeElement === $('#inp') || S.att.some((a) => !a.s) || S.out.length || $('.hv.fs') || !$('#viewer').hidden) return; // 草稿存在本地，刷新会原样恢复
  try { if (sessionStorage.getItem('reloadFor') === j.b) return; sessionStorage.setItem('reloadFor', j.b); } catch {} // 刷了还是旧的就别死循环
  location.reload();
}
