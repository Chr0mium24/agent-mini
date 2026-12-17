// 后端登记表：加一个后端 = 写一个适配器文件，在这里加一行。顺序就是页面上切换的顺序。
import type { CreateAdapter } from './types.ts';
import { createClaude } from './claude.ts';
import { createCodex } from './codex.ts';
import { createPi } from './pi.ts';

export const REGISTRY: Record<string, CreateAdapter> = {
  claude: createClaude,
  codex: createCodex,
  pi: createPi,
};
