# Frequently asked questions

## General

### What is TeleCode?

TeleCode is an open-source **Telegram ↔ OpenCode bridge for Windows**. It lets
you send a message from a private Telegram chat, runs that prompt through the
OpenCode CLI in your local workspace, streams live progress back to the chat and
returns the final answer.

### Is TeleCode free?

Yes. TeleCode is released under the MIT License. You may use it privately or
commercially, modify it and redistribute it, provided the copyright and
permission notice are preserved. See [LICENSE](../LICENSE).

### Is TeleCode affiliated with Telegram or OpenCode?

No. It is an independent project built by
[Saeed Kohansal](https://github.com/saeedkohansal). Telegram, OpenCode and
Node.js are separate projects with their own licenses and terms.

### Which platforms are supported?

Windows 10 and 11 (x64) for the portable executable. The source can be studied
on other platforms, but the native setup dialog, dashboard, tray icon and
process-tree shutdown use Windows APIs, so other platforms are not supported.

## Architecture

### Do I need a server, public IP or webhook?

No. TeleCode polls the Telegram Bot API over outbound HTTPS from your own
machine. There is no webhook, cloud service, database or inbound port. Telegram
keeps updates queued while the machine is offline and TeleCode fetches them when
it reconnects.

### Why does TeleCode authorize only one user?

The bridge can run shell commands and modify files through OpenCode. A single
`USER_ID` is a deliberate security boundary. The bot answers only in that user's
private chat, where Telegram uses the same number for the chat id and user id.

### Can I use TeleCode in a group chat?

No. It is designed for a private chat with the authorized user. Group ids are
not supported.

### Can several people share one bot?

Not safely. Run a separate bot and data folder for each person.

### Does TeleCode store my conversations?

It stores a local transcript in `.state/transcript.jsonl` for the web panel, and
OpenCode stores the session itself. Nothing is uploaded to a TeleCode server.
The web panel is loopback-only by default.

## Models and OpenCode

### Which models can I use?

Every model available in your installed OpenCode catalog. TeleCode reads the
live catalog before each task and validates the model and thinking variant.
If a model disappears, it falls back safely.

### What is a "thinking level"?

OpenCode calls it a **variant** and accepts it as `provider/model#variant`.
TeleCode exposes it as the thinking level. `/thinking` lists the levels the
active model actually supports; models without reasoning show no levels.

### Does TeleCode replace OpenCode?

No. OpenCode does the actual coding and tool work. TeleCode is a remote control
and transport layer around the OpenCode CLI.

### Can I continue a session I started in the OpenCode TUI?

Yes. Use `/sessions` to browse sessions or `/session <id>` to link one. TeleCode
adopts the session's model. Linking also posts the last six prompt/answer
exchanges for context.

### Why should I avoid running a TUI turn and a Telegram turn at the same time?

Both paths write to the same OpenCode session. Running them simultaneously can
interleave messages or produce confusing history. Wait for the TUI turn to
finish before sending a Telegram prompt.

## Files and media

### Can I send photos, PDFs or voice notes?

Yes. Send a photo, document, voice note, audio file or video with an optional
caption. TeleCode saves it under `.state/uploads/` and passes the absolute path
to OpenCode. If the active model does not accept that input type, TeleCode warns
you but still runs the task.

### Can I send a file back to Telegram?

Yes. `/send <path>` sends a file from the workspace with its exact filename.
Only paths inside `TELEGRAM_WORKSPACE` are allowed, and `.env`, `.state/` and
`.git/` are blocked.

### Why is my photo sent as a document?

TeleCode uses `sendDocument` to preserve the exact filename and bytes instead of
letting Telegram re-encode the image as a photo.

## Security and privacy

### Is my bot token safe?

The token lives only in `.env` on your machine. It is never logged, never
returned by the setup page and never sent to Telegram. Rotate it with BotFather
if it leaks, then save the new token from the dashboard.

### What does auto-approve mean?

`--auto` lets OpenCode run tools without asking you locally, which is required
for unattended remote use. Keep the bot private, authorize only your user id and
review the permission rules in your OpenCode configuration. Toggle it at runtime
with `/approve on` or `/approve off`.

### Is the web panel exposed to the internet?

No. It binds to `127.0.0.1` by default. If you change
`TELEGRAM_WEB_HOST=0.0.0.0`, you must set `TELEGRAM_WEB_TOKEN`; TeleCode refuses
a non-loopback host without one. Use it only on a trusted network.

### Does TeleCode open any ports?

Only the optional local web panel (port `8787` by default) and OpenCode's own
local server. Telegram traffic is outbound polling. The executable setup is a
native dialog, not a web server.

## Operations

### How do I update TeleCode?

Replace `TeleCode.exe` with the new release and keep the `TeleCode` data folder.
For a source checkout, run `git pull`, `npm ci` and restart. Check
[CHANGELOG.md](../CHANGELOG.md) for breaking changes.

### How do I uninstall it?

Stop the app, delete the executable and the `TeleCode` data folder. OpenCode
sessions remain in OpenCode; remove them with the OpenCode CLI if you want to
delete them too.

### Can I run two bots on one machine?

Yes, if each instance has its own data folder, `.env`, bot token and web panel
port. Do not point two instances at the same data folder.

### What happens if the PC sleeps?

Telegram keeps updates for a limited time. New messages are fetched when the
machine wakes and the bridge reconnects. The next startup reports downtime based
on the last heartbeat.

### Where are the logs?

`.state/bridge.log`, rotating to `.state/bridge.log.1` at 5 MB. The dashboard can
open the log for you.

### How do I get help?

Read [troubleshooting](troubleshooting.md), then use
[GitHub Discussions](https://github.com/saeedkohansal/TeleCode/discussions) or
the issue templates. Never post a real bot token or private conversation.
