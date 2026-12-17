# 架构

一个 Node 进程，没有运行依赖，不用编译：`src/*.ts` 由 Node（≥ 22.18）直接运行，`public/` 里是原生 ES 模块。

```
手机 / 电脑浏览器 ──HTTP + SSE──▶ src/（主体）──适配器接口──▶ claude / codex / pi 的 CLI 和会话文件
                └──另一个端口──▶ 本机文件（回复里嵌的图、音视频、网页预览）
```

原则：
- **会话文件归 CLI 管**，这里只读。网页里开的会话在电脑上照样能接着聊，反过来也行。
- **主体不认识任何一个后端的名字。** 差别写在适配器的 `caps` 里，页面照着显示按钮。
- 每条消息起一个 CLI 进程，跑完就退。

## 模块

| 文件 | 管什么 |
|---|---|
| `src/main.ts` | 读配置、建各模块、开监听、打印登录链接 |
| `src/config.ts` | 配置的类型、默认值、校验；数据目录 |
| `src/state.ts` | `state.json`：从网页新建的会话、各后端的额度、适配器的小本子、分享登记 |
| `src/auth.ts` | 登录口令、设备 cookie、Host / Origin 检查 |
| `src/http.ts` | 主端口的路由、静态文件和版本号 |
| `src/files.ts` | 文件端口：哪些本机文件能给、怎么给 |
| `src/media.ts` | 图片仓库、缩略图、HEIC 兜底、附件上传 |
| `src/sessions.ts` | 合并各适配器的会话列表，读一个会话 |
| `src/runs.ts` | 跑一轮：状态、排队、立即发送、停止、SSE 推送；起一轮前向面板要这一轮的 MCP 入口 |
| `src/panels/index.ts` | 面板：把 MCP、存盘、页面接口、SSE 接起来；同一会话的改动排队做 |
| `src/panels/mcp.ts` | 面板的 MCP 服务：只绑 127.0.0.1 的随机端口，发每轮一次性的口令 |
| `src/panels/schema.ts`、`src/panels/tools.ts` | 8 个面板工具的定义（给模型看）和实现（输入一律当不可信 JSON 检查） |
| `src/panels/fields.ts` | 声明式字段类型表：choice / slider / toggle / text / images / order / region / table |
| `src/panels/store.ts` | 面板存盘：`~/.agent-mini/panels/` |
| `src/panels/frame.ts`、`files.ts`、`prompt.ts`、`view.ts`、`types.ts` | HTML 面板的页面和 CSP、图片路径检查、追加给模型的说明、给页面的样子、数据形状 |
| `public/js/panel/*.js`、`public/css/panel*.css` | 面板的前端：store（状态和同步）、view（画和点）、frames + inframe（HTML 面板的 iframe 两头）、fields/（字段组件）、sandbox、submit、notes、theme |
| `src/share.ts` | 只读分享快照 |
| `src/doc.ts` | 把 md / txt / csv 排成一张静态页（文件预览和分享共用） |
| `src/adapters/types.ts` | **适配器接口** |
| `src/adapters/{claude,codex,pi}.ts` | 三个适配器 |
| `src/adapters/index.ts` | 登记表：加后端改这里 |
| `public/js/markdown.js` | Markdown 排版，**页面和服务器共用** |
| `public/js/*.js`、`public/css/*.css` | 页面 |

## 加一个后端

1. 照 `src/adapters/types.ts` 写 `src/adapters/<id>.ts`，导出 `CreateAdapter`。
2. 在 `src/adapters/index.ts` 登记。
3. 想要自己的配色，在 `public/css/themes.css` 加一段 `html[data-bk="<id>"]`；不加就用默认配色。图标在 `public/js/backends.js`，不加就用名字的首字母。

## 配置

数据目录默认 `~/.agent-mini`，用环境变量 `AGENT_MINI_HOME` 改。里面有 `config.json`（可以没有）、`auth.json`（口令和已登录设备，0600）、`state.json`、`img/`、`files/`、`share/`、`panels/`（每个会话的面板，见「面板」）。

