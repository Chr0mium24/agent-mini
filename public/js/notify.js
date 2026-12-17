// 标签页标题、系统通知、「跑完了还没看」的记号
import { S, isDesk } from './state.js';
import { BN } from './backends.js';
import { go } from './route.js';

// 标签页标题：在跑 ● ；切走时跑完了 ✓（回来就去掉）
export function docTitle() {
  const c = S.cur, t = (c && c.title) || BN();
  document.title = (c && c.running ? '● ' : S.unseenDone ? '✓ ' : '') + t;
}
// 电脑版：窗口不在前台时跑完了，弹系统通知（要 https 或 localhost，第一次发消息时问一次权限）
export function notify(title, body, id) {
  if (!isDesk() || document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title || BN(), { body: (body || '').slice(0, 140), icon: '/icon-192.png', tag: id || 'am' });
    n.onclick = () => { focus(); n.close(); if (id && (!S.cur || S.cur.id !== id)) go('#/s/' + id); };
  } catch {}
}
export function askNotify() {
  if (!isDesk() || !('Notification' in window) || !isSecureContext || Notification.permission !== 'default' || localStorage.getItem('notifAsked')) return;
  localStorage.setItem('notifAsked', '1'); try { Notification.requestPermission(); } catch {}
}
export const saveUnread = () => localStorage.setItem('unread', JSON.stringify([...S.unread].slice(-60)));
