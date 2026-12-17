# 开机自启

把路径换成你自己的；`which node` 看 node 在哪。

## macOS（launchd）

`~/Library/LaunchAgents/local.agent-mini.plist`：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.agent-mini</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/me/agent-mini/src/main.ts</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/me/Library/Logs/agent-mini.log</string>
  <key>StandardErrorPath</key><string>/Users/me/Library/Logs/agent-mini.log</string>
</dict></plist>
```

```sh
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.agent-mini.plist
launchctl kickstart -k gui/$(id -u)/local.agent-mini   # 更新后重启
```

重启会中断正在跑的会话。日志里有登录链接，别把日志发给别人。

## Linux（systemd）

`~/.config/systemd/user/agent-mini.service`：

```ini
[Unit]
Description=agent-mini
After=network-online.target

[Service]
ExecStart=/usr/bin/node %h/agent-mini/src/main.ts
Restart=on-failure
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
```

```sh
systemctl --user enable --now agent-mini
loginctl enable-linger   # 没登录桌面也跑
```