```jsonc
{
  "host": "127.0.0.1",        // 监听地址；要从手机连就填这台机器的局域网 / tailnet 地址
  "port": 3020,
  "filePort": 3022,           // 默认 port + 2
  "tls": { "cert": "/path/cert.pem", "key": "/path/key.pem" },   // 可选；文件变了自动换新
  "listen": [                 // 可选：再多开几组监听，字段同上
    { "host": "127.0.0.1", "port": 3025, "filePort": 3026, "tls": { "cert": "…", "key": "…" } }
  ],
  "publicUrls": [             // 可选：前面有反代 / 隧道时，外面看到的地址。第一个用来拼分享链接
    { "url": "https://mini.example.com", "files": "https://mini.example.com:3443" }
  ],
  "allowIPs": [],             // 可选：只放行这些来源 IP。是额外的一道，不代替登录
  "name": "agent-mini",       // PWA 名字，多台电脑时好区分
  "cookie": "am_3020",        // 默认 am_<port>；同一个域名 / IP 上挂几份时要不同
  "shareDays": 7,
  "backends": {               // 可选。不写 = 装了什么就开什么，顺序 claude、codex、pi
    "claude": { "bin": "/path/claude", "permissionMode": "auto", "model": "…", "effort": "high" },
    "codex":  { "bin": "…", "home": "~/.codex", "sandbox": "workspace-write" },
    "pi":     { "enabled": false, "models": [["provider/id", "显示名"]] }
  }
}
```

`publicUrls` 里的 `files` 尽量和 `url` 用同一个域名、不同端口：cookie 不分端口，登录一次两边都能用。域名不同就要在两边各登录一次（`npm run url` 会把两条链接都打出来）。

## 登录

**所有入口都要登录，本机也不例外**：隧道和反代的请求看起来都来自 127.0.0.1，放行本机就等于放行外面。

- 第一次启动生成 144 位随机口令，打印 `http://<地址>/?k=<口令>`。打开一次换成 400 天的 HttpOnly cookie，每台设备一个，`auth.json` 里删掉那一项就立刻失效。`npm run url` 再打印一次。
- 不用登录就给的：`/login`、manifest 和图标（PWA 取它们时不带 cookie）、分享页 `/s/<token>/`。
- 写操作的 Origin 必须是自己；请求体只收 JSON；Host 只认 IP、localhost、单个词的主机名、`*.ts.net` 和 `publicUrls` 里写过的域名。

## 面板

「面板」是 AI 给用户开的临时小应用，和对话是两条线：AI 干活时用户可以在面板里接着选，不会吵醒 AI；用户点提交，或在对话里说话，AI 才被叫醒。只有 `caps.panels` 为真的后端（claude、codex、pi）有面板。面板跟着会话走，内存里按会话缓存（最多 40 个闲置的会被挤掉），磁盘在 `~/.agent-mini/panels/<后端>-<会话 id>/`。

### 一轮的数据流

1. `runs` 起一轮前向 `panels.begin(后端, 会话 id, cwd)` 要一个 `PanelRun`：MCP 服务（没起就起）发一个这一轮才有的口令，`url = http://127.0.0.1:<随机端口>/mcp/<口令>`。新会话还没有 id，等适配器报出 id 后由 `bind` 补上；这一轮结束（进程退出、启动失败、排队接上下一轮）调 `end()` 作废口令。MCP 服务起不来就当作这一轮没有面板，聊天照常。
2. `PanelAccess`（名字 `minipanel`、地址、工具名、中文使用说明）进 `RunRequest.panel`，适配器负责交给自己的 CLI：
   - Claude：`--mcp-config`（streamable HTTP）+ `--allowedTools mcp__minipanel__*`，说明接在 `--append-system-prompt` 后面。
   - Codex：`-c mcp_servers.minipanel.url=…`、`default_tools_approval_mode="approve"`，说明走 `developer_instructions`。
   - pi：pi 的 MCP 只从 `mcp.json` 读，临时挂一个要走扩展 API——每轮写一个一次性扩展文件用 `--extension` 带上（里面 `pi.registerMcpServer("minipanel", { url, exposure: "direct" })`，8 个工具直接声明给模型，不走 codemode），说明走 `--append-system-prompt`，跑完删掉文件。
