// 面板的数据形状。面板 = AI 给用户开的临时小应用：声明式的（由页面按声明画）或 HTML 的（沙箱 iframe 里跑）。
// 一个会话最多 MAX_PANELS 个；每个面板有「规格」（AI 写的，spec）和「状态」（用户选的，state）两部分，分开存、分开改。

export const MAX_PANELS = 3;
export const PANEL_ID = /^[\w-]{1,24}$/;

/** 选项：choice / images / order 用 */
export interface Opt { id: string; label?: string; note?: string; color?: string; src?: string }
/** 表格的一列 */
export interface Column { id: string; label?: string; type?: 'text' | 'number' | 'check' | 'choice'; readonly?: boolean; options?: Opt[] }
/** 表格的一行：id + 各列的值；flag = AI 拿不准的列 id */
export type Row = Record<string, unknown> & { id: string; flag?: string[] }

/** 一个字段。哪些键有意义取决于 type（见 fields.ts 里每种类型的说明） */
export interface Field {
  id: string;
  type: string;
  label?: string;
  options?: Opt[];
  multiple?: boolean;
  max?: number;
  min?: number;
  step?: number;
  unit?: string;
  src?: string;
  columns?: Column[];
  rows?: Row[];
  addable?: boolean;
  fixed?: boolean;
  /** 默认值（形状看各类型的 norm） */
  value?: unknown;
}
export interface Item { id: string; title: string; fields: Field[] }

export type Kind = 'decl' | 'html';
export interface PanelState {
  /** 声明式：{ 项 id: { 字段 id: 值 } }；HTML：{ 控件 name: 值 } */
  values: Record<string, unknown>;
  /** 声明式：用户点了「定了」的项 */
  done: Record<string, 1>;
  /** 声明式：用户现在停在哪一项 */
  focus: string;
  /** 1 = 用户已提交；之后再动任何东西或 AI 改了面板就回到 0 */
  sent: 0 | 1;
}

/** 一个面板的全部：规格 + 状态。decl 用 items，html 用 html + data */
export interface PanelRec {
  id: string;
  kind: Kind;
  title: string;
  about: string;
  submit: string;
  /** 规格改一次加一：页面靠它知道要不要重画（HTML 面板 = 要不要重载 iframe） */
  rev: number;
  /** 来自哪个存过的模板 */
  from?: string;
  /** 提交后存档成的模板名 */
  filed?: string;
  at: number;
  items?: Item[];
  html?: string;
  data?: Record<string, unknown>;
  state: PanelState;
}

/** 给页面的样子：HTML 面板不带源码（iframe 自己去取），声明式带全部声明 */
export interface PanelView {
  id: string;
  kind: Kind;
  title: string;
  about: string;
  submit: string;
  rev: number;
  items?: Item[];
  data?: Record<string, unknown>;
  state: PanelState;
  filed?: string;
  err?: string;
}

/** 一个会话的面板们（内存里的样子；磁盘上的形状见 store.ts） */
export interface SessionPanels {
  b: string;
  id: string;
  cwd: string;
  /** 每次改规格加一，给 rev 用 */
  seq: number;
  /** 用户最近在看的面板 */
  cur: string;
  /** 面板的先后顺序（页面上标签的顺序，「收掉最早已提交的」也按它） */
  order: string[];
  panels: Map<string, PanelRec>;
  /** 用户在每个字段上最后一次动手的时间（只在内存里）：AI 想改的字段，用户在这一轮开始后动过就不覆盖 */
  hands: Map<string, Map<string, number>>;
  /** 这一轮是什么时候开始的 */
  turnAt: number;
  /** 页面上报的脚本错误（只在内存里；read_panel 带给 AI） */
  errs: Map<string, string>;
  /** 同一个会话的操作排队做：AI 可能并行调好几个工具，页面也在存 */
  lock: Promise<unknown>;
  touched: number;
}

export interface SavedMeta {
  name: string;
  title: string;
  kind: Kind;
  about: string;
  /** 结构的签名：结构一样的只记次数，不重复存 */
  sig: string;
  used: number;
  made: number;
  last: number;
}
