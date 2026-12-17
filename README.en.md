# agent-mini

Use the **Claude Code / Codex / pi** already on your computer from your phone. A minimal web page: session list → chat → one input line.

[中文](README.md)

- **Your real sessions.** It reads the CLIs' own session files, so you can continue a desktop session on your phone and the other way round.
- **Replies only.** Tool calls collapse into one "running this command" line.
- **See results inline.** Images, audio, video, live web page previews, md / csv cards.
- **Send while it runs.** Queue, send now, stop. Reconnects and retries never run a message twice.
- **Attach things.** Photos (HEIC is converted on the phone) and any file; you can hit send before the upload finishes.
- **Throwaway apps the agent builds (panels).** While the agent works it can open a panel beside the chat — choices, sliders, image picking, drag-to-order, tables, or raw HTML in a sandboxed iframe. You fiddle with it, the agent keeps working; nothing wakes it until you hit submit, which sends the result back as a message. A right-hand column on desktop, a corner button that flips the whole page on a phone; up to 3 per session. Claude and Codex only.
- **Three backends, one UI.** Whatever is installed shows up. A new backend is [one adapter file](docs/architecture.md#加一个后端).
- No runtime dependencies, no build step.

> Unofficial. Not affiliated with Anthropic, OpenAI or the authors of pi. It runs the CLIs you installed and logged in to, on your own account and usage.
> Early version. **The UI is Chinese-only for now**, and so are the docs under `docs/`.

## Getting started

You need Node ≥ 22.18 (24 recommended) and at least one logged-in CLI: [Claude Code](https://claude.com/claude-code), [Codex](https://github.com/openai/codex) or [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent).

```sh
git clone https://github.com/Chr0mium24/agent-mini
cd agent-mini
npm start
```

The terminal prints a link containing the access key; opening it logs you in. `npm run url` prints it again.

### From your phone

By default only this computer can connect. The easiest way out is [Tailscale](https://tailscale.com) on both devices:

```sh
tailscale serve --bg --https=443  http://127.0.0.1:3020
tailscale serve --bg --https=3443 http://127.0.0.1:3022
```

Then tell the page where the file service lives, in `~/.agent-mini/config.json`:

```json
{
  "publicUrls": [
    { "url": "https://<your-machine>.ts.net", "files": "https://<your-machine>.ts.net:3443" }
  ]
}
```

Restart, run `npm run url`, open the link on your phone and add it to the home screen.

You can also listen on a LAN address (`"host": "192.168.x.x"`), but that is plain HTTP: trusted networks only. All options are in [docs/architecture.md](docs/architecture.md#配置).

## Security

**Anyone who logs in can drive the agent on your computer, which means running commands on it.**

- Every entrance needs the key, localhost included. Writes check their origin, so other web pages cannot send requests for you.
- Put HTTPS in front before exposing it to the internet.
- Claude runs in `auto` permission mode and Codex may only write to the working directory by default. There is no "approve" button in the page; loosening this is a config change.
- Once logged in, non-hidden files under your home directory are readable (inline images and previews need that). Panel HTML runs in a sandboxed iframe (`allow-scripts` only, no network), and panels may only reference images inside the session's working directory.
- Share links need no login and contain the session's text, images and the documents linked in replies.

Please report vulnerabilities through [GitHub private reporting](https://github.com/Chr0mium24/agent-mini/security/advisories/new).

## Development

```sh
npm ci          # only typescript and @types/node
npm run check   # type check + web check + tests (fake CLIs, no usage)
```

Edits in `public/` apply on refresh; edits in `src/` need a restart. See [docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE). The bundled HEIC decoder, libheif, is LGPL: see [THIRD_PARTY.md](THIRD_PARTY.md).