3. AI 调工具（HTTP JSON-RPC：`initialize` / `tools/list` / `tools/call`）→ `tools.ts` 改这个会话的面板 → 写盘（所有写排一条队）→ 通过 `runs.emit` 往这个会话的 SSE 推 `panel` / `pclose`。
4. 页面打开会话时先 `GET /api/panel?id=` 拉全量快照，再由 SSE 的 `panel` / `pclose` / `pstatus` 增量跟上。用户在面板里的选择 `POST /api/panel/state`（只发动过的字段），服务器合并后广播 `pstatus` 给同一会话的其它设备；`from` 是页面自己的一次性标记，用来忽略自己那份回声。
5. 用户点提交：`POST /api/panel/submit` 把没存的改动并进去、标记「已提交」、把面板存档成模板（`panels/_saved/<名字>/`），返回要发的消息，再走 `runs.send`（正在跑就排队）发进会话；消息发不出去就把「已提交」撤回。消息是 `[面板 <id>「<标题>」：用户点了「<按钮>」提交，已存档为「<名字>」；用户当前停在「<项>」（<项 id>）]` 加换行，后面跟「结果：」和结果 JSON（太长截到 12000 字）。
6. 用户在对话里说话：前端在消息前加一行 `[面板 <id>「<标题>」：用户当前停在「<项>」（<项 id>）]`（这个会话有面板才带，`/` 开头的命令和纯图片不带）。聊天气泡里这种方括号附注藏起来，提交那种只画一行「已提交面板「…」」。格式在 `public/js/panel/notes.js`，前后端共用。

工具一共 8 个：`open_panel`、`update_panel`、`open_html`、`update_html`、`open_saved`、`read_saved`、`read_panel`、`close_panel`（定义在 `schema.ts`）。

### 规则和取舍

- **一个会话最多 3 个面板。** 满了：收掉最早已提交的那个；一个都没提交就报错，让 AI 先在对话里问用户关哪个，再用 `close_panel`。
- **页面上的 × 只是收起：** 手机回到对话；电脑右栏收起来，右上角角落按钮再展开（按会话记在本机 localStorage，不影响服务器上的面板和别的设备）。用户没有删除入口；删除只有 AI 的 `close_panel` 和满了自动收掉最早已提交的。
- **双线不打架：** AI 改面板时用户已选的内容保留；AI 用 `set_value` / `values` 想覆盖的字段，用户在这一轮开始后动过（`hands` 里记的时间晚于 `turnAt`）就不覆盖，并在工具结果里告诉 AI。用户动了任何东西、或者 AI 改了面板，「已提交」回到未提交。
- **字段类型保留 8 种：** `choice`、`slider`、`toggle`、`text`、`images`、`order`、`region`、`table`。演示项目里 `takes` / `curve` 两种是视频剪辑专用的，第一版去掉了。
- **HTML 面板不用 `srcdoc`：** `srcdoc` 的文档继承聊天页的 CSP（`script-src` 只认 nonce），AI 写的内联脚本和 `onclick` 会被拦。改成 `GET /api/panel/frame` 给的独立页面，自带严格 CSP 头，`src` 装进 `<iframe sandbox="allow-scripts">`（没有 `same-origin`），两边只靠 `postMessage` 说话（消息种类见 `public/js/panel/inframe.js` 顶部）。
- **存盘形状：** 每个面板两个文件：`<面板 id>.json`（规格，AI 写的，`rev` 每改一次加一）和 `<面板 id>.state.json`（状态，用户选的——分开存，用户每动一下只重写小的那个）；`index.json` 记 `cwd`、顺序、用户停在哪。`_saved/<名字>/` 是模板库（`panel.json` + `panel.html` + `data.json`，用户选的结果不进模板），结构一样的只记次数不重复存。读盘一律重新检查形状，坏的面板丢掉，不拖垮会话。
- 上限：声明 `items` 40、每项 `fields` 12、`options` 100、表格 `columns` 20 / `rows` 500、`region` 12 个框、HTML 200000 字、`data` 100000 字、页面存的 HTML 面板 `values` 序列化后 300000 字、面板里的图片 20 MB（转成 data 地址送进 iframe 的最多 8 MB）。

### 安全

