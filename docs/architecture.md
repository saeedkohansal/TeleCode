# Architecture

TeleCode is a single Node.js process that connects two systems:

1. the **Telegram Bot API**, polled over outbound HTTPS;
2. the **OpenCode CLI**, spawned as a child process in the selected workspace.

There is no webhook, database, cloud service or background worker. The process
owns the queue, the OpenCode session link, the local web panel and the native
dashboard.

## High-level flow

```text
                    ┌──────────────────────────────┐
                    │        Telegram Bot API      │
                    └──────────────┬───────────────┘
                         getUpdates│sendMessage / editMessageText
                                   │
┌──────────────────────────────────▼──────────────────────────────────┐
│ src/bridge.js                                                       │
│  • authorize USER_ID          • command router                      │
│  • queue + one task at a time • progress message                    │
│  • attachments + files        • transcript + lifecycle              │
└───────┬───────────────────────────────────────────────┬─────────────┘
        │ spawn(opencode run --format json)             │ HTTP loopback
        ▼                                               ▼
┌──────────────────────────┐                  ┌───────────────────────┐
│ OpenCode CLI             │                  │ src/web.js            │
│  • real ses_... session  │                  │  /api/state           │
│  • workspace tools       │                  │  /api/messages        │
│  • MCP servers           │                  │  /api/media           │
│  • model catalog         │                  │  clear chat (POST)    │
└──────────────────────────┘                  └───────────────────────┘
```

## Components

| Module | Responsibility |
|---|---|
| `src/standalone.js` | Portable launcher: resolves the data folder, runs setup when needed, opens the dashboard, imports the bridge. |
| `src/native-setup.js` | WinForms setup dialog for the executable. Validates the token, detects the user id, writes `.env`, consumes the handshake update. |
| `src/setup.js` | Loopback browser wizard for source runs. Random per-run key, explicit Detect step, no token returned to the browser. |
| `src/control-panel.js` | Native dashboard and tray icon. Communicates with the bridge through `.state/panel/*.json`. |
| `src/bridge.js` | Main loop: polling, authorization, commands, queue, files, progress, final answer, lifecycle and shutdown. |
| `src/opencode.js` | Spawns `opencode run --format json`, writes the prompt to stdin, parses NDJSON, kills the process tree on stop. |
| `src/telegram.js` | Bot API client: messages, edits, files, commands, webhook cleanup. |
| `src/models.js` | Model catalog, `provider/model#variant` parsing, input modalities, live resolution. |
| `src/sessions.js` | `opencode session` and session message API helpers for `/sessions` and `/session`. |
| `src/sync.js` | Mirrors TUI prompts and completed answers into Telegram and the transcript. |
| `src/web.js` | Local web panel, JSON endpoints, transcript, media previews, clear-chat. |
| `src/files.js` | Safe filenames, path guard, attachment parsing, prompt building. |
| `src/state.js` | Atomic offset, queue, session, settings, outbox, task and pid lock persistence. |
| `src/lifecycle.js` | Start/stop records, heartbeat, downtime and unclean-shutdown detection. |
| `src/transcript.js` | Bounded in-memory transcript mirrored to an append-only JSONL file. |
| `src/connectivity.js` | Human-readable Telegram and OpenCode connection failures. |
| `src/config.js` | `.env` loading, validation and path resolution. |
| `src/format.js` | Message splitting, help/status text, safe Telegram HTML rendering. |
| `src/logger.js` | stderr + rotating `.state/bridge.log`. |

## Message lifecycle

1. `getUpdates` returns one or more updates. TeleCode advances the persisted
   offset only after processing them.
2. A non-authorized user is ignored.
3. A message starting with `/` goes to the command router.
4. Any other message becomes a task:
   - attachments are downloaded to `.state/uploads/` and kept on the task;
   - the task is appended to `.state/queue.json`, deduplicated by message id;
   - one task runs at a time.
5. The prompt is written to the OpenCode child process through **stdin**, so
   quotes, newlines and non-ASCII text need no shell escaping.
6. NDJSON events update a single Telegram progress message at a throttled
   interval. Progress edits are cosmetic and never fail a task.
7. Final `text` events are joined, rendered as escaped Telegram HTML, split at
   4096 characters and sent.
8. The session id is persisted and reused with `--session` on the next task.
9. A short `git status` / `git diff --stat` summary may follow the answer.
10. The transcript entry is written for the web panel.

## State files

