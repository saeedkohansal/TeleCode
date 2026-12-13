# AGENTS.md

Orientation for coding agents working in this repository. This file is loaded by
OpenCode and similar tools.

## What this project is

A **single-workflow local Telegram ↔ OpenCode bridge**, shipped as a portable
Windows executable. One Node process polls a private Telegram chat, runs every
message through `opencode run --format json`, streams live progress back to the
chat, and posts the final answer. There is no MCP server, no webhook, no
serverless mode, and no database.

```
TeleCode.exe --native setup--> <exe folder>\TeleCode (.env + .state)
        |
        +--> src/standalone.js --> src/bridge.js --opencode run--> OpenCode
                                      |                           in workspace
Telegram chat <-- progress + final --+
```

## Rules that matter

- **Never print `BOT_TOKEN`.** Do not echo `.env`, and never return the token
  from a setup or web endpoint.
- **Only `USER_ID` is authorized.** Keep the check in `bridge.js`. The bridge
  only answers in that user's private chat, where Telegram's chat id and user id
  are the same number, so there is no separate `CHAT_ID`.
- **The app folder owns the data.** In the executable, `src/standalone.js` sets
  `TELEGRAM_APP_ROOT` to `<exe folder>\TeleCode`; that folder holds `.env`,
  `.state/` and uploads. Keep relative paths resolving against that root. The
  folder is created on the first real write (saving setup), not when the exe is
  launched, so cancelling setup leaves nothing behind; `--help`, `--version`
  and `--stop` never create it. A full reset deletes `.env` and `.state/`, then
  removes the folder only when nothing else remains inside it; never delete
  user files or a source checkout.
- **The executable never writes source code.** The SEA build carries the whole
  app inside `TeleCode.exe`; there is no source extraction, no embedded source
  asset and no `--extract` flag. The folder next to the exe is data only.
- **The exe setup is a native dialog.** `src/native-setup.js` runs a WinForms
  dialog through Windows PowerShell, passes the token via temporary JSON files
  (never the command line), and cleans them up on every exit path. It must never
  require a browser or an extra runtime.
- **The exe has no terminal window.** `scripts/build-exe.js` switches the PE
  subsystem to Windows GUI, and `src/control-panel.js` opens the native
  dashboard for every normal launch (the first-run setup dialog still comes
  first). The dashboard talks to the bridge through `.state/panel/*.json`;
  closing it hides to the tray, and `stop` shuts down gracefully. Keep new
  runtime actions behind `setPanelHandlers()` in `bridge.js`. The header logo
  comes from `LOGO_PNG_BASE64` (a 72 px render of `assets/TeleCode-logo.png`),
  written to `.state/panel/logo.png` before the window opens; never make the
  panel depend on files next to the exe.
- **Workspace changes never rewrite `.env`.** `/workspace <path>` updates the
  live `activeWorkspace`, the runner and the TUI sync, then persists the folder
  in `.state/workspace.json`; `.env` stays the initial fallback. Changing the
  workspace clears the linked session so the next message starts fresh there.
- **The pinned status message is best-effort.** Model, thinking and workspace are
  shown in one pinned message (`publishPinnedStatus`). Editing or pinning may
  fail (deleted message, missing permission); never fail a task because of it.
  Startup order is pinned card → short online notice → command menu, and
  inline buttons belong only to the menu message: do not attach `mainKeyboard`
  to the startup notice or the pinned card.
- **MCP status is read-only.** `/status` reads `GET /api/mcp` with the workspace
  as `location[directory]`; always pass that location, otherwise OpenCode
  answers for the home directory instead of the bridge workspace.
- **Runtime switches live in `.state/settings.json`.** `/approve` and `/agent`
  update the live runner and persist there; never write them into `.env`.
- **Answers are rendered as escaped Telegram HTML.** `renderAnswerHtml` turns
  fenced code, inline code, bold, headings and links into HTML that is safe by
  construction; `sendMessage` retries the original plain text if Telegram
  rejects the markup. Never use raw `parse_mode` on unescaped model output.
- **Attachments go through `opencode run --file`.** Saved uploads are carried on
  the task as `attachments`, so keep that list when queuing tasks. Warn (do not
  block) when the active model lacks the matching input capability.
- **`/diff` and the post-task summary are read-only.** They run `git status` and
  `git diff` inside the workspace with a timeout, and must never mutate the repo.
  `/export` writes a temporary Markdown file under `.state/exports/` and removes
  it after sending.
- **Browser setup is loopback-only.** `src/setup.js` binds to `127.0.0.1`, uses a
  random per-run key, and advances the Telegram update offset only after the
  user explicitly clicks Detect, so the handshake message is not replayed. The
  exe uses the native dialog instead; it never opens a setup web server.
- **No webhooks.** `ensureWebhookCleared()` runs on startup and in `doctor.js`;
  add it to any new long-running entry point.
