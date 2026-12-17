// 提交：把没存的改动连同提交一起发给服务器，它存档、再把结果当一条消息发给这个会话（正在跑就排队）
import { api } from '../api.js';
import { capsOf } from '../backends.js';
import { adoptSent } from '../send.js';
import { S } from '../state.js';
import { newCid } from '../util.js';
import { PN, putBack, takePend } from './store.js';

export async function submitPanel(app) {
  const cur = S.cur;
  if (!cur || !cur.id || cur.id !== PN.sid) return { error: '会话不对' };
  const body = takePend();
  const j = await api('/api/panel/submit', {
    ...body, panel: app.id, cid: newCid(),
    model: cur.sel && cur.sel.model, effort: cur.sel && cur.sel.effort, ultra: !!(cur.sel && cur.sel.ultra) && capsOf(cur.b).ultra, b: cur.b,
  });
  if (j.error) { putBack(body); return j; }
  adoptSent(cur, j);
  return j;
}