| File | Purpose | Write strategy |
|---|---|---|
| `telegram-offset.json` | Last processed update id | Atomic temp + rename |
| `queue.json` | Pending tasks and attachments | Atomic temp + rename |
| `session.json` | Linked session and selected model | Atomic temp + rename |
| `settings.json` | `/approve` and `/agent` runtime switches | Atomic temp + rename |
| `workspace.json` | Workspace override | Atomic temp + rename |
| `pinned-status.json` | Pinned status message id | Atomic temp + rename |
| `outbox.json` | Replies awaiting a Telegram retry | Atomic temp + rename, bounded |
| `current-task.json` | In-flight task for crash recovery | Atomic temp + rename |
| `lifecycle.json` | Start, heartbeat and stop times | Atomic temp + rename |
| `sync.json` | TUI sync baseline | Atomic temp + rename |
| `bridge.lock` | Single-bridge lock with pid and start time | Written on start, removed on exit |
| `bridge.pid` | Pid metadata for `npm run stop` | Atomic temp + rename |
| `stop.request` | Graceful shutdown request | Created by `--stop` / `npm run stop` |
| `transcript.jsonl` | Conversation transcript | Append-only, bounded, rotated |
| `bridge.log` | Diagnostic log | Append-only, rotates at 5 MB to `.1` |

A stale lock from a dead pid is reclaimed automatically. Two live bridges cannot
poll the same bot.

## Failure handling

- **Telegram unreachable:** one clear warning, exponential backoff to at most
  5 seconds, no new tasks, and a recovery notice with the outage duration.
- **OpenCode cannot spawn:** an actionable message names the command, connection
  or workspace to check. Raw `fetch failed` text is never shown in chat.
- **Provider model unavailable:** clear the model selection, re-resolve the live
  catalog and retry once.
- **Telegram markup rejected:** retry the same answer as plain text.
- **Progress edit fails:** ignore it; the final answer is unaffected.
- **Process killed:** the next startup reports downtime from the last heartbeat
  and offers the interrupted task state.
- **Task timeout:** the process tree is terminated at
  `TELEGRAM_TASK_TIMEOUT_MINUTES` (default 60).

## Session sync

`src/sync.js` polls the linked session through the OpenCode message API
(`/api/session/<id>/message`, default every 3 seconds).

- The first tick baselines existing messages; history is never replayed.
- New user prompts are forwarded as `💬 From OpenCode: ...`.
- A completed assistant answer is forwarded once.
- While the bridge runs its own task, the watcher pauses.
- When the task finishes, the marker advances past the bridge's own prompt and
  answer, so nothing is delivered twice.
- A failed forward keeps the earlier marker, so messages are retried rather than
  lost.

Do not run a TUI turn and a Telegram turn in the same session simultaneously.

## Web panel

The panel is served by `src/web.js` on loopback by default.

| Endpoint | Method | Purpose |
|---|---|---|
| `/` | GET | HTML panel |
| `/api/state` | GET | Live bridge state |
| `/api/messages` | GET | Transcript entries |
| `/api/messages/clear` | POST | Clear transcript; requires `x-requested-with: telecode` |
| `/api/media` | GET | Images, audio and video from `.state/uploads/` only |
| `/api/logos/...` | GET | Embedded dashboard assets |

`/api/media` serves only direct children of `.state/uploads/` with an
image/audio/video extension, refuses traversal and documents, and supports HTTP
ranges for audio/video seeking.

## Portable executable

`npm run build:exe`:

1. bundles `src/standalone.js` with esbuild (`platform: node`, ESM);
2. embeds the version constant;
3. compiles the bundle with `node --build-sea`;
4. writes the multi-size icon and TeleCode version metadata with `resedit`;
5. switches the PE subsystem to Windows GUI, so Explorer opens no console;
6. copies `LICENSE`, `THIRD_PARTY_NOTICES.md` and the Node license into `dist/`.

The executable does not extract source code. At runtime `process.execPath`
locates the folder next to the `.exe` and uses `<exe folder>\TeleCode` for data,
falling back to `%LOCALAPPDATA%\TeleCode` when that folder is read-only.

Building requires Node.js 26. Running the source requires Node.js 20.12+.

## Security boundaries

- Only `USER_ID` is authorized; the private chat id equals the user id.
- The bot token is never logged, printed or returned to a browser.
- Setup binds to `127.0.0.1` with a random per-run key for source runs.
- The executable setup is a local WinForms dialog; no setup port is opened.
- `/send` cannot read outside `TELEGRAM_WORKSPACE`, and refuses `.env`,
  `.state/` and `.git/`.
- The web panel is read-only except for clear-chat, which needs POST plus a
  custom header.
- A non-loopback web host requires `TELEGRAM_WEB_TOKEN`.
- Model output is escaped before Telegram HTML conversion.

## Design decisions

- **One process.** Easier to install, reason about and stop than a webhook
  service. No inbound ports are required.
- **One workflow.** Every message is a prompt; commands are an explicit prefix.
- **Real sessions.** Using OpenCode's own sessions means the TUI, CLI and
  Telegram share one source of truth.
- **State on disk.** JSON files with atomic writes survive restarts without a
  database dependency.
- **No production dependencies.** The runtime uses only the Node.js standard
  library; the supply chain is limited to build tools.
- **Fail visibly but keep running.** Connection issues are explained in chat,
  while cosmetic failures (progress edits, pinning) are ignored.
