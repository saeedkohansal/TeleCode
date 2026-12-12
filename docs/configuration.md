# Configuration

TeleCode reads its configuration from `.env` in the app data folder:

| Run type | `.env` location |
|---|---|
| Portable executable | `TeleCode\.env` next to `TeleCode.exe` |
| Source run | Project root |

The setup wizard writes the core values (`BOT_TOKEN`, `USER_ID`,
`TELEGRAM_WORKSPACE`, auto-approve and web panel settings). Add advanced keys by
hand and restart the bridge.

Real environment variables take precedence over `.env`, which is useful for
containers, CI and temporary overrides.

Start from [`.env.example`](../.env.example). Never commit `.env` or `.state/`.

## Core settings

| Variable | Default | Description |
|---|---|---|
| `BOT_TOKEN` | — | BotFather API token. Required. |
| `USER_ID` | — | The only numeric Telegram user id allowed to use the bot. Required. |
| `TELEGRAM_WORKSPACE` | `.` | Folder where OpenCode runs. Relative paths resolve against the app root. |
| `TELEGRAM_OPENCODE_CMD` | `opencode` | OpenCode executable name or absolute path. |
| `TELEGRAM_MODEL` | empty | Preferred model as `provider/model` or `provider/model#variant`. Validated against the live catalog. |
| `TELEGRAM_AUTO_APPROVE` | `true` | Pass `--auto` to `opencode run`. Required for unattended use. |
| `TELEGRAM_SESSION_ID` | empty | Pin the bridge to an existing `ses_...` session. |
| `TELEGRAM_STATE_DIR` | `.state` | Runtime state folder. |
| `TELEGRAM_API_BASE` | `https://api.telegram.org` | Telegram Bot API base URL. Change only for a compatible proxy. |

## Telegram and task tuning

| Variable | Default | Description |
|---|---|---|
| `TELEGRAM_POLL_INTERVAL_MS` | `1000` | Delay between `getUpdates` calls. |
| `TELEGRAM_PROGRESS_INTERVAL_MS` | `2500` | How often the live progress message is edited. |
| `TELEGRAM_TASK_TIMEOUT_MINUTES` | `60` | Hard limit per task. |
| `TELEGRAM_LOG_LEVEL` | `info` | Log verbosity: `debug`, `info`, `warn`, `error`. |
| `TELEGRAM_MAX_UPLOAD_MB` | `20` | Telegram → bridge file limit. |
| `TELEGRAM_MAX_SEND_MB` | `50` | Bridge → Telegram file limit. |

Telegram's Bot API caps bot downloads at 20 MB. Raise
`TELEGRAM_MAX_UPLOAD_MB` only when your bot setup supports larger files.
Telegram also caps chat uploads at 50 MB for most bots.

## Session sync

| Variable | Default | Description |
|---|---|---|
| `TELEGRAM_SYNC_TUI` | `true` | Mirror prompts and answers from the linked TUI session into Telegram and the web panel. |
| `TELEGRAM_SYNC_INTERVAL_MS` | `3000` | How often the linked session is checked. |

Set `TELEGRAM_SYNC_TUI=false` if you only want one-way Telegram → OpenCode
control.

The sync pauses while a bridge task is running, then advances its marker past the
bridge's own prompt and answer. History is never replayed on startup or after
`/session`.

## Web panel

| Variable | Default | Description |
|---|---|---|
| `TELEGRAM_WEB_HOST` | `127.0.0.1` | Bind address. |
| `TELEGRAM_WEB_PORT` | `8787` | Port. `0` disables the panel. |
| `TELEGRAM_WEB_TOKEN` | empty | Required when the host is not loopback. |

Loopback URL:

```text
http://127.0.0.1:8787
```

LAN access:

```dotenv
TELEGRAM_WEB_HOST=0.0.0.0
TELEGRAM_WEB_TOKEN=replace-with-a-long-random-token
```

```text
http://<your-lan-ip>:8787/?token=replace-with-a-long-random-token
```

The bridge refuses a non-loopback host without a token. The transcript contains
everything you send, so use a long random value and a trusted network. The only
mutating action, **Clear chat**, requires a POST with the
`x-requested-with: telecode` header.

## Auto-approve

`TELEGRAM_AUTO_APPROVE=true` is the default and is required for unattended use:
OpenCode cannot ask you locally while a task runs from Telegram. Tools that would
prompt are auto-approved unless your OpenCode config explicitly denies them.

Toggle it at runtime with `/approve on` and `/approve off`. The choice is stored
in `.state/settings.json` and overrides the initial value after a restart.

Auto-approve is powerful. Keep the bot private, authorize only your own user id,
and review the permissions in your OpenCode configuration.

## Models and thinking

`TELEGRAM_MODEL` is a preference, not a hard pin. Before every task, TeleCode
resolves the live model catalog and the linked session, then accepts the first
valid candidate:

1. an explicit `/model` selection made in this process
2. the session's current model
3. `TELEGRAM_MODEL` when it still exists in the catalog
4. a currently available free model

A missing model or invalid thinking level is dropped automatically. A provider
`model unavailable` error clears the selection, re-resolves and retries once.

Prefer choosing models from the chat with `/model` and `/thinking`; those
commands validate against the same live catalog.

## Workspace

`TELEGRAM_WORKSPACE` is the initial workspace. `/workspace <path>` changes the
live workspace, persists it in `.state/workspace.json`, and clears the linked
session so the next message starts fresh in the new folder.

Changing the workspace never rewrites `.env`. Delete
`.state/workspace.json` to fall back to `TELEGRAM_WORKSPACE`.

## State and data

| Path | Contents |
|---|---|
| `.env` | Secrets and configuration. Never commit or share. |
| `.state/telegram-offset.json` | Last processed Telegram update id. |
| `.state/queue.json` | Pending prompts and their attachments. |
| `.state/session.json` | Linked OpenCode session and selected model. |
| `.state/settings.json` | Runtime switches (`/approve`, `/agent`). |
| `.state/workspace.json` | Workspace override. |
| `.state/sync.json` | TUI → Telegram sync baseline. |
| `.state/pinned-status.json` | Pinned status card id. |
| `.state/lifecycle.json` | Start, heartbeat, stop and downtime records. |
| `.state/transcript.jsonl` | Append-only conversation transcript. |
| `.state/outbox.json` | Replies waiting for a Telegram retry. |
| `.state/current-task.json` | The task currently executing (for crash recovery). |
| `.state/uploads/` | Incoming Telegram files. |
| `.state/exports/` | Temporary `/export` files. |
| `.state/panel/` | Status, request, reply and logo files for the native dashboard. |
| `.state/bridge.log` | Rotating log (5 MB, one backup). |
| `.state/bridge.pid` | Pid and single-bridge metadata. |
| `.state/bridge.lock` | Single-bridge lock. |
| `.state/stop.request` | Graceful shutdown request. |

Offset, queue, session and lock writes use a temporary file plus rename. A stale
lock from a dead pid is reclaimed automatically.

## Reset

- **Portable app:** use **Reset all data** in the dashboard. It deletes `.env`
  and `.state/`, then removes the `TeleCode` folder when nothing else remains.
- **Source run:** delete `.env` and `.state/` manually, then run `npm start` to
  start the wizard again.

Stop the bridge before resetting.
