# Command reference

TeleCode treats every plain message as a prompt. Commands start with `/` and are
handled by the bridge instead of being sent to OpenCode.

Only the Telegram account configured as `USER_ID` can use these commands. The
bot replies in that user's private chat.

## Session and context

| Command | Description |
|---|---|
| `/new` | Start a fresh OpenCode session. The next prompt creates a new `ses_...` id. |
| `/session` | Show the linked session id, model and thinking level. |
| `/session <id>` | Link the bridge to an existing OpenCode session and adopt its model. |
| `/session auto` | Link the most recent top-level session. |
| `/sessions` | List every top-level session across OpenCode projects, six per page. |
| `/status` | Show idle/working state, queue size, session id, model, input modalities, thinking level, workspace, uptime, MCP servers and web URL. |
| `/whoami` | Show your numeric Telegram user id. |

Linking a session posts its last six prompt/answer exchanges for context. History
is informational only; the live sync marker is reset so nothing is replayed
twice.

Do not run a TUI turn and a Telegram turn in the same session at the same
moment.

## Files

| Command | Description |
|---|---|
| `/send <path>` | Send a file from the workspace to Telegram with its exact filename. |
| `/send "<path with spaces>"` | Quote paths that contain spaces. |

Rules:

- The path must resolve inside `TELEGRAM_WORKSPACE`.
- `.env`, `.state/` and `.git/` are refused.
- Files are capped by `TELEGRAM_MAX_SEND_MB` (default 50 MB).
- Photos are sent as documents so the filename and bytes are preserved.

Incoming files are downloaded to `.state/uploads/` with the original filename
and passed to OpenCode with `--file`. Uploads are capped by
`TELEGRAM_MAX_UPLOAD_MB` (default 20 MB).

## Model and thinking

OpenCode calls a reasoning level a **variant** and accepts it as
`provider/model#variant`. TeleCode exposes that as the model's thinking level.

| Command | Description |
|---|---|
| `/model` | Show the exact active model name, id, input types and thinking level. |
| `/models` | List every model available in the installed OpenCode catalog. |
| `/modelinfo` | Show the active model's inputs, outputs, tool support, context and variants. |
| `/model provider/model` | Switch the model for the next message in the same session. |
| `/model provider/model#variant` | Switch model and thinking level together. |
| `/thinking` | Show the current level and the levels this model supports. |
| `/thinking <level>` | Set a level such as `low`, `medium`, `high`, `max`, `none` or `minimal`. |
| `/thinking default` | Reset to the model's default. |

Model selection is validated against the live catalog before every task. If a
saved model disappears, TeleCode drops it and falls back to the session model,
`TELEGRAM_MODEL`, or a currently available free model. Unavailable models and
invalid thinking levels never break a task.

Examples:

```text
/model opencode/big-pickle
/model opencode/deepseek-v4.1-flash-free#high
/thinking max
/thinking default
```

## Workspace

| Command | Description |
|---|---|
| `/workspace` | Show the active OpenCode workspace and where it is configured. |
| `/workspace <path>` | Switch the workspace. The next message starts a fresh session there. |

Workspace changes update the live runner and TUI sync immediately, then persist
in `.state/workspace.json`. Your `.env` is never rewritten.

## Runtime control

| Command | Description |
|---|---|
| `/approve` | Show whether auto-approve is on. |
| `/approve on` | Auto-approve permissions that are not explicitly denied. |
| `/approve off` | Let OpenCode ask locally instead. Not useful for unattended remote use. |
| `/agent` | Show the switchable OpenCode agents with buttons. |
| `/agent build` | Switch to the build agent. |
| `/agent plan` | Switch to the read-only planning agent. |
| `/stop` | Kill the running OpenCode process tree and clear the queue. |

`/approve` and `/agent` update the live runner and persist in
`.state/settings.json`. They survive restarts and never modify `.env`.

## Queue

Messages sent while a task is running are queued and executed in order.

| Command | Description |
|---|---|
| `/queue` | List waiting messages. |
| `/queue remove <n>` | Remove one queued message by position. |
| `/queue clear` | Empty the queue. |

Queued tasks keep their attachments, so an uploaded file is still available when
the task starts.

## Repository insight

| Command | Description |
|---|---|
| `/diff` | Show changed files and `git diff --stat` for the workspace. |
| `/diff full` | Include the patch body, truncated to a safe size. |
| `/export` | Send the whole conversation as a Markdown document. |

`/diff` and the post-task summary are read-only. `/export` writes a temporary
file under `.state/exports/` and removes it after sending.

## Web panel

| Command | Description |
|---|---|
| `/web` | Show the local web panel URL. |

The panel binds to `127.0.0.1:8787` by default. See
[Configuration](configuration.md#web-panel) for LAN access.

## Help

| Command | Description |
|---|---|
| `/help` | Show the in-chat command menu and tips. |

## Examples

```text
fix the failing test in src/parser.js and explain the root cause
review the last commit for security problems
create a README section for the new flag and commit it
summarize the attached PDF and list the action items
/diff
/send dist/report.pdf
```

Long answers are split at Telegram's 4096-character limit. Fenced code blocks,
inline code, bold text, headings and links are rendered as safe Telegram HTML,
with an automatic plain-text retry if Telegram rejects the markup.
