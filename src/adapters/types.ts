// 适配器接口：每种后端（Claude Code、Codex、pi…）一个文件，把自家的会话文件和输出流翻译成这里的形状。
// 主体（sessions / runs / http / 页面）只认这里的类型，不认后端的名字；后端之间的差别用 caps 说明。
// 排队、停止、重连、分享、上传、登录都归主体管，适配器不碰。
import type { ChildProcess } from 'node:child_process';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** 「正在干什么」。只给键，文字和图标由页面决定。 */
export type StatusKey = 'think' | 'write' | 'shell' | 'read' | 'edit' | 'search' | 'web' | 'sub' | 'compact' | 'work';

export interface ModelDef { id: string; label: string }
export interface ModelInfo {
  /** 页面的转盘最多放 4 个，强弱从大到小排 */
  models: ModelDef[];
  def: { model: string | null; effort: Effort | null };
}

/** 额度窗口：utilization 0–1，resetsAt 是 unix 秒 */
export interface QuotaWindow { utilization: number; resetsAt: number | null }
/** fh = 5 小时窗口，sd = 7 天窗口，mo = 月窗口（只有报月额度的后端才有），at = 拿到这个数的时间（ms） */
export interface Quota { fh: QuotaWindow | null; sd: QuotaWindow | null; mo?: QuotaWindow | null; at: number }

export interface Capabilities {
  /** 会报额度：页面显示额度圈和额度卡片 */
  quota: boolean;
  /** 认得 "/compact" 这条消息：上下文快满时页面给压缩键 */
  compact: boolean;
  /** 有 ultracode 开关：模型转盘的圆心可以停住切换 */
  ultra: boolean;
  /** 能挂 MCP 服务器、读得懂追加的系统提示：每一轮主体会把「临时应用面板」的工具和说明交给它（见 RunRequest.panel） */
  panels: boolean;
}

/** 图片仓库里的一张图：s = 内容 sha1 */
export interface ImageRef { s: string; w: number; h: number }

/** 聊天里的一条。键名短是因为它原样发给页面。 */
export type Item =
  | { r: 'u'; t: string; ts?: number; im?: ImageRef[] }   // 人说的
  | { r: 'a'; t: string; ms?: number }                    // 回复；ms = 这条回复用时
  | { r: 'x' }                                            // 上下文压缩分界
  | { r: 'e'; t: string };                                // 给人看的一句报错

export interface ContextUse { used: number; win: number | null }

export interface SessionSummary {
  id: string;                  // UUID；各后端自己的会话 id，不加前缀
  title: string;
  cwd: string | null;
  mtimeMs: number;
  /** 不按文件夹分组、单独成组时的组名（如 Claude 桌面 App 里的会话） */
  group?: string;
}

/** 从这个网页新建的会话，主体记在 state 里 */
export interface OwnedSession { b: string; cwd: string; title: string; at: number }

export interface ReadOptions {
  /** 只读到这个字节（「更早」翻页） */
  end?: number;
  /** 这个字节之后的回复文字不要：正在跑的这一轮，主体手里已经有了 */
  cut?: number;
}
export interface Transcript {
  items: Item[];               // 最多 600 条，取最后的
  start: number;               // 这一段从文件第几个字节开始；0 = 到头了
  title: string;
  cwd: string | null;
  model: string | null;
  effort: string | null;
  ctx: ContextUse | null;
  /** 回复末尾带的快捷选项（没有就 null） */
  wrap: { q: string; opts: string[] } | null;
  mtimeMs: number | null;
  quota?: Quota | null;
}

export interface ImageFile { path: string; mime: string }
/**
 * 主体给这一轮的「面板」入口（只有 caps.panels 的后端会收到）：一个只绑本机的 MCP 服务（HTTP，地址里带这一轮才有效的口令）
 * 和一段使用说明。适配器负责把它们交给自己的 CLI：挂上 MCP 服务器、允许这些工具直接用、把说明追加进系统提示。
 */
export interface PanelAccess {
  /** MCP 服务器的名字：工具在模型那边叫 mcp__<name>__<工具名>（各 CLI 的叫法略有差别） */
  name: string;
  /** 完整地址，如 http://127.0.0.1:端口/mcp/口令。一轮结束就作废 */
  url: string;
  /** 工具名（不带前缀） */
  tools: string[];
  /** 追加给模型的使用说明（中文白话） */
  instructions: string;
}
export interface RunRequest {
  id: string | null;           // null = 新会话
  cwd: string;
  text: string;
  images: ImageFile[];
  model?: string;
  effort?: Effort;
  ultra?: boolean;             // 只有 caps.ultra 的后端会收到 true
  panel?: PanelAccess;         // 只有 caps.panels 的后端会收到
  startOff: number;            // 开跑前会话文件的长度（新会话 0）
}
export interface RunEvents {
  status(key: StatusKey, detail?: string): void;
  /** 新出的字。newBlock = 这段文字另起一段（主体负责补空行） */
  text(chunk: string, newBlock: boolean): void;
  ctx(use: ContextUse & { model: string | null }): void;
  /** 本轮累计的思考 token 数 */
  thinking(total: number): void;
  quota(q: Quota): void;
  /** 上下文压缩完了；used = 压缩后的用量（知道的话） */
  compacted(used?: number): void;
  /** 进程结束、会话文件也读完之后调一次。err = 给人看的一句话，没错就是 '' */
  close(code: number | null, signal: NodeJS.Signals | null, err: string): void;
}
export interface RunHandle {
  /** 主体用它发 SIGINT → SIGTERM → SIGKILL */
  proc: ChildProcess;
  /** 会话 id。自己定 id 的后端立刻给；Codex 要等它报出来。起不来就 reject */
  ready: Promise<string>;
}

export interface Adapter {
  readonly id: string;         // 'claude' | 'codex' | 'pi' | 你的后端；页面配色也按它找
  readonly name: string;       // 显示的名字
  readonly caps: Capabilities;
  /** 这台机器上能不能用（CLI 装没装）。启动时调一次 */
  available(): boolean;
  models(): Promise<ModelInfo>;
  /** own(id) = 这条是不是从网页新建的；后端自己的过滤规则（如跳过 SDK 起的会话）对它不生效 */
  list(own: (id: string) => OwnedSession | undefined): Promise<SessionSummary[]>;
  /** 会话文件的绝对路径；不是自己的会话就返回 null */
  find(id: string): Promise<string | null>;
  read(id: string, o?: ReadOptions): Promise<Transcript>;
  start(req: RunRequest, on: RunEvents): RunHandle;
  /** 主动问一次额度（用户长按看额度时）。主体负责限频 */
  refreshQuota?(): Promise<Quota | null>;
}

/** 主体给适配器的东西 */
export interface AdapterHost {
  /** config.json 里 backends.<id> 那一段，原样给 */
  options: Record<string, unknown>;
  /** 图片存进仓库（按内容去重）；类型不支持就抛错 */
  putImage(buf: Buffer, mime: string): Promise<ImageRef>;
  /** 会存盘的小本子，重启还在（如各模型的上下文窗口大小） */
  memo: { get<T>(key: string): T | undefined; set(key: string, value: unknown): void };
}
export type CreateAdapter = (host: AdapterHost) => Adapter;