- **MCP 服务**只绑 `127.0.0.1` 的随机端口；`Host` 必须是 `127.0.0.1:<端口>` 或 `localhost:<端口>`（防 DNS 重绑定），带 `Origin` 的请求（浏览器发的）一律 403；口令 24 字节随机，地址里带着，内存里只存 sha256；一轮结束就删，另有 6 小时兜底过期；不认识的口令一律同一个 404。
- **面板的页面接口都走主端口：** 要登录，写操作照旧过 Origin 检查。`GET /api/panel/frame` 要求 `Sec-Fetch-Dest` 是 `iframe`（直接打开不给），响应带 `Content-Security-Policy: sandbox allow-scripts; default-src 'none'; …`（连不了网、不能弹窗、不能提交表单，图片只收 `data:` / `blob:`）和 `Referrer-Policy: no-referrer`。`GET /api/panel/file` 和 `/api/fimg` 一样只给图片，另外要求落在**这个会话的工作目录**里、先过文件端口自己的规则（`files.resolve`），不开新口子。
- **存盘、提交、关面板每个会话一个令牌桶：** 突发 40 次，之后每 50ms 回 1 次，超了 429。
- 会话不存在或后端不支持面板：读接口回「没有」，写接口 404。
- 页面上报的 HTML 面板脚本错误只留在内存（截到 300 字），只通过 `read_panel` 给 AI，不写盘、不进分享。

### 给面板加一种字段类型

1. `src/panels/fields.ts`：在 `KINDS` 里加一条 `FieldKind`——`doc`（拼进工具说明给 AI 看）、`check`（校验声明）、`norm`（任何来源的值都先归一成标准形状）、`merge`（可选：新值怎么并到旧值上，像 table 按行 id 合并）、`brief`（给 AI 的结果里长什么样）、`files`（可选：声明里引用的本机文件，会被检查）。需要的话在 `types.ts` 的 `Field` 加字段、在 `MAX` 加数量上限。`KINDS` 的键就是工具 schema 里的 `type` 枚举，不用另外登记。
2. `public/js/panel/fields/<类型>.js`：写组件——`class extends Field`（`fields/base.js`），或者用 `registerField(type, make)` 登记一个工厂；`.cfg` 是声明、`_v` 是值、用户改了调 `this.commit(v)`；要图片就调 `extra.url(path)`。在 `fields/index.js` 里 `import` 一行，在 `public/index.html` 加一条 `modulepreload`（`npm run check` 会核对两边的对应关系）。
3. 测试：`test/panels/fields.test.ts` 加 `check` / `norm` / `brief` 的用例；`npm run check` 会顺带用 checkJs 过一遍页面脚本。

## 线上格式

### `GET /`
`index.html` 里的 `__BOOT__` 换成 JSON（已转义 `<`）：

```ts
{ build: string,            // 版本号 = public/ 所有文件的内容哈希前 10 位
  name: string,
  files: string | null,     // 文件服务的地址（如 "https://x:10901"）；null = 当前主机名 + filePort
  filePort: number,
  backends: BackendInfo[] } // 按切换顺序
BackendInfo = { id: string, name: string, caps: Capabilities, models: [id, label][], def: { model, effort } }
```
`__BUILD__` 换成版本号：静态文件都从 `/a/<build>/…` 取（等于 `public/…`，长期缓存），所以一次更新不会新旧混着用。`/a/` 下面版本号不对时也给当前文件，但不缓存。没有后端可用时 `backends` 是空数组，页面说明要装什么。

### 读
- `GET /api/build` → `{ b }`
- `GET /api/sessions` → `{ items, folders, backends, quota }`
  - `items[]`：`{ id, b, t 标题, g 组名, m 毫秒, c 文件夹, f? 组名不是文件夹时写在行尾的文件夹名, app? 1 = 适配器自己给的组, r? 1 在跑 | 2 别的程序在跑 }`，按 `m` 从新到旧
  - `folders[]`：`{ cwd, l }`；`quota`：`{ [后端 id]: Quota }`
