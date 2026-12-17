# agent-mini

在手机上用你电脑里的 **Claude Code / Codex / pi**。一个极简网页：会话列表 → 聊天 → 一行输入框。

[English](README.en.md)

- **就是你电脑上那些会话**：直接读 CLI 自己的会话文件，手机上能接着电脑上的聊，回到电脑也能接着手机上的聊。
- **只显示回复**：工具调用收成一行「在跑什么命令」，不刷屏。
- **回复里能直接看东西**：图片、音频、视频、网页预览、md / csv 文件卡片。
- **能边跑边发**：排队、立即发送、停止；断网重连、重发不会重复跑。
- **传东西**：照片（HEIC 在手机上转好再传）、任意文件；没传完也能先点发送。
- **只读分享**：把一个会话此刻的样子冻成静态页，发个链接，7 天后自动作废。
- **AI 的临时应用（面板）**：AI 干活时能在旁边开个面板——选项、滑块、看图挑、拖动排序、表格，或自己写的 HTML（跑在沙箱 iframe 里）。你在面板里选你的，它干它的；点了提交才算叫醒它，结果会作为一条消息发给它。电脑上是右侧一栏，手机上角落一个小按钮在对话和面板之间整页切换；一个会话最多 3 个。Claude 和 Codex 有，pi 没有。
- **三种后端一个界面**：装了什么就显示什么；接新的后端 = [写一个适配器](docs/architecture.md#加一个后端)。
- 没有运行依赖，不用编译。

> 非官方项目，与 Anthropic、OpenAI 及 pi 的作者没有关系。它只是调用你自己装好并登录的 CLI，用的是你自己的账号和额度。
> 早期版本。界面目前只有中文。

## 开始用

要有 Node ≥ 22.18（建议 24），以及至少一个已经登录的 CLI：[Claude Code](https://claude.com/claude-code)、[Codex](https://github.com/openai/codex)、[pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)。

```sh
git clone https://github.com/Chr0mium24/agent-mini
cd agent-mini
npm start
```

终端会打印一个带口令的链接，打开就登录了。忘了就 `npm run url`。

### 从手机上连

默认只有本机能连。最省事的办法是 [Tailscale](https://tailscale.com)：电脑和手机都装上，然后

```sh
tailscale serve --bg --https=443  http://127.0.0.1:3020
tailscale serve --bg --https=3443 http://127.0.0.1:3022
```

再写 `~/.agent-mini/config.json`，让网页知道文件服务在哪：

```json
{
  "publicUrls": [
    { "url": "https://<你的机器>.ts.net", "files": "https://<你的机器>.ts.net:3443" }
  ]
}
```

重启后用 `npm run url` 拿链接，在手机上打开，再「添加到主屏幕」。

也可以直接监听局域网地址（`"host": "192.168.x.x"`），但那是明文 HTTP，只在信得过的网络里用。全部配置见 [docs/architecture.md](docs/architecture.md#配置)。

### 开机自启

macOS 用 launchd，Linux 用 systemd，例子在 [docs/autostart.md](docs/autostart.md)。

## 安全

**登录进来的人能指挥你电脑上的 agent，等于能在你电脑上跑命令。** 所以：

- 所有入口都要口令，本机也一样；写操作检查来源，别的网页替你发不了请求。
- 放到公网上前面一定要有 HTTPS。
- Claude 默认用 `auto` 权限模式，Codex 默认只能写工作目录。网页上没有“批准”按钮，要放宽得自己改配置。
- 登录后能看 home 下面的非隐藏文件（回复里的图和网页预览靠它）。面板里的 HTML 跑在沙箱 iframe 里（只有 `allow-scripts`，连不了网）；面板只能引用本会话工作目录下的图片。
- 分享链接不用登录：会话里的文字、图片，以及回复里链接的文档都会在里面。

发现安全问题请走 [GitHub 私密报告](https://github.com/Chr0mium24/agent-mini/security/advisories/new)。

## 开发

```sh
npm ci          # 只有 typescript 和 @types/node
npm run check   # 类型检查 + 前端检查 + 测试（用假 CLI，不花额度）
```

改 `public/` 刷新就生效，改 `src/` 要重启。结构和接口见 [docs/architecture.md](docs/architecture.md)。

## 许可

[MIT](LICENSE)。自带的 HEIC 解码器 libheif 是 LGPL，见 [THIRD_PARTY.md](THIRD_PARTY.md)。
