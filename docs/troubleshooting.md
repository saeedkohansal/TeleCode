# Troubleshooting

Start with these checks:

```powershell
# Source run
npm run doctor

# Portable app
.\TeleCode.exe --version
.\TeleCode.exe --stop
```

Then inspect `.state\bridge.log` in the data folder. The log rotates at 5 MB to
`bridge.log.1`. Never paste a bot token into a public issue.

## Setup and connection

| Symptom | Cause and fix |
|---|---|
| Bot does not answer | The bridge is not running, `USER_ID` does not match, or another process is polling the token. Start the app, run `npm run doctor`, then send `/whoami`. |
| Setup cannot detect my message | Verify the token first, send a fresh message to the bot, and stop any other process polling the same token. |
| `Could not reach Telegram` during setup | The token may be valid but the PC is offline. Restore the connection and retry. |
| `409 Conflict` | An inherited webhook was active. The bridge clears it automatically at startup. If it persists, rerun `npm run doctor`. |
| `Telegram is unreachable` | Check internet, DNS, VPN and firewall. TeleCode backs off and retries, pauses new tasks, and sends a recovery notice. Messages sent during the outage are fetched when connectivity returns. |
| `Another bridge is already running` | Stop the old dashboard or tray instance. For a source run, `npm run stop`, or `taskkill /PID <pid> /T /F`. |
| Setup says the panel port is in use | Stop the old bridge or choose another port under **Advanced**. |
| No "TeleCode offline" message | A hard power loss cannot send while the machine is off. The next start reports the gap from `.state/lifecycle.json`. A forced kill may also skip the message. |

## OpenCode

| Symptom | Cause and fix |
|---|---|
| `opencode` not found | Install the CLI or set `TELEGRAM_OPENCODE_CMD` to its full path. |
| `Could not start OpenCode` | Run `opencode --version` in the configured workspace and check `TELEGRAM_OPENCODE_CMD`. |
| `could not connect to its local server` | OpenCode could not start its local server. Check the workspace path, the CLI install and the internet connection if the model provider is remote. |
| Task hangs or waits for permission | Check `.state/bridge.log`; enable auto-approve with `/approve on` or adjust your OpenCode permissions. |
| `/model` says unknown model | Run `/models`; the id must exist in the installed catalog, for example `opencode/big-pickle`. |
| `/thinking` says no levels | The selected model has no reasoning variants. Pick a model that lists thinking levels. |
| Model unavailable | TeleCode clears the stale selection, re-resolves the catalog and retries once. If it persists, choose another model with `/model`. |
| Session is busy | Do not run a TUI turn and a Telegram turn in the same session simultaneously. Wait until the TUI is idle. |

## Files

| Symptom | Cause and fix |
|---|---|
| File upload rejected | Telegram's Bot API allows 20 MB downloads. Raise `TELEGRAM_MAX_UPLOAD_MB` only if your bot setup supports it. |
| `/send` refuses a file | Only paths inside `TELEGRAM_WORKSPACE` are allowed, and `.env`, `.state/` and `.git/` are blocked. |
| Uploaded filename changed | Windows-invalid characters (`<>:"/\|?*` and control characters) and reserved device names are adjusted. Everything else, including Unicode, spaces and emoji, is preserved. |
| A duplicate upload adds `(2)` | The same filename with different bytes gets a numbered suffix. Re-sending the same bytes reuses the existing file. |
| Answer looks truncated | Telegram caps messages at 4096 characters. TeleCode splits long answers into multiple messages. |

## Web panel

| Symptom | Cause and fix |
|---|---|
| Panel not reachable | Check `TELEGRAM_WEB_PORT` is non-zero, the bridge logged `Web panel listening`, and the firewall allows the port. |
| Panel says Unauthorized | Add `?token=<TELEGRAM_WEB_TOKEN>` to the URL. |
| LAN device cannot connect | Set `TELEGRAM_WEB_HOST=0.0.0.0`, set a long random `TELEGRAM_WEB_TOKEN`, allow the port in Windows Firewall, and use the PC's LAN IP. |
| Media does not play | Only images, audio and video directly inside `.state/uploads/` are served. Documents are intentionally not previewable. |

## Windows executable

| Symptom | Cause and fix |
|---|---|
| SmartScreen warning | The executable is not code-signed. Verify the release source and checksum, then choose **More info → Run anyway** only if you trust it. |
| Double-clicking brings back the same window | A bridge is already running. Use the dashboard to stop it before reconfiguring. |
| Moved the exe and lost settings | `.env` and `.state/` live inside the `TeleCode` folder next to the executable. Move both together. |
| Need to stop a background app | Run `.\TeleCode.exe --stop` in its folder. |
| Reset did not remove the folder | The folder is removed only when it is empty after `.env` and `.state/` are deleted. Remove leftover files manually if you want a clean folder. |

## Development

| Symptom | Cause and fix |
|---|---|
| `npm test` fails on a fresh checkout | Use Node.js 20.12 or newer and run `npm ci`. The tests are fully offline. |
| `npm run build:exe` fails with `--build-sea` | The executable build requires Node.js 26. |
| `Ctrl+C` does nothing in OpenCode's terminal | The TUI captures that key. Run `npm run stop` in another terminal. |

## Collecting a useful bug report

Include:

- TeleCode version (`.\TeleCode.exe --version` or `npm pkg get version`)
- Windows version and whether you use the executable or source
- OpenCode version (`opencode --version`)
- The exact steps to reproduce
- Expected and actual behavior
- Relevant, **redacted** log lines from `.state/bridge.log`

Remove the bot token, user id, session ids, workspace paths, filenames and
message text before posting. Use the
[bug report form](https://github.com/saeedkohansal/TeleCode/issues/new?template=bug_report.yml).
