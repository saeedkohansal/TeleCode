<p align="center">
  <a href="https://github.com/saeedkohansal/TeleCode">
    <img src="assets/banner.png" alt="TeleCode — control OpenCode from Telegram on Windows" width="100%">
  </a>
</p>

<h1 align="center">TeleCode</h1>

<p align="center"><strong>Control OpenCode from Telegram. Code from anywhere.</strong></p>

<p align="center">
  <a href="https://github.com/saeedkohansal/TeleCode/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/saeedkohansal/TeleCode/ci.yml?style=flat-square&label=CI" alt="CI status"></a>
  <a href="https://github.com/saeedkohansal/TeleCode/actions/workflows/codeql.yml"><img src="https://img.shields.io/github/actions/workflow/status/saeedkohansal/TeleCode/codeql.yml?style=flat-square&label=CodeQL" alt="CodeQL status"></a>
  <a href="https://github.com/saeedkohansal/TeleCode/releases/latest"><img src="https://img.shields.io/github/v/release/saeedkohansal/TeleCode?style=flat-square&color=0ea5e9&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/saeedkohansal/TeleCode?style=flat-square&color=22c55e" alt="MIT License"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%3E%3D20.12-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 20.12 or newer"></a>
  <a href="https://www.microsoft.com/windows"><img src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D4?style=flat-square&logo=windows11&logoColor=white" alt="Windows 10 and 11"></a>
  <a href="https://opencode.ai"><img src="https://img.shields.io/badge/OpenCode-CLI-38bdf8?style=flat-square" alt="OpenCode CLI"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-ff69b4?style=flat-square" alt="Pull requests welcome"></a>
  <a href="https://github.com/saeedkohansal/TeleCode/stargazers"><img src="https://img.shields.io/github/stars/saeedkohansal/TeleCode?style=flat-square&color=f5c518" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> •
  <a href="#features">Features</a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#commands">Commands</a> •
  <a href="#configuration">Configuration</a> •
  <a href="docs/faq.md">FAQ</a> •
  <a href="https://saeedkohansal.github.io/TeleCode/">Website</a>
</p>

---

