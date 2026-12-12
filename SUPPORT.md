# Support

## Documentation first

- [README](README.md) — overview, quick start and features
- [Commands](docs/commands.md) — every Telegram command
- [Configuration](docs/configuration.md) — environment variables and data layout
- [Architecture](docs/architecture.md) — how the bridge works
- [Troubleshooting](docs/troubleshooting.md) — common symptoms and fixes
- [FAQ](docs/faq.md) — frequently asked questions

For a source checkout, run:

```powershell
npm run doctor
```

For the portable app, open the dashboard and check the log, or run:

```powershell
.\TeleCode.exe --version
.\TeleCode.exe --help
```

## GitHub Discussions

Use [GitHub Discussions](https://github.com/saeedkohansal/TeleCode/discussions)
for:

- setup and configuration questions;
- ideas and workflow examples;
- show-and-tell;
- general OpenCode + Telegram integration help.

## Issues

Use the issue forms for:

- [Bug reports](https://github.com/saeedkohansal/TeleCode/issues/new?template=bug_report.yml)
- [Feature requests](https://github.com/saeedkohansal/TeleCode/issues/new?template=feature_request.yml)

Include the TeleCode version, Windows version, OpenCode version, reproduction
steps, expected vs. actual behavior and redacted log lines.

**Never post a bot token, user id, session id or private conversation.** Redact
before pasting.

## Security

Do not open a public issue for a vulnerability. Use the private process in
[SECURITY.md](SECURITY.md).

## Response expectations

This is a maintainer-led open-source project. Support is best effort. Clear,
reproducible reports with logs and versions are handled fastest. There is no
commercial support contract or guaranteed response time.

## Contributing

If you want to fix an issue yourself, read [CONTRIBUTING.md](CONTRIBUTING.md).
Pull requests with tests and a clear description are very welcome.
