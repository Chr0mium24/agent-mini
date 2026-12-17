// 给模型看的工具表（MCP 的 tools/list）。说明写得够用：有的 CLI 会把第一次对话时的系统提示固定下来，续聊时靠这里和 MCP 的 instructions 补上规矩。
import { KINDS } from './fields.ts';
import { MAX_PANELS } from './types.ts';

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

const PID = { type: 'string', description: '面板 id，字母数字，如 dub。用已有的 id 会整个换掉' };
const ABOUT = { type: 'string', description: '一句话：这个面板用来定什么。存档检索用' };
const EDIT = {
  type: 'object', required: ['old', 'new'],
  properties: { old: { type: 'string', description: '在源码里恰好出现一次' }, new: { type: 'string' } },
};

const OPTION = {
  type: 'object', required: ['id'],
  properties: {
    id: { type: 'string' }, label: { type: 'string' }, note: { type: 'string' }, color: { type: 'string', description: 'choice 可带一个色块' },
    src: { type: 'string', description: 'images / order 的图片：本会话工作目录下的图片文件（可写相对路径）' },
  },
};
const FIELD = {
  type: 'object', required: ['id', 'type'],
  properties: {
    id: { type: 'string' }, label: { type: 'string' },
    type: { enum: Object.keys(KINDS), description: Object.values(KINDS).map((k) => k.doc).join('；') },
    options: { type: 'array', description: 'choice / images / order 用', items: OPTION },
    multiple: { type: 'boolean', description: 'choice / images 可多选' },
    max: { type: 'number', description: 'slider 上限；images 最多选几张；region 最多几个框' },
    min: { type: 'number' }, step: { type: 'number' }, unit: { type: 'string' },
    src: { type: 'string', description: 'region 的底图：本会话工作目录下的图片文件' },
    columns: {
      type: 'array', description: 'table 的列',
      items: {
        type: 'object', required: ['id'],
        properties: { id: { type: 'string' }, label: { type: 'string' }, type: { enum: ['text', 'number', 'check', 'choice'] }, readonly: { type: 'boolean' }, options: { type: 'array' } },
      },
    },
    rows: { type: 'array', description: 'table 的行：{id, 各列的值, flag:[你拿不准的列 id]}', items: { type: 'object' } },
    addable: { type: 'boolean', description: 'table 允许加行' }, fixed: { type: 'boolean', description: 'table 不许删行' },
    value: { description: '默认值。choice/images 填选项 id（多选填数组），order 填 id 数组，slider 填数，toggle 填 true/false，text 填字，region 填 {boxes:[{x,y,w,h,note}]}（原图像素）' },
  },
};
const ITEM = {
  type: 'object', required: ['id', 'title', 'fields'],
  properties: { id: { type: 'string' }, title: { type: 'string' }, fields: { type: 'array', items: FIELD } },
};

const HTML_GUIDE = `自己写 HTML 打开面板。只写 body 里的内容（可带 <style> <script>），手机竖屏宽约 354px，在沙箱里跑：连不了网，不能弹窗、不能跳转。
- 不用写样式：h2 p label input select textarea button table small 和 .row .card .muted 都有现成样式，深浅色自动跟随，颜色用 var(--ink) var(--mute) var(--line) var(--card) var(--acc)。
- 不用写存取：带 name 的控件会自动存、自动恢复，提交时按 name 交给你；初始值自动取 data 里同名的键，脚本里直接读控件就是对的。提交按钮框架会画，你别写。滑块写 <label>名字<input type=range name=x data-unit="秒"></label>，旁边自动显示数值。
- 自定义画布：把结果写进 panel.state.xxx 再调 panel.save()；启动时先从 panel.state 恢复；你后来改 data / values 时会触发 panel.onupdate(fn)。
- 图片：<img data-file="图片文件"> 写本会话工作目录下的图片（可写相对路径）；脚本里用 panel.file(路径) 拿到可用的地址。别的文件和网址都不行。
- 事件用 addEventListener 或内联 onclick 都行；脚本报错会提示给用户，你下次 read_panel 能看到。`;