- `GET /api/session?id=&end=` → `Transcript` 的字段，加 `{ id, b, ext?, running?, status?, sdet?, live?, tok?, queue? }`；`quota` 是这个后端的 `Quota | null`；`ext` = 别的程序正在写这个会话时文件的修改时间
- `GET /api/dirs?p=` → `{ p, up, dirs }` 或 `{ error }`
- `GET /api/quota?b=` → `{ quota: Quota | null }`（必要时主动问一次，每后端最多一分钟一次）
- `GET /api/img?s=&t=1`、`GET /api/fimg?p=`
- `GET /api/shares?id=` → `{ items: { t, at, exp, n, url }[] }`
- `GET /api/panel?id=` → `{ panels: PanelView[], cur }`（没有面板的会话是空的；不支持的会话也是空的）
  - `PanelView = { id, kind: 'decl' | 'html', title, about, submit, rev, items? | data?, state: { values, done, focus, sent }, filed?, err? }`；HTML 面板不带源码，iframe 自己去取
- `GET /api/panel/frame?id=&p=&v=` → HTML 面板的 iframe 文档（带 CSP 头和 `sandbox` 指令，见「面板 · 安全」）
- `GET /api/panel/file?id=&p=` → 面板里引用的图片（只给这个会话工作目录下的）

### 写（POST，JSON）
- `/api/send`：`{ id, cwd, b, text, images: sha1[], im: ImageRef[], model, effort, ultra, queue, cid }` → `{ id }`、`{ id, dup: true }`、`{ id, queued: true }` 或 `{ error }`
- `/api/stop` `{ id }`、`/api/now` `{ id }`、`/api/unqueue` `{ id, qid }` → `{ ok }`
- `/api/share` `{ id, tz }` → `{ t, at, exp, url }`；`/api/unshare` `{ t }` → `{ ok }`
- `/api/panel/state` `{ id, from?, cur?, panels: { <面板 id>: { v?, values?, done?, focus?, err? } } }` → `{ ok }`：只发动过的字段（声明式 `v` 是 `{ 项 id: { 字段 id: 值 } }`，HTML 的 `values` 是 `{ 控件 name: 值 }`）
- `/api/panel/submit` `{ id, panel, cid?, …同上 }` → `{ id, ok, text, name, cid }`（或 `{ id, queued: true, … }`、`{ id, dup: true, … }`）；`text` 是发给会话的那条消息
- `/api/panel/close` `{ id, panel }` → `{ ok }`
- `/api/upload`（请求体是图片）→ `{ s, w, h, conv? }`；`/api/file`（octet-stream，文件名在 `X-Name`，URI 编码）→ `{ p, name, size }`
- `/login` `{ k }` → `{ ok }`

### `GET /api/stream?id=`（SSE）
不带 `id` 只收全局事件。`k` 是类型：

| k | 其他字段 | 意思 |
|---|---|---|
| `run` | `s, d, live, tok, queue` | 刚连上，这个会话正在跑 |
| `idle` | | 刚连上，没在跑 |
| `s` | `t: StatusKey, d?` | 状态变了 |
| `d` | `t` | 新出的字（已带好段间空行） |
| `t` | `n` | 思考 token 累计 |
| `c` | `used, win, model` | 上下文用量 |
| `x` | `used?` | 上下文压缩完了 |
| `qu` | `q: {qid,cid,t,im}[]` | 排队的消息变了 |
| `next` | `err, pend: {t, im}` | 这一轮完了，排队的接着发出去了 |
| `end` | `err` | 跑完了 |
| `reload` | | 别的程序改了会话文件，重新读 |
| `panel` | `id, panel, added?, live?` | 面板新开或规格变了（`panel` 是 PanelView；`live` = HTML 面板只换了 data / values，不重载 iframe） |
| `pclose` | `id` | 面板关了 |
| `pstatus` | `id, from, v?, done?, focus?, values?, sent?, filed?` | 面板的状态变了：别的设备的存盘、AI 改的值、提交 / 撤回提交 |
| `q` | `b, q: Quota` | 全局：额度变了 |
| `l` | | 全局：列表变了 |

## 文件端口

单独一个端口就是单独一个源：预览的网页读不到聊天接口的响应，写请求也会被 Origin 检查拦下。同样要登录。只给 home 下面不含隐藏目录和 `~/Library` 的文件、`/tmp/claude-<uid>`，以及上传的附件；只给认识的类型。上传的网页和 SVG 放在沙箱里打开。