**TeleCode** is a portable **Telegram ↔ OpenCode bridge for Windows**. Send a message from your phone; TeleCode runs it with the [OpenCode](https://opencode.ai) CLI inside your real project workspace, streams live progress back to the chat, and posts the final answer. One process, one workflow, no webhook, no server, no database.

Use it as a **remote AI coding agent**: review code, fix bugs, run tests, explain architecture, generate files, or continue an OpenCode session from anywhere — using a private Telegram chat as the remote control.

```
Phone (Telegram)
      │  text, photos, documents, voice
      ▼
TeleCode ──getUpdates──► Telegram Bot API
      │
      │  opencode run --format json
      ▼
OpenCode CLI (your workspace, persistent session)
      │
      ├── live progress edits  ──► Telegram
      ├── final answer         ──► Telegram
      ├── transcript           ──► local web panel
      └── file tools           ──► Telegram
```

## Why TeleCode

- **Your phone becomes the terminal.** No SSH client, no port forwarding and no public IP. The bot polls Telegram over an outbound HTTPS connection.
- **A real OpenCode session.** Every Telegram conversation is a genuine `ses_...` session, visible in `opencode session list` and the OpenCode UI.
- **It works where your code lives.** TeleCode runs the CLI in the workspace you choose, with your local configuration, tools and MCP servers.
- **Built for unattended use.** Long tasks, image/voice/PDF input, auto-approve, queueing, graceful stop and automatic reconnect handling.
- **Portable by design.** One self-contained `TeleCode.exe` with an embedded Node.js runtime, a native Windows setup dialog and a native dashboard. No installer, no terminal window.
- **Local-first and private.** One authorized Telegram user, loopback web panel by default, and secrets that never leave `.env`.

## Features

| Area | What you get |
|---|---|
| **Remote control** | Any Telegram message is a prompt — no `/run` prefix. Only the configured `USER_ID` can use the bot. |
| **Live feedback** | A single progress message is edited while OpenCode thinks, calls tools and writes the answer. |
| **Persistent context** | The OpenCode session id is stored, so follow-ups continue the same conversation. `/new` starts fresh. |
| **Session linking** | `/sessions` lists sessions across all OpenCode projects; `/session <id>` links an existing one and shows its last six exchanges. |
| **Two-way TUI sync** | Prompts and answers typed in the OpenCode TUI are mirrored to Telegram and the web panel. |
| **Files both ways** | Send photos, documents, voice notes, audio or video. `/send <path>` pushes a workspace file back with its exact filename. |
| **Model control** | `/model`, `/models`, `/modelinfo` and `/thinking` use the live OpenCode catalog, including reasoning variants. |
| **Workspace switching** | `/workspace <path>` changes the live workspace without editing `.env` or restarting. |
| **Runtime switches** | `/approve on\|off` toggles auto-approve, `/agent build\|plan` switches agents, and `/queue` manages waiting messages. |
| **Changes at a glance** | A short `git status` / `git diff --stat` summary after each task; `/diff` shows the patch. |
| **Local web panel** | A loopback dashboard with the full Telegram ⇄ OpenCode transcript, live state, media previews and clear-chat. |
| **Reliable by default** | Atomic state writes, a single-bridge lock, graceful shutdown, rotate-on-size logs and classified connection failures. |
| **Safe rendering** | Answers are escaped and converted to Telegram HTML with a plain-text retry; raw model output is never trusted as markup. |

## Screenshots

<p align="center">
  <a href="assets/screenshots/dashboard.png"><img src="assets/screenshots/dashboard.png" width="360" alt="TeleCode dashboard: online, idle and ready for a task"></a>
  <a href="assets/screenshots/dashboard-working.png"><img src="assets/screenshots/dashboard-working.png" width="360" alt="TeleCode dashboard running a task with live activity and a queued message"></a>
</p>
<p align="center">
  <a href="assets/screenshots/setup.png"><img src="assets/screenshots/setup.png" width="360" alt="TeleCode native Windows setup dialog with bot token and user ID detection"></a>
  <a href="assets/screenshots/reset-confirm.png"><img src="assets/screenshots/reset-confirm.png" width="320" alt="TeleCode reset confirmation dialog"></a>
</p>
<p align="center">
  <a href="assets/screenshots/web-panel.png"><img src="assets/screenshots/web-panel.png" width="820" alt="TeleCode local web panel showing a live Telegram and OpenCode transcript"></a>
</p>

All screenshots use staged demo data. See [`assets/screenshots/README.md`](assets/screenshots/README.md) for details.

## Requirements

- **Windows 10 or 11 (x64)** for the portable executable
- [OpenCode](https://opencode.ai) installed (`opencode --version`). The free tier is enough: no account or sign-in is required.
- A bot created with [@BotFather](https://t.me/BotFather)
- **Node.js 20.12+** only when running or building from source

## Quick start

### Option 1 — Portable executable

1. Download the latest `TeleCode-*-win-x64.zip` from [**Releases**](https://github.com/saeedkohansal/TeleCode/releases/latest).
2. Extract it to a writable folder.
3. Double-click `TeleCode.exe`.
4. Paste your BotFather token and click **Detect from Telegram**.
5. Choose your OpenCode workspace, keep auto-approve enabled for remote use, and click **Save and start**.
6. Send any message to your bot.

The executable carries its own Node.js runtime. On first save it creates a `TeleCode` data folder next to itself; cancelling setup leaves nothing behind. See [Portable executable](#portable-executable) for details.

> **SmartScreen:** the binary is not code-signed. Choose **More info → Run anyway** only if you downloaded it from this repository or built it yourself.

### Option 2 — From source

```powershell
git clone https://github.com/saeedkohansal/TeleCode.git
cd TeleCode
npm install
npm start
```

`npm start` launches the browser setup wizard on first run. You can also configure manually:

```powershell
Copy-Item .env.example .env
# edit .env: BOT_TOKEN, USER_ID, TELEGRAM_WORKSPACE
npm run bridge
```

Run diagnostics at any time:

```powershell
npm run doctor
```

### First run

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its API token.
2. Open the bot in Telegram and send it any message (the setup needs a real private chat).
3. TeleCode detects your numeric user id and uses it for both authorization and the reply chat.
4. Pick the workspace folder where OpenCode should run.
5. Save. The bot posts a pinned status card, a short `🟢 TeleCode online.` notice and the command menu.

Only the configured user is authorized. The bot answers in that user's private chat, where Telegram uses the same number for the chat id and the user id.

## Usage

Send natural language — no command prefix:

```text
run the tests and fix the failures
explain how authentication works in this project
add a health endpoint, update the docs and commit it
review the last commit for security issues
```

Send a photo, PDF, voice note or video with an optional caption. TeleCode saves it under `.state/uploads/` with the original filename and passes the absolute path to OpenCode.

Send a workspace file back to Telegram:

```text
/send dist/report.pdf
/send "src/my notes.md"
```

### Portable executable

The portable build is a single GUI executable:

- Opening it shows the native dashboard. Closing the window hides it to the tray; the bridge keeps running.
- The tray menu can reopen the dashboard or stop TeleCode.
- Double-clicking the executable again focuses the existing dashboard instead of starting a second poller.
- The data folder (`.env`, `.state/`, uploads, logs, transcript) lives in `TeleCode\` next to the executable. Move both together.
- If the executable folder is read-only, the data folder falls back to `%LOCALAPPDATA%\TeleCode`.

```powershell
.\TeleCode.exe --setup     # re-run native setup (stop the bridge first)
.\TeleCode.exe --stop      # graceful shutdown
.\TeleCode.exe --version
.\TeleCode.exe --help
```

The dashboard can open the web panel, workspace, data folder and log; clear chat history or uploads; start a new session; change the bot token; restart; reset all data; or stop TeleCode gracefully. A full reset removes `.env` and `.state/`, and deletes the `TeleCode` folder when nothing else remains inside it.

## Commands

| Command | Effect |
|---|---|
| `/new` | Start a fresh OpenCode session |
| `/stop` | Kill the running task and clear the queue |
| `/status` | Show state, session, model, inputs, thinking, workspace, uptime and MCP servers |
| `/session` | Show the linked session |
| `/session <id>` | Link an existing OpenCode session |
| `/session auto` | Link the most recent session |
| `/sessions` | List sessions across projects, six per page |
| `/send <path>` | Send a workspace file to Telegram |
| `/model` | Show the active model and thinking level |
| `/models` | List every available model |
| `/modelinfo` | Show inputs, outputs, tools, context and variants |
| `/model provider/model` | Switch model for the next message |
| `/thinking` | Show the current and available thinking levels |
| `/thinking <level>` | Set thinking (`low`, `medium`, `high`, `max`, …) |
| `/workspace` | Show the active workspace |
| `/workspace <path>` | Switch workspace and start a fresh session there |
| `/agent` | Show switchable OpenCode agents |
| `/approve on\|off` | Toggle auto-approve at runtime |
| `/queue` | List waiting messages |
| `/queue remove <n>` | Remove one queued message |
| `/queue clear` | Empty the queue |
| `/diff` | Show changed files and diff stat |
| `/diff full` | Include the patch body |
| `/export` | Download the conversation as Markdown |
| `/web` | Show the local web panel URL |
| `/whoami` | Show your Telegram user id |
| `/help` | Show help |

The complete reference, including examples and behavior details, is in [`docs/commands.md`](docs/commands.md).

## Configuration

All settings live in `.env` inside the `TeleCode` data folder (or the project root for a source run). The setup wizard writes the core values; advanced keys can be added by hand and picked up on restart.

| Variable | Default | Purpose |
|---|---|---|
| `BOT_TOKEN` | — | BotFather API token |
| `USER_ID` | — | The only Telegram account allowed to use the bot |
| `TELEGRAM_WORKSPACE` | `.` | Directory OpenCode runs in |
| `TELEGRAM_OPENCODE_CMD` | `opencode` | OpenCode executable |
| `TELEGRAM_MODEL` | empty | Preferred `provider/model` or `provider/model#variant` |
| `TELEGRAM_AUTO_APPROVE` | `true` | Pass `--auto` to `opencode run` |
| `TELEGRAM_SYNC_TUI` | `true` | Mirror TUI activity into Telegram and the web panel |
| `TELEGRAM_WEB_HOST` | `127.0.0.1` | Web panel bind address |
| `TELEGRAM_WEB_PORT` | `8787` | Web panel port (`0` disables it) |
| `TELEGRAM_WEB_TOKEN` | empty | Required for a non-loopback web host |
| `TELEGRAM_MAX_UPLOAD_MB` | `20` | Telegram → bridge file limit |
| `TELEGRAM_MAX_SEND_MB` | `50` | Bridge → Telegram file limit |
| `TELEGRAM_TASK_TIMEOUT_MINUTES` | `60` | Hard limit per task |

The full table, defaults and LAN setup are in [`docs/configuration.md`](docs/configuration.md). Start from [`.env.example`](.env.example).

**Never commit `.env` or `.state/`.** They contain the bot token and private conversations.

## How it works

1. `src/standalone.js` resolves the data folder, runs setup when needed, opens the native dashboard and starts the bridge.
2. `src/bridge.js` polls `getUpdates`, authorizes `USER_ID`, handles commands and queues prompts.
3. `src/opencode.js` spawns `opencode run --format json`, writes the prompt to stdin, parses NDJSON events and streams tool/step updates.
4. The final `text` events are joined, safely rendered as Telegram HTML and split at 4096 characters.
5. The session id is saved to `.state/session.json` and reused with `--session` for the next prompt.
6. Every user, assistant, bridge and file event is appended to `.state/transcript.jsonl` and served by the local web panel.
7. Offset, queue, session and lock writes are atomic (temp file + rename), and a pid lock prevents two bridges from polling the same bot.

For a deeper look at the design, state files and failure handling, read [`docs/architecture.md`](docs/architecture.md).

### Session sync

Each Telegram conversation is a real OpenCode session. With `TELEGRAM_SYNC_TUI=true` (default), TeleCode also watches the linked session and mirrors new TUI prompts and completed answers to Telegram and the web panel. The sync pauses while the bridge runs its own task, then advances its marker past the bridge's own prompt and answer so nothing is delivered twice. History is not replayed on startup or after `/session`.

Do not run a TUI turn and a Telegram turn in the same session at the same moment.

### Web panel

```text
http://127.0.0.1:8787
```

The panel shows live state, queue size, session id, model, thinking level, uptime, activity and the complete transcript, with colored source labels for **Telegram** and **OpenCode TUI**. Images, audio and video previews are served read-only from `.state/uploads/`.

For LAN access, set `TELEGRAM_WEB_HOST=0.0.0.0` and a long random `TELEGRAM_WEB_TOKEN`, then open `http://<lan-ip>:8787/?token=<token>`. TeleCode refuses a non-loopback host without a token.

## Security

- **Single authorized user.** Every update is checked against `USER_ID` in `bridge.js`; other users are ignored.
- **Secrets stay local.** The bot token is never printed or logged. `.env`, `.state/` and logs are gitignored and never sent to Telegram.
- **Loopback first.** The web panel binds to `127.0.0.1` by default and requires a token when exposed beyond loopback. Its only mutating action requires a POST with a custom header.
- **Path guard.** `/send` resolves paths inside `TELEGRAM_WORKSPACE` and refuses `.env`, `.state/` and `.git/`.
- **Escaped rendering.** Model output is escaped before Telegram HTML conversion, with a plain-text fallback.
- **Auto-approve is explicit.** `--auto` lets OpenCode run tools unattended. Keep the bot private, review your OpenCode permissions and rotate the token if it leaks.
- **No webhooks.** Any inherited webhook is removed at startup, so Telegram delivers updates by long polling.

Please report vulnerabilities privately — see [`SECURITY.md`](SECURITY.md). Never paste a real bot token into an issue.

## Project structure

```text
TeleCode/
├── src/                     Bridge, setup, dashboard, Telegram, OpenCode, state
├── scripts/                 Build, doctor and stop utilities
├── test/                    Offline unit tests (Node test runner)
├── assets/                  Logo, banner, social preview and screenshots
├── docs/                    Architecture, commands, configuration, FAQ, help
├── licenses/                Third-party license texts
├── .github/                 CI, CodeQL, Dependabot, issue forms, PR template
├── .env.example             Every supported setting with defaults
├── package.json             Scripts and development dependencies
├── LICENSE                  MIT License
└── THIRD_PARTY_NOTICES.md   Node.js and build-tool notices
```

## Development

```powershell
npm install          # install esbuild and resedit
npm test             # 97 offline unit tests
npm run doctor       # live Telegram + OpenCode diagnostics
npm run build:exe    # dist\TeleCode.exe (Node 26 required)
npm start            # source launcher, browser setup on first run
```

The runtime has **no production dependencies** — only the Node.js standard library. `esbuild` and `resedit` are build-time tools.

Build notes:

- `npm run build:exe` bundles `src/standalone.js`, compiles it with Node's single-executable support, brands the icon and version metadata, and switches the PE subsystem to Windows GUI.
- Building the executable requires **Node.js 26** (`node --build-sea`).
- Output is intentionally not code-signed.
- The executable never writes source code to disk; only its `TeleCode` data folder is created.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full development and release workflow. Run `npm test` before opening a pull request.

Using an AI coding agent? Start with [`AGENTS.md`](AGENTS.md) — the project brief agents load automatically — and follow [Developing with AI agents](CONTRIBUTING.md#developing-with-ai-agents).

## Troubleshooting

| Symptom | Likely fix |
|---|---|
| Bot does not answer | Start the bridge, check `USER_ID`, run `npm run doctor`, then send `/whoami`. |
| `Another bridge is already running` | Stop the old dashboard/tray instance, or run `npm run stop` for a source run. |
| `409 Conflict` | An inherited webhook was active; the bridge clears it on startup. Rerun `npm run doctor` if it persists. |
| Setup cannot detect a message | Verify the token, send a fresh message to the bot, and stop any other process polling the same token. |
| `opencode` not found | Install the CLI or set `TELEGRAM_OPENCODE_CMD` to its full path. |
| Task hangs or waits for permission | Check `.state/bridge.log`; enable auto-approve or adjust your OpenCode permissions. |
| Web panel unreachable | Check `TELEGRAM_WEB_PORT`, the bind address and the firewall. |
| SmartScreen warning | Expected for an unsigned executable. Verify the source and the release checksum. |

The complete guide is in [`docs/troubleshooting.md`](docs/troubleshooting.md).

## FAQ

<details>
<summary><strong>Is TeleCode free?</strong></summary>
<p>Yes. TeleCode is open source under the MIT License, including commercial use. See <a href="LICENSE">LICENSE</a>.</p>
</details>

<details>
<summary><strong>Do I need a server, public IP or webhook?</strong></summary>
<p>No. TeleCode polls the Telegram Bot API from your own Windows machine over outbound HTTPS. There is no webhook, cloud service or database.</p>
</details>

<details>
<summary><strong>Which AI models can I use?</strong></summary>
<p>Every model available in your installed OpenCode catalog. TeleCode reads the live catalog before each task, validates the selected model and thinking variant, and falls back safely when a model disappears.</p>
</details>

<details>
<summary><strong>Can I share the bot with a team?</strong></summary>
<p>No, by design. Exactly one <code>USER_ID</code> is authorized, and the bridge only answers in that user's private chat. Run separate bots and data folders for separate users.</p>
</details>

<details>
<summary><strong>Does it work on macOS or Linux?</strong></summary>
<p>TeleCode targets Windows 10/11. The setup dialog, dashboard and process-tree shutdown use Windows APIs. The protocol and bridge logic are portable, but other platforms are not supported.</p>
</details>

<details>
<summary><strong>Can I use an existing OpenCode session?</strong></summary>
<p>Yes. Use <code>/sessions</code> to browse sessions or <code>/session &lt;id&gt;</code> to link one. TeleCode adopts the session's model and shows its last six prompt/answer exchanges. Avoid running a TUI turn in the same session at the exact same moment.</p>
</details>

<details>
<summary><strong>Is my bot token safe?</strong></summary>
<p>The token stays in <code>.env</code> on your machine. It is never logged, never returned by the setup page, and never sent to Telegram. Treat it like a password and rotate it with BotFather if it leaks.</p>
</details>

More questions and answers are in [`docs/faq.md`](docs/faq.md).

## Contributing

Contributions are welcome — bug reports, docs, tests and features. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) first.

- Use [GitHub Discussions](https://github.com/saeedkohansal/TeleCode/discussions) for questions and ideas.
- Use the issue templates for reproducible bugs and focused feature requests.
- Report security issues privately through [Security Advisories](https://github.com/saeedkohansal/TeleCode/security/advisories/new).

If TeleCode saves you time, a ⭐ helps other developers find it.

## License

**MIT License** © 2026 [Saeed Kohansal](https://github.com/saeedkohansal) — [gilgeekify programming](https://www.youtube.com/@gilgeekify).

You may use, copy, modify, merge, publish, distribute, sublicense and sell copies of the software, provided the copyright and permission notice are preserved. See [`LICENSE`](LICENSE).

The portable executable embeds the Node.js runtime. Its license and the build-tool notices are listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`licenses/`](licenses/). The TeleCode name, logo and artwork are original project assets covered by the same MIT License.

## Credits

- Built by **[Saeed Kohansal](https://github.com/saeedkohansal)** for **[gilgeekify programming](https://www.youtube.com/@gilgeekify)**.
- Powered by the **[OpenCode](https://opencode.ai)** CLI and the **[Telegram Bot API](https://core.telegram.org/bots/api)**.
- Portable runtime by **[Node.js](https://nodejs.org/)**; bundled with **[esbuild](https://esbuild.github.io/)** and branded with **[resedit](https://github.com/jet2jet/resedit-js)**.

TeleCode is an independent project and is not affiliated with or endorsed by Telegram, OpenCode or Node.js.