export const TOOLS: ToolDef[] = [
  {
    name: 'open_panel',
    description: `用声明打开面板，界面由框架画。items 是一项一项过的清单；只有一件事就只放一项。一个对话最多 ${MAX_PANELS} 个面板；满了会收掉最早已提交的，都没提交就报错，这时先在对话里问用户关哪个。`,
    inputSchema: {
      type: 'object', required: ['id', 'title', 'about', 'items', 'submit'],
      properties: { id: PID, title: { type: 'string', description: '不超过 6 个字' }, about: ABOUT, items: { type: 'array', items: ITEM }, submit: { type: 'string', description: '提交按钮上的字' } },
    },
  },
  {
    name: 'update_panel',
    description: '就地改声明式面板，用户已选的内容保留。用户在你这一轮开始后动过的字段，set_value 不会覆盖（结果里会告诉你）。',
    inputSchema: {
      type: 'object', required: ['panel', 'ops'],
      properties: {
        panel: { type: 'string' },
        ops: {
          type: 'array',
          items: {
            type: 'object', required: ['op'],
            properties: {
              op: { enum: ['add_option', 'remove_option', 'set_value', 'set_field', 'add_item', 'remove_item', 'set_item_title'] },
              item: { type: 'string' }, field: { type: 'string', description: '该项只有一个字段时可省略' },
              option: { type: 'object', description: 'add_option：同 open_panel 里的 option' }, option_id: { type: 'string' },
              new_item: ITEM,
              value: { description: 'set_value：新值，table 只传要改的行 [{id, 列:值}]；set_field：要覆盖的字段属性，如 {"label":"…"}；set_item_title：新标题' },
            },
          },
        },
      },
    },
  },
  {
    name: 'open_html',
    description: HTML_GUIDE,
    inputSchema: {
      type: 'object', required: ['id', 'title', 'about', 'data', 'html', 'submit'],
      properties: {
        id: PID, title: { type: 'string', description: '不超过 6 个字' }, about: ABOUT, html: { type: 'string' },
        data: { type: 'object', description: '这一次特有的东西：文件名、初始值、候选项、文案。HTML 里一律从 panel.data 读，这样下次换一份 data 就能再用。没有就给 {}' },
        submit: { type: 'string' },
      },
    },
  },
  {
    name: 'update_html',
    description: '改自己写的 HTML 面板：edits 逐处替换源码（会重载，已存的内容保留），data / values 直接送进去不重载。',
    inputSchema: {
      type: 'object', required: ['panel'],
      properties: { panel: { type: 'string' }, edits: { type: 'array', items: EDIT }, data: { type: 'object', description: '只写要换的键' }, values: { type: 'object', description: '控件 name → 新值' } },
    },
  },
  {
    name: 'open_saved',
    description: '再用一次存过的面板（用户提交过的面板会自动存档）。HTML 的换 data 就行，要小改用 edits 逐处替换，别整个重写；声明式的传新的 items（省略则原样）。',
    inputSchema: {
      type: 'object', required: ['name', 'id'],
      properties: { name: { type: 'string' }, id: PID, title: { type: 'string' }, data: { type: 'object', description: '只写要换的键' }, edits: { type: 'array', items: EDIT }, items: { type: 'array', items: ITEM } },
    },
  },
  {
    name: 'read_saved',
    description: '不带 name：列出存过的面板。带 name：看那个面板的声明或源码，open_saved 前不确定数据格式时用。',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } } },
  },
  {
    name: 'read_panel',
    description: '读用户在各个面板里现在选到哪了。给 source 则返回那个面板的声明或源码。',
    inputSchema: { type: 'object', properties: { source: { type: 'string', description: '面板 id' } } },
  },
  {
    name: 'close_panel',
    description: '关掉一个面板。',
    inputSchema: { type: 'object', required: ['panel'], properties: { panel: { type: 'string' } } },
  },
];
export const TOOL_NAMES = TOOLS.map((t) => t.name);
