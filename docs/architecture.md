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
| `src/runs.ts` | 跑一轮：状态、排队、立即发送、停止、SSE 推送 |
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

数据目录默认 `~/.agent-mini`，用环境变量 `AGENT_MINI_HOME` 改。里面有 `config.json`（可以没有）、`auth.json`（口令和已登录设备，0600）、`state.json`、`img/`、`files/`、`share/`。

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

### 写（POST，JSON）
- `/api/send`：`{ id, cwd, b, text, images: sha1[], im: ImageRef[], model, effort, ultra, queue, cid }` → `{ id }`、`{ id, dup: true }`、`{ id, queued: true }` 或 `{ error }`
- `/api/stop` `{ id }`、`/api/now` `{ id }`、`/api/unqueue` `{ id, qid }` → `{ ok }`
- `/api/share` `{ id, tz }` → `{ t, at, exp, url }`；`/api/unshare` `{ t }` → `{ ok }`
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
| `q` | `b, q: Quota` | 全局：额度变了 |
| `l` | | 全局：列表变了 |

## 文件端口

单独一个端口就是单独一个源：预览的网页读不到聊天接口的响应，写请求也会被 Origin 检查拦下。同样要登录。只给 home 下面不含隐藏目录和 `~/Library` 的文件、`/tmp/claude-<uid>`，以及上传的附件；只给认识的类型。上传的网页和 SVG 放在沙箱里打开。
