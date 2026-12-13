# Contributing to TeleCode

Thanks for your interest in improving TeleCode. This guide covers the local
workflow, coding expectations and the pull request process.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
For security issues, do **not** open a public issue — follow
[SECURITY.md](SECURITY.md).

## Ways to contribute

- Report reproducible bugs with the bug report form.
- Suggest focused features with the feature request form.
- Improve documentation, screenshots or troubleshooting steps.
- Add offline tests for bridge, state, formatting or protocol behavior.
- Review pull requests and reproduce reported issues.

## Development setup

Requirements:

- Windows 10 or 11 (the app targets Windows)
- Node.js **20.12+** for running and testing
- Node.js **26** for building the portable executable
- The OpenCode CLI for live diagnostics (`opencode --version`)
- A Telegram bot token only if you want to test against the real Bot API

```powershell
git clone https://github.com/saeedkohansal/TeleCode.git
cd TeleCode
npm ci
npm test
```

`npm test` is fully offline and must pass before you open a pull request.

Optional live checks:

```powershell
npm run doctor       # Telegram + OpenCode diagnostics
npm start            # browser setup wizard on first run
npm run build:exe    # dist\TeleCode.exe (Node 26)
```

Never commit `.env`, `.state/`, logs, uploads, a bot token or private
conversation data. Use fake values in tests and screenshots.

## Developing with AI agents

`AGENTS.md` is the project brief for coding agents: architecture, hard rules and
verification steps. OpenCode loads it automatically; with Claude Code, Cursor,
Codex or Copilot, point the agent at it (for example "read `AGENTS.md` first")
or import it as the project rules file.

A safe loop:

1. Read `AGENTS.md` and [`docs/architecture.md`](docs/architecture.md).
2. Make one focused change on a branch.
3. Run `npm test`; for UI or executable changes also `npm run build:exe` and
   smoke-test `dist\TeleCode.exe`.
4. Review the diff yourself before committing.

A prompt that works well:

```text
Read AGENTS.md and docs/architecture.md first. Task: <one concrete change>.
Keep it minimal and follow the project conventions. Run npm test and summarize
the files you touched and the verification you ran. Never touch .env, .state/,
build/ or dist/.
```

Guardrails: agents must never print or commit `BOT_TOKEN`, must keep tests
offline, and must not change the single-workflow design, authorization or path
safety rules in `AGENTS.md`. Run parallel agents on separate branches or
worktrees so their edits cannot collide.

## Project conventions

- **Runtime code has no production dependencies.** Use the Node.js standard
  library. `esbuild` and `resedit` are build-only tools.
- **ES modules.** The project uses `"type": "module"` and `import`/`export`.
- **Keep the single-workflow design.** No webhook, database, MCP server or extra
  background process.
- **Authorize in the bridge.** Only `USER_ID` may trigger work. Keep the check in
  `src/bridge.js`.
- **Never log secrets.** The bot token must never appear in logs, errors,
  transcripts or Telegram messages.
- **Atomic state.** Offset, queue, session, settings and lock writes use a
  temporary file plus rename. Do not replace them with direct writes.
- **Progress is cosmetic.** A failed Telegram edit must never fail a task.
- **Escape model output.** Telegram HTML is generated from escaped text, with a
  plain-text fallback.
- **Path safety.** `/send` stays inside the workspace and refuses `.env`,
  `.state/` and `.git/`.
- **Windows-first UX.** The executable has no console window; the native
  dashboard is the UI.
- **Match the surrounding style.** Two-space indentation, single quotes,
  semicolons and descriptive names. No unrelated reformatting.

## Tests

- Add or update tests in `test/` for behavior changes.
- Tests must be offline and deterministic; do not call Telegram or OpenCode.
- Use temporary directories for state and clean them up.
- Run the full suite, not only the new file:

```powershell
npm test
```

If a change touches the Windows executable, also run:

```powershell
npm run build:exe
.\dist\TeleCode.exe --help
.\dist\TeleCode.exe --version
```

## Commit messages

Use clear, imperative commit subjects. [Conventional
Commits](https://www.conventionalcommits.org/) are preferred:

```text
feat: add /queue remove command
fix: retry the final answer as plain text when HTML is rejected
docs: document LAN access for the web panel
test: cover stale lock reclamation
chore: update esbuild
```

Keep each commit focused. Explain the **why** in the body when the change is not
obvious.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make the change and add tests where behavior changes.
3. Run `npm test`.
4. Update the README or `docs/` if user-facing behavior changes.
5. Open a pull request using the template.

A good pull request:

- describes the problem and the chosen solution;
- lists the verification you ran;
- calls out user-visible or security-sensitive changes;
- avoids unrelated refactors and formatting noise;
- links the related issue, if any.

Maintainers may ask for changes, squash commits or adjust the implementation to
preserve the design constraints above.

## Documentation

- `README.md` is the landing page: keep it accurate, concise and useful.
- `docs/` contains the long-form reference.
- Use English, sentence case headings and relative links between docs.
- Include real command output only when it is redacted and reproducible.
- Screenshots must use staged demo data, never a real token, user id or chat.

## Release process

Releases use `vMAJOR.MINOR.PATCH` tags and Semantic Versioning.

1. Update `version` in `package.json` and `package-lock.json`.
2. Update `CHANGELOG.md`.
3. Run `npm ci`, `npm test`, `npm run build:exe`.
4. Verify `dist\TeleCode.exe --help` and a temporary setup folder.
5. Commit, tag `vX.Y.Z` and push the tag.
6. Create a GitHub Release with notes from the changelog.
7. Attach `TeleCode-X.Y.Z-win-x64.zip` and its SHA-256 checksum.

The release workflow builds the executable on a version tag. Do not upload a
locally modified binary with a release tag unless you are the maintainer.

## Questions

Use [GitHub Discussions](https://github.com/saeedkohansal/TeleCode/discussions)
for questions, ideas and show-and-tell. Use issues for reproducible bugs and
concrete feature requests.
