# Third-Party Notices

TeleCode itself is licensed under the MIT License. See `LICENSE`.

## Node.js runtime

The portable `TeleCode.exe` embeds the Node.js runtime. Node.js is licensed
under the MIT License and includes externally maintained libraries with their
own license terms. The complete Node.js license text is included in
`licenses/Node-LICENSE.txt`.

- Node.js version used for this build: **26.15.0**
- Project: https://nodejs.org/
- License: https://github.com/nodejs/node/blob/main/LICENSE

## Build tools

These development dependencies are used to build the executable. They are
installed by npm and are not embedded in `TeleCode.exe`:

- **esbuild** — MIT — https://github.com/evanw/esbuild
- **resedit** — MIT — https://github.com/jet2jet/resedit-js

## External services and programs

TeleCode connects to the Telegram Bot API and runs the separately installed
OpenCode CLI. Those programs and services are not bundled with TeleCode and
remain subject to their own licenses and terms of service.
