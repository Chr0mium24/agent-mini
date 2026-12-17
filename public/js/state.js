// 页面共用的状态和常量。不 import 任何别的模块：谁都可以放心 import 它。
// 模块之间共享的可变变量都放在下面的对象里（import 进来的绑定不能赋值）；只有一个模块用的变量留在那个模块里。

// 电脑：有鼠标和实体键盘 → 附件不限图片。
// 宽屏（≥900 且高 ≥500，手机横屏不算）→ 电脑版布局：左边会话列表常驻，右边聊天
export const KB = matchMedia('(hover: hover) and (pointer: fine)').matches;
export const DESK = matchMedia('(min-width: 900px) and (min-height: 500px)');
export const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const EASE = 'cubic-bezier(.2,.8,.2,1)';
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const PER_GROUP = 12;
export const MAX_IMG = 5, IMG_EDGE = 1568;
export const QC = 2 * Math.PI * 19.5;
// 满格 = 自动压缩线 400K（上下文到不了更高）；窗口比这还小的模型就按窗口算
export const CTX_FULL = 400000;

/** 服务器写进 index.html 的 JSON：{ build, name, files, filePort, backends } */
function readBoot() {
  const empty = { build: '', name: '', files: null, filePort: 0, backends: [] };
  try {
    const el = document.getElementById('boot');
    const j = JSON.parse((el && el.textContent) || '{}');
    return { ...empty, ...j, backends: Array.isArray(j.backends) ? j.backends : [] };
  } catch { return empty; }
}
export const BOOT = readBoot();

/** localStorage 里的 JSON：坏了或没有就给 fallback */
export function lsJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fallback : v; } catch { return fallback; }
}

// 上次停在哪个后端；那个后端没了（卸载 / 关掉）就用第一个
function firstBk() {
  const ids = BOOT.backends.map((b) => b.id);
  let id = ids[0] || '';
  try { const s = localStorage.getItem('bk'); if (ids.includes(s)) id = s; } catch {}
  return id;
}
const bk0 = firstBk();
const mix0 = (() => { try { return localStorage.getItem('mix') === '1'; } catch { return false; } })();

export const S = {
  list: null,
  quota: {},                 // 后端 id → Quota；列表和推送都往这里写
  backends: BOOT.backends,   // BackendInfo[]，按切换顺序；列表回来时更新 models / def
  bk: bk0,                   // 现在是哪个后端（列表、新建、配色、额度都跟它）
  turns: 0, swapping: false, swapT: null, vtDone: null,   // 左上角按钮的翻转圈数、切换动画
  mix: mix0,                 // 混合模式：所有后端的会话混在一个列表里（刷新也保留）
  // 折叠的组各记各的（不同后端的文件夹会重名）
  collapsed: lsJSON('collapsed:' + bk0, {}),
  showAll: {}, cur: null, es: null, fromList: false, vtId: null, fsU: null,
  att: [], out: [], localImg: new Map(), seq: 0,
  unread: new Set(lsJSON('unread', [])), runIds: null, seenEnd: new Set(), kb: null, unseenDone: false,
  draftLock: false, optx: null, askingQ: false, drT: 0, lT: 0,
};

export const isDesk = () => document.documentElement.classList.contains('desk');
export const listShown = () => isDesk() || !document.getElementById('list').hidden;
