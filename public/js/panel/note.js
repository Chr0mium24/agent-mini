// 用户在对话里说话时前面带的附注（格式见 notes.js）
import { PN } from './store.js';
import { focusNote } from './notes.js';

export const panelNote = () => focusNote(PN.apps, PN.cur);