- **Classify connection failures.** `src/connectivity.js` turns Telegram
  network/5xx failures and OpenCode spawn/connection failures into actionable
  text. Never show raw `fetch failed` in the chat or setup page. The poll loop
  logs one warning, backs off to at most 5 s, pauses new tasks while Telegram is
  unreachable, and announces the outage duration when polling recovers.
- **Only one bridge.** Call `state.acquireLock()` before polling and release it
  on shutdown. A stale lock from a dead pid is reclaimed automatically.
- **Atomic state.** Offset, queue, and session are written temp-file + rename.
  Keep it that way.
- **Progress edits are cosmetic.** Never fail a task because a Telegram edit
  failed.
- **stdout is not a log.** The bridge logs to stderr and `.state/bridge.log`.
  The file rotates to `.state/bridge.log.1` at 5 MB so long installs stay bounded.
- `.env` and `.state/` are gitignored. Never overwrite `.env`.

## Layout

| Path | Purpose |
|---|---|
| `src/standalone.js` | Portable launcher: data folder, native setup, panel opening, bridge import |
| `src/native-setup.js` | Native WinForms setup dialog and `.env` writer for the exe |
| `src/control-panel.js` | Native dashboard, tray icon, panel action bridge, relaunch helper |
| `src/setup.js` | Loopback setup wizard, Telegram validation/detection, `.env` writer |
| `src/browser.js` | Open a local URL in the default browser |
| `src/bridge.js` | Main loop: polling, commands, queue, files, progress, final answer |
| `src/opencode.js` | `opencode run` runner, NDJSON event parser, process-tree kill |
| `src/telegram.js` | Bot API client, file download/upload, webhook cleanup |
| `src/files.js` | Safe filenames, path guard, attachment parsing, prompt building |
| `src/sessions.js` | `opencode session list` + session message API helpers |
| `src/models.js` | Model catalog, `provider/model#variant` parsing, session model lookup, input modalities |
| `src/lifecycle.js` | Start/stop records, heartbeats, graceful stop requests |
| `src/sync.js` | Mirrors TUI session activity into Telegram and the web panel |
| `src/transcript.js` | Append-only conversation transcript |
| `src/web.js` | Web panel (state, transcript, media, clear-chat), transcript/media endpoints |
| `src/state.js` | Offset, queue, session, pid lock, pid file |
| `src/config.js` | `.env` loading and validation |
| `src/connectivity.js` | Human-readable Telegram/OpenCode connection failures |
| `src/format.js` | Message splitting, help and status text |
| `src/logger.js` | stderr + file logger |
| `scripts/doctor.js` | Setup diagnostics (bot, webhook, CLI, session) |
| `scripts/stop.js` | Terminate a source-run bridge by pid (integrated-terminal friendly) |
| `scripts/build-exe.js` | Bundle with esbuild, compile and brand the Node SEA executable |
| `scripts/icon.js` | Generate the multi-size TeleCode `.ico` |
| `test/` | Offline unit tests |

## Message flow

1. `getUpdates` returns a message.
2. A document/photo/voice/video is downloaded to `.state/uploads/`; its absolute path is added to the prompt.
3. If it starts with `/`, it is a command (`/new`, `/stop`, `/status`, `/session`, `/sessions`, `/send`, `/model`, `/models`, `/thinking`, `/web`, `/workspace`, `/agent`, `/approve`, `/queue`, `/diff`, `/export`, `/help`). Otherwise it is a prompt.
4. Prompts are appended to `.state/queue.json`, deduplicated by message id.
5. One task runs at a time. The prompt is written to OpenCode's stdin; NDJSON events update a single Telegram progress message.
6. The OpenCode session id is saved so follow-up messages keep context until `/new`.
7. The final `text` events are joined and sent to Telegram, split at 4096 chars.
8. Every user/assistant/bridge/system/file entry is appended to `.state/transcript.jsonl` with a `source` (`telegram`, `opencode-tui`, or `bridge`) and served by `src/web.js` if `TELEGRAM_WEB_PORT` is non-zero. The panel uses the source to color and label each bubble. A **Clear chat** button calls `POST /api/messages/clear`, which empties the transcript in memory and on disk; it must keep requiring POST plus the `x-requested-with: telecode` header so cross-site requests stay blocked.

## Portable executable

`npm run build:exe` bundles `src/standalone.js` with esbuild, compiles it with
Node's single-executable support (`node --build-sea`), then writes the generated
icon and TeleCode version metadata with `resedit`, and switches the PE
subsystem to Windows GUI so Explorer never opens a console. No source manifest
is embedded and nothing is extracted at runtime. The build needs Node 26
(`--build-sea`) and the dev dependencies; the resulting executable carries its
own runtime. It is intentionally not code-signed.

