# Changelog

All notable changes to TeleCode are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Contributing guide now explains how to develop TeleCode with AI coding
  agents using `AGENTS.md`.

## [1.2.1] — 2026-12-13

### Fixed

- Setup dialog checkboxes now show a white unchecked box, a compact gap before
  the label, no stray light edge on the left, a white check on the accent box
  when enabled, and no dotted focus outline.

### Changed

- Requirements no longer imply that OpenCode must be signed in. The free tier
  is enough to use TeleCode.

## [1.2.0] — 2026-12-13

The first public release of TeleCode.

### Added

- Portable Windows executable with an embedded Node.js runtime, native WinForms
  setup dialog and native dashboard with tray support.
- Telegram → OpenCode task loop with one prompt at a time, queueing and live
  progress edits.
- Persistent OpenCode sessions with `/new`, `/session`, `/session auto`,
  `/sessions` and session linking history.
- Two-way TUI sync (`TELEGRAM_SYNC_TUI`) with duplicate suppression.
- File transfer both ways: Telegram uploads to `.state/uploads/` and
  `/send <path>` back to chat with exact filenames.
- Live model catalog integration with `/model`, `/models`, `/modelinfo` and
  `/thinking`, including reasoning variants.
- Runtime workspace switching with `/workspace`, persisted without rewriting
  `.env`.
- Runtime auto-approve and agent switching with `/approve` and `/agent`.
- Queue management with `/queue`, `/queue remove` and `/queue clear`.
- Read-only change summaries with `/diff`, `/diff full` and post-task git status.
- Conversation export with `/export`.
- Local web panel with live state, transcript, media previews and clear-chat.
- Pinned Telegram status card for model, thinking and workspace.
- MCP server visibility in `/status`, scoped to the active workspace.
- Safe Telegram HTML rendering with a plain-text fallback.
- Classified Telegram and OpenCode connection failures, backoff and recovery
  notices.
- Lifecycle notifications with heartbeat and downtime reporting.
- Atomic state writes, a single-bridge lock and a rotating log.
- Loopback browser setup wizard for source runs.
- Offline unit test suite with 97 tests.
- GitHub Actions CI, CodeQL scanning and Dependabot updates.

### Changed

- The executable opens the native dashboard on every launch instead of a
  terminal or browser.
- Setup writes `.env` only when the user saves; cancelling leaves no data folder.
- Workspace changes now clear the linked session so the next message starts
  fresh in the new folder.

### Security

- Only the configured `USER_ID` is authorized.
- The bot token is never logged, printed or returned by setup.
- `/send` is restricted to the workspace and refuses `.env`, `.state/` and
  `.git/`.
- The web panel requires a token for non-loopback hosts.
- Clear-chat requires POST plus a custom header.

[Unreleased]: https://github.com/saeedkohansal/TeleCode/compare/v1.2.1...HEAD
[1.2.1]: https://github.com/saeedkohansal/TeleCode/releases/tag/v1.2.1
[1.2.0]: https://github.com/saeedkohansal/TeleCode/releases/tag/v1.2.0
