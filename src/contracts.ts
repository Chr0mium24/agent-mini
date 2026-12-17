// 模块之间互相要的东西。各模块用 create*(deps) 建出来，main.ts 负责接线；不在模块里放全局单例，测试好替换。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Adapter, ImageFile, ImageRef, OwnedSession, PanelAccess, Quota, Transcript } from './adapters/types.ts';
import type { FrameAssets } from './panels/frame.ts';
import type { PanelFile } from './panels/files.ts';
import type { PanelView, SavedMeta } from './panels/types.ts';

export interface TlsFiles { cert: string; key: string }
export interface Listen { host: string; port: number; filePort: number; tls?: TlsFiles }
export interface Config {
  dataDir: string;
  listen: Listen[];                                  // 至少一个；第一个来自顶层 host / port / filePort / tls
  publicUrls: { url: string; files: string | null }[];   // 不带结尾斜杠
  allowIPs: string[];
  name: string;
  cookie: string;
  shareDays: number;
  backends: Record<string, Record<string, unknown>> | null;   // null = 没写，自动检测
}

/** h = 内容哈希、r = 嵌了几个本机文件：会话没变时复用上次的链接 */
export interface ShareRecord { id: string; at: number; n: number; h?: string; r?: number }
export interface StateData {
  mine: Record<string, OwnedSession>;
  quota: Record<string, Quota>;
  memo: Record<string, Record<string, unknown>>;     // 后端 id → 小本子
  shares: Record<string, ShareRecord>;
}
export interface State { data: StateData; save(): void; flush(): Promise<void> }

export interface Media {
  putImage(buf: Buffer, mime: string): Promise<ImageRef>;
  imageFile(s: string): Promise<ImageFile | null>;   // s 不合法或没有 → null
  thumbFile(s: string): Promise<ImageFile | null>;
  toJpeg(buf: Buffer): Promise<Buffer>;              // 只有 macOS 行；别处抛错
  putFile(req: IncomingMessage, name: string): Promise<{ p: string; name: string; size: number }>;
  filesDir: string;                                  // 附件目录的真实路径
}

export type SessionView = Transcript & {
  id: string; b: string; ext?: number;
  running?: boolean; status?: string; sdet?: string; live?: string; tok?: number; queue?: unknown[];
};
export interface Sessions {
  adapters: Adapter[];
  list(): Promise<object>;                           // GET /api/sessions 的响应
  read(id: string, end?: number): Promise<SessionView>;
  adapterOf(id: string): Promise<Adapter | null>;
  findFile(id: string): Promise<string | null>;
}

export interface Files {
  /** 允许给出去的本机文件 → 真实路径；不允许或不存在 → null */
  resolve(p: string): Promise<string | null>;
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}

export interface Shares {
  /** pathname 是不是分享页（/s/…）：是就不用登录 */
  owns(pathname: string): boolean;
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  make(id: string, tz?: unknown): Promise<string>;   // → token
  drop(token: string): Promise<boolean>;
  list(id: string): { t: string; at: number; exp: number; n: number }[];   // 链接由 http.ts 拼
  get(token: string): { at: number; exp: number } | null;
  /** 清掉过期的和没登记的目录；main.ts 启动时和每小时调一次 */
  sweep(): Promise<void>;
}
export interface ShareDeps {
  config: Pick<Config, 'dataDir' | 'shareDays'>;
  state: State;
  read(id: string, end?: number): Promise<SessionView>;
  resolveFile(p: string): Promise<string | null>;
  media: Pick<Media, 'imageFile' | 'thumbFile'>;
  hostOk(host: string): boolean;                     // auth.ts 的 Host 检查
}
/** src/doc.ts：export function docPage(o: DocOptions): string（整张 HTML，无脚本） */
export interface DocOptions { name: string; text: string; ext: string; backend?: string }

/** 一轮的面板入口：access 给适配器；新会话的 id 晚到，到了用 bind 补上；这一轮完了 end 让口令作废 */
export interface PanelRun { access: PanelAccess; bind(id: string): void; end(): void }
/** 页面发来的存盘：只带动过的字段（声明式 v = { 项: { 字段: 值 } }，HTML 的 values = { 控件名: 值 }） */
export interface PanelDelta { v?: Record<string, Record<string, unknown>>; values?: Record<string, unknown>; done?: Record<string, unknown>; focus?: string; err?: string }
export interface PanelSave { from?: string; cur?: string; panels?: Record<string, PanelDelta> }
export interface PanelSnapshot { panels: PanelView[]; cur: string }
export interface PanelSubmitted { text: string; name: string; panel: string }
/** src/panels/index.ts：会话的面板（AI 开的临时应用）。写操作的限速、排队都在里面；登录和 Origin 检查在 http.ts */
export interface Panels {
  listen(): Promise<void>;
  close(): Promise<void>;
  begin(b: string, id: string | null, cwd: string): Promise<PanelRun>;
  snapshot(b: string, id: string): Promise<PanelSnapshot>;
  save(b: string, id: string, body: PanelSave): Promise<void>;
  /** 存最后的选择、标记已提交、存档，返回要发给 AI 的那条消息 */
  submit(b: string, id: string, pid: string, body: PanelSave): Promise<PanelSubmitted>;
  unsubmit(b: string, id: string, pid: string): Promise<void>;
  closePanel(b: string, id: string, pid: string): Promise<boolean>;
  /** HTML 面板的页面（iframe 里加载） */
  frame(b: string, id: string, pid: string, assets: FrameAssets): Promise<string | null>;
  /** 面板里引用的图片：只给本会话工作目录下、文件端口也肯给的 */
  file(b: string, id: string, p: string): Promise<PanelFile | { error: string }>;
  liveTokens(): number;
  saved(): Promise<SavedMeta[]>;
  flush(): Promise<void>;
}