At runtime `src/standalone.js` uses `process.execPath` to find the `.exe` folder
and sets `TELEGRAM_APP_ROOT` to `<exe folder>\TeleCode`, falling back to
`%LOCALAPPDATA%\TeleCode` when the exe folder is read-only. That folder only
holds runtime data: `.env`, `.state/`, uploads and logs. If the configuration is
missing or invalid, the SEA build opens `src/native-setup.js` (PowerShell
WinForms): it validates the token with Telegram, detects the user id, checks
the workspace, consumes the latest update offset, and writes `.env`. Source runs
use the browser wizard in `src/setup.js` instead. After setup the launcher opens
`src/control-panel.js` and then imports `src/bridge.js`; do not import
`bridge.js` before setup has finished because it loads configuration on start.

`--help` and `--version` run before setup and must not create the data folder.
`--stop` writes `.state/stop.request` and waits up to 20 seconds, which makes a
background or hidden launch stoppable without a terminal attached to it.

## Session sync

Each Telegram conversation is a real OpenCode session (`ses_...`), visible in
`opencode session list`. `/sessions` lists every top-level session across all
OpenCode projects (read from `GET /api/session`), six per page, and
`/session <id>` links the bridge to an existing session, so Telegram messages
continue it. Linking a session — by button or command — also posts its last six
prompt/answer exchanges; that history is informational and the sync baseline is
still reset so nothing is replayed twice. Do not run a TUI turn and a Telegram
turn in the same session simultaneously.

`src/sync.js` polls the linked session through `opencode api get
/api/session/<id>/message` (default every 3 s) and forwards new TUI prompts and
completed assistant answers to Telegram and the transcript. It pauses while a
bridge task is running, then `catchUp()` moves the marker past the bridge's own
prompt/answer so nothing is delivered twice. History is never replayed on
startup or after `/session`. Disable with `TELEGRAM_SYNC_TUI=false`.

## Lifecycle notifications

`src/lifecycle.js` writes `.state/lifecycle.json` with `running`, `startedAt`,
`lastSeenAt`, `lastStoppedAt` and `stopReason`. The bridge heartbeats it every
30 s. On startup it reports `Back online after …` or `Previous run ended
unexpectedly`; on shutdown it sends `🔴 TeleCode offline (<reason>)`.

`npm run stop` writes `.state/stop.request`; the poll loop sees it, calls
`shutdown()` and sends the offline message before exiting. Only after a 15 s
grace period does `scripts/stop.js` force-kill the process tree. A power loss
cannot send anything while the machine is off, but the next startup reports the
gap from the heartbeat.

## Models and thinking

OpenCode encodes reasoning effort in the model reference as
`provider/model#variant`. `src/models.js` reads `/api/model` through the
OpenCode CLI, exposes each model's `variants`, cost and tool support, and
resolves the session's actual model through `/api/session/<id>`.

Models are **not** pinned in state. Before every task, `resolveLiveModel()` in
`bridge.js` consults the live catalog and session, then accepts the first valid
candidate: an explicit `/model` selection made in this process, the session's
model, `TELEGRAM_MODEL` from `.env` (ignored when absent from the catalog), or a
currently available free model. Missing models and invalid thinking levels are
dropped automatically; a provider `model unavailable` error also clears the
selection, re-resolves, and retries once. The runner passes the resolved
`--model provider/model#variant`, or omits `--model` when nothing is valid.
`/model`, `/models` and `/thinking` validate against the same catalog.

## File safety

`/send` resolves paths against `TELEGRAM_WORKSPACE`, rejects anything outside it,
and refuses `.env`, `.state/` and `.git/`. Uploads are capped at
`TELEGRAM_MAX_UPLOAD_MB`; sends at `TELEGRAM_MAX_SEND_MB`. The web panel previews
attachments through `/api/media`, which serves only direct children of
`.state/uploads/` whose extension is image/audio/video, refuses traversal and
documents, and supports HTTP ranges for audio/video seeking. Transcript entries
store `media: [{ name, mime, kind, size }]` alongside the plain `files` names.

Uploads keep the exact Telegram filename, including Unicode, spaces and emoji.
Only characters Windows cannot store (`<>:"/\|?*` and control characters) are
replaced, and reserved device names gain a leading `_`. A collision with a
*different* file adds ` (2)`, ` (3)`; re-sending the same bytes with the same
name reuses the existing file. Sends use `sendDocument` with the exact basename,
so photos keep their filename instead of being re-encoded as Telegram photos.

## Verification before handing work back

```powershell
npm test
npm run doctor
npm run build:exe
.\dist\TeleCode.exe --help
```

`npm run doctor` needs a reachable Telegram API and the OpenCode CLI; the unit
tests are fully offline. The executable build is deterministic apart from the
Node binary and should be smoke-tested with `--help` and a temporary app folder
after changes to the launcher or setup page.
