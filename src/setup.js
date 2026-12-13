import http from 'node:http';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { TelegramClient } from './telegram.js';
import { telegramAvailabilityMessage } from './connectivity.js';
import { openBrowser } from './browser.js';
import { formatEnvValue } from './config.js';

const BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{20,}$/;
const MODEL_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._#-]+$/;
const MAX_BODY = 128 * 1024;

class SetupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'SetupError';
    this.status = status;
  }
}

function cleanLine(value, name) {
  if (typeof value !== 'string') throw new SetupError(`${name} is required.`);
  const text = value.trim();
  if (!text) throw new SetupError(`${name} is required.`);
  if (/[\r\n]/.test(text)) throw new SetupError(`${name} cannot contain a newline.`);
  if (text.includes('"')) throw new SetupError(`${name} cannot contain double quotes.`);
  return text;
}

function telegramId(value, name) {
  const text = cleanLine(value, name);
  if (!/^-?\d+$/.test(text)) throw new SetupError(`${name} must be a numeric Telegram ID.`);
  const id = Number(text);
  if (!Number.isSafeInteger(id)) throw new SetupError(`${name} is outside the safe integer range.`);
  return id;
}

function integer(value, fallback, { min, max, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new SetupError(`${name} must be a whole number.`);
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new SetupError(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function validateTokenInput(value) {
  const token = cleanLine(value, 'Bot token');
  if (!BOT_TOKEN_PATTERN.test(token)) {
    throw new SetupError(
      'That does not look like a Telegram bot token. Paste the full token from @BotFather.',
    );
  }
  return token;
}

async function verifyBotToken(value) {
  const token = validateTokenInput(value);
  const api = new TelegramClient({ token, apiBase: 'https://api.telegram.org' });
  let bot;
  try {
    bot = await api.getMe();
  } catch (error) {
    const unavailable = telegramAvailabilityMessage(error);
    if (unavailable) throw new SetupError(unavailable);
    throw new SetupError(
      `Telegram rejected the bot token: ${error.description || error.message}`,
    );
  }
  return {
    api,
    bot: {
      id: bot.id,
      name: [bot.first_name, bot.last_name].filter(Boolean).join(' '),
      username: bot.username || null,
    },
  };
}

function botLabel(bot) {
  return bot.username ? `@${bot.username}` : bot.name || 'your bot';
}

async function detectTelegramAccount(value) {
  const { api, bot } = await verifyBotToken(value);

  try {
    const webhook = await api.getWebhookInfo();
    if (webhook?.url) await api.deleteWebhook();
  } catch {
    // getUpdates below reports the actionable error.
  }

  let updates;
  try {
    updates = await api.getUpdates({ limit: 100, timeout: 0 });
  } catch (error) {
    const unavailable = telegramAvailabilityMessage(error);
    if (unavailable) throw new SetupError(unavailable);
    throw new SetupError(`Could not read Telegram messages: ${error.description || error.message}`);
  }

  const received = [...(updates || [])]
    .reverse()
    .map((update) => update.message)
    .find((message) => message?.from && message.from.is_bot !== true);

  if (!received) {
    throw new SetupError(
      `No message received. Open Telegram, send any message to ${botLabel(bot)}, then click Detect again.`,
    );
  }

  if ((received.chat?.type || 'private') !== 'private') {
    throw new SetupError(
      `Open a private chat with ${botLabel(bot)} (not a group), send /start, then click Detect again.`,
    );
  }
  if (String(received.chat?.id) !== String(received.from?.id)) {
    throw new SetupError(
      'Telegram reported different chat and user ids. Send /start again from a private chat.',
    );
  }

  const lastUpdate = updates[updates.length - 1]?.update_id;
  if (Number.isInteger(lastUpdate)) {
    // The message was only a handshake. Do not let the bridge run it as a prompt.
    await api.getUpdates({ offset: lastUpdate + 1, limit: 1, timeout: 0 }).catch(() => {});
  }

  return {
    userId: received.from.id,
    chatType: received.chat.type || 'private',
    name: [received.from.first_name, received.from.last_name].filter(Boolean).join(' '),
    username: received.from.username || null,
    bot,
  };
}

async function normalizeWorkspace(value, appRoot) {
  const requested = cleanLine(value, 'Workspace folder');
  const workspace = path.resolve(appRoot, requested);
  let stat;
  try {
    stat = await fs.stat(workspace);
  } catch {
    throw new SetupError(`Workspace folder does not exist: ${workspace}`);
  }
  if (!stat.isDirectory()) throw new SetupError(`Workspace path is not a folder: ${workspace}`);
  try {
    await fs.access(workspace, fsConstants.W_OK);
  } catch {
    throw new SetupError(`Workspace folder is not writable: ${workspace}`);
  }
  return workspace;
}

function shellQuote(value) {
  const text = String(value);
  return /[\s"&|<>^()]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function checkOpenCode(command, workspace) {
  const executable = cleanLine(command || 'opencode', 'OpenCode command');
  const options = {
    cwd: workspace,
    timeout: 30_000,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      OPENCODE_LOG_LEVEL: process.env.OPENCODE_LOG_LEVEL || 'warn',
    },
  };
  const result =
    process.platform === 'win32'
      ? spawnSync(`${shellQuote(executable)} --version`, { ...options, shell: true })
      : spawnSync(executable, ['--version'], options);

  if (result.error) {
    throw new SetupError(
      `Could not start OpenCode: ${result.error.message}. Install OpenCode or enter its full path.`,
    );
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(0, 600);
    throw new SetupError(
      `OpenCode did not start (exit ${result.status}).${detail ? `\n${detail}` : ''}`,
    );
  }

  return {
    command: executable,
    version: (result.stdout || result.stderr || '').trim().split(/\r?\n/)[0].slice(0, 200),
  };
}

async function ensurePortFree(port) {
  const server = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
    });
  } catch (error) {
    throw new SetupError(
      error.code === 'EADDRINUSE'
        ? `Panel port ${port} is already in use. Stop the other bridge or choose another port.`
        : `Could not use panel port ${port}: ${error.message}`,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve)).catch(() => {});
  }
}

function envValue(value) {
  try {
    return formatEnvValue(value);
  } catch (error) {
    throw new SetupError(error.message);
  }
}

export function renderEnvFile(settings) {
  const lines = [
    '# Generated by TeleCode setup. Keep this file private.',
    `BOT_TOKEN=${envValue(settings.botToken)}`,
    `USER_ID=${envValue(settings.userId)}`,
    '',
    `TELEGRAM_WORKSPACE=${envValue(settings.workspace)}`,
    `TELEGRAM_OPENCODE_CMD=${envValue(settings.opencodeCommand)}`,
    `TELEGRAM_MODEL=${envValue(settings.model || '')}`,
    'TELEGRAM_AUTO_APPROVE=true',
    '',
    'TELEGRAM_SYNC_TUI=true',
    'TELEGRAM_WEB_HOST=127.0.0.1',
    `TELEGRAM_WEB_PORT=${envValue(settings.webPort)}`,
    'TELEGRAM_LOG_LEVEL=info',
  ];
  return `${lines.join('\n')}\n`;
}

export async function writeConfigFile(envFile, content) {
  // The data folder is created here, not at startup: saving the configuration
  // is the first moment TeleCode really writes something.
  await fs.mkdir(path.dirname(envFile), { recursive: true });
  const temporary = `${envFile}.${process.pid}.tmp`;
  await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
  try {
    await fs.rename(temporary, envFile);
  } catch (error) {
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    await fs.rm(envFile, { force: true });
    await fs.rename(temporary, envFile);
  }
}

async function validateAndSave(input, appRoot) {
  const { bot } = await verifyBotToken(input.token);
  const userId = telegramId(input.userId, 'User ID');
  const workspace = await normalizeWorkspace(input.workspace || appRoot, appRoot);
  const opencode = checkOpenCode(input.opencodeCommand, workspace);
  const model = String(input.model ?? '').trim();
  if (model && !MODEL_PATTERN.test(model)) {
    throw new SetupError('Model must look like provider/model or provider/model#variant.');
  }
  const webPort = integer(input.webPort, 8787, {
    min: 1,
    max: 65_535,
    name: 'Panel port',
  });
  await ensurePortFree(webPort);

  const settings = {
    botToken: input.token.trim(),
    userId,
    workspace,
    opencodeCommand: opencode.command,
    model,
    webPort,
  };
  const envFile = path.join(appRoot, '.env');
  await writeConfigFile(envFile, renderEnvFile(settings));

  return {
    ok: true,
    panelUrl: `http://127.0.0.1:${webPort}`,
    envFile,
    bot,
    opencodeVersion: opencode.version,
    workspace,
    userId,
    model: model || null,
    webPort,
  };
}

function browseWorkspace() {
  if (process.platform !== 'win32') {
    throw new SetupError('The folder picker is only available on Windows. Type the full path instead.');
  }

  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$dialog.Description = 'Select the folder where OpenCode should work'",
    '$dialog.ShowNewFolderButton = $true',
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }",
  ].join('; ');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 120_000 },
  );

  if (result.error) throw new SetupError(`Could not open the folder picker: ${result.error.message}`);
  return { path: (result.stdout || '').trim() };
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new SetupError('Request is too large.', 413);
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('not an object');
    }
    return value;
  } catch {
    throw new SetupError('Invalid JSON body.');
  }
}

function sendText(response, status, text) {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
  });
  response.end(text);
}

function sendJson(response, status, payload) {
  return new Promise((resolve) => {
    response.once('finish', resolve);
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      connection: 'close',
    });
    response.end(JSON.stringify(payload));
  });
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TeleCode · Setup</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #090d13;
    --panel: #111821;
    --panel-2: #0d141d;
    --line: #253244;
    --text: #e8eef6;
    --muted: #8d9db2;
    --blue: #4c9aff;
    --green: #43c977;
    --red: #ff6b6b;
    --amber: #e6b450;
    --violet: #ad8bff;
  }
  * { box-sizing: border-box; }
  html { min-height: 100%; }
  body {
    margin: 0;
    min-height: 100vh;
    background:
      radial-gradient(900px 500px at 12% -8%, rgba(53, 100, 170, .28), transparent 58%),
      radial-gradient(800px 480px at 90% 0%, rgba(120, 74, 196, .16), transparent 55%),
      var(--bg);
    color: var(--text);
    font: 14px/1.55 "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  .shell { max-width: 1060px; margin: 0 auto; padding: 30px 20px 60px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 40px; }
  .brand { display: flex; align-items: center; gap: 12px; font-weight: 700; letter-spacing: .2px; }
  .mark {
    display: grid; place-items: center; width: 38px; height: 38px; border-radius: 12px;
    background: linear-gradient(145deg, #2368d8, #6f4ce0); color: white; font-size: 20px;
    box-shadow: 0 8px 24px rgba(46, 104, 209, .3);
  }
  .brand small { display: block; color: var(--muted); font-weight: 400; font-size: 12px; }
  .badge { border: 1px solid var(--line); border-radius: 999px; padding: 6px 12px; color: var(--muted); font-size: 12px; }
  .hero { max-width: 710px; margin-bottom: 28px; }
  .eyebrow { color: var(--blue); font-weight: 700; font-size: 11px; letter-spacing: .16em; margin: 0 0 10px; }
  h1 { margin: 0 0 12px; font-size: clamp(30px, 5vw, 48px); line-height: 1.08; letter-spacing: -.03em; }
  .hero p { margin: 0; color: var(--muted); font-size: 15px; max-width: 660px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
  .card {
    background: linear-gradient(180deg, rgba(20, 29, 41, .96), rgba(13, 20, 29, .96));
    border: 1px solid var(--line); border-radius: 18px; padding: 22px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, .2);
  }
  .card h2 { display: flex; align-items: center; gap: 10px; margin: 0 0 4px; font-size: 17px; }
  .step {
    display: grid; place-items: center; width: 25px; height: 25px; border-radius: 8px;
    background: #1b2b42; color: #8ebcff; font-size: 12px; border: 1px solid #28466e;
  }
  .card .sub { color: var(--muted); font-size: 12px; margin: 0 0 20px; }
  label { display: block; font-size: 12px; font-weight: 600; color: #c5d1df; margin: 15px 0 6px; }
  .field { display: flex; gap: 8px; }
  input {
    width: 100%; min-width: 0; border: 1px solid #2a394c; background: #0a1119; color: var(--text);
    border-radius: 10px; padding: 10px 12px; font: inherit; outline: none; transition: border .15s, box-shadow .15s;
  }
  input:focus { border-color: #3c70b7; box-shadow: 0 0 0 3px rgba(60, 112, 183, .18); }
  input::placeholder { color: #58687d; }
  button {
    border: 1px solid #2a3d57; background: #172436; color: #d7e6fa; border-radius: 10px;
    padding: 9px 13px; font: inherit; font-weight: 600; cursor: pointer; white-space: nowrap;
    transition: background .15s, border .15s, opacity .15s;
  }
  button:hover:not(:disabled) { background: #1e314a; border-color: #3b5a82; }
  button:disabled { opacity: .5; cursor: default; }
  button.secondary { background: transparent; color: var(--muted); }
  .hint { color: #6d7f95; font-size: 11px; margin-top: 6px; }
  .status { min-height: 18px; margin-top: 8px; font-size: 12px; color: var(--muted); white-space: pre-wrap; }
  .status.ok { color: var(--green); }
  .status.bad { color: var(--red); }
  .status.busy { color: var(--amber); }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .wide { grid-column: 1 / -1; }
  details { margin-top: 18px; border-top: 1px solid #1c2837; padding-top: 14px; }
  summary { cursor: pointer; color: var(--muted); font-size: 12px; font-weight: 600; }
  details .row { margin-top: 2px; }
  .start { margin-top: 16px; }
  .start .top { display: flex; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap; }
  .start h2 { margin: 0 0 4px; font-size: 17px; }
  .start p { margin: 0; color: var(--muted); font-size: 12px; }
  .start .actions { display: flex; align-items: center; gap: 10px; }
  #start {
    background: linear-gradient(135deg, #2d7cf4, #6a4fe0); border-color: transparent; color: white;
    padding: 12px 22px; box-shadow: 0 10px 24px rgba(59, 104, 220, .3);
  }
  #start:hover:not(:disabled) { filter: brightness(1.08); }
  .error {
    display: none; margin-top: 16px; background: #2c1519; border: 1px solid #6b3038;
    color: #ffc4c9; border-radius: 10px; padding: 11px 13px; white-space: pre-wrap; font-size: 12px;
  }
  .error.on { display: block; }
  .success { display: none; text-align: center; padding: 44px 20px 30px; }
  .success.on { display: block; }
  .success .tick {
    display: grid; place-items: center; margin: 0 auto 18px; width: 64px; height: 64px;
    border-radius: 50%; background: #123323; border: 1px solid #286345; color: var(--green); font-size: 28px;
  }
  .success h1 { font-size: 34px; }
  .success p { color: var(--muted); }
  .success a { color: #8ebcff; }
  .setup-note { margin-top: 20px; color: #617287; font-size: 11px; text-align: center; }
  code { color: #9fc6ff; font-size: 11px; }
  .app-root { color: #71849a; word-break: break-all; }
  @media (max-width: 840px) {
    .grid { grid-template-columns: 1fr; }
    .shell { padding: 22px 14px 40px; }
    header { margin-bottom: 30px; }
  }
</style>
</head>
<body>
<div class="shell">
  <header>
    <div class="brand">
      <div class="mark">↔</div>
      <div>TeleCode<small>Telegram × OpenCode · local bridge</small></div>
    </div>
    <div class="badge">First-run setup</div>
  </header>

  <main id="setupView">
    <section class="hero">
      <p class="eyebrow">ONE-TIME CONFIGURATION</p>
      <h1>Put your coding agent in your pocket.</h1>
      <p>Connect a private Telegram bot to OpenCode on this PC. TeleCode runs locally;
         no server, no webhook, and no cloud account.</p>
    </section>

    <form id="setupForm" novalidate>
      <div class="grid">
        <section class="card">
          <h2><span class="step">1</span> Telegram</h2>
          <p class="sub">Create a bot and tell the bridge who is allowed to use it.</p>

          <label for="token">Bot token</label>
          <div class="field">
            <input id="token" type="password" autocomplete="off" spellcheck="false"
                   placeholder="123456789:AA… from @BotFather">
            <button id="reveal" type="button" class="secondary" aria-label="Show token">Show</button>
            <button id="verify" type="button">Verify</button>
          </div>
          <div class="hint">Open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer"
               style="color:#8ebcff">@BotFather</a>, create a bot, and copy its API token.</div>
          <div class="status" id="tokenStatus" aria-live="polite"></div>

          <label>Your Telegram user ID</label>
          <div class="row">
            <input id="userId" inputmode="numeric" placeholder="Your user ID" aria-label="Your Telegram user ID">
          </div>
          <div class="field" style="margin-top:8px">
            <button id="detect" type="button">Detect from a test message</button>
          </div>
          <div class="hint">Send any message to your bot in a private chat, then click Detect. This consumes
            the test message so the bridge does not run it.</div>
          <div class="status" id="detectStatus" aria-live="polite"></div>
        </section>

        <section class="card">
          <h2><span class="step">2</span> OpenCode</h2>
          <p class="sub">Choose where the agent works and confirm it can start.</p>

          <label for="workspace">Workspace folder</label>
          <div class="field">
            <input id="workspace" spellcheck="false" placeholder="C:\\path\\to\\your\\project">
            <button id="browse" type="button">Browse</button>
          </div>
          <div class="hint">OpenCode will read and edit files in this folder.</div>

          <label for="command">OpenCode command</label>
          <input id="command" spellcheck="false" value="opencode">
          <div class="hint">Leave as <code>opencode</code> when it is on your PATH.</div>

          <details>
            <summary>Advanced</summary>
            <label for="model">Model (optional)</label>
            <input id="model" spellcheck="false" placeholder="opencode/big-pickle">
            <label for="webPort">Panel port</label>
            <input id="webPort" inputmode="numeric" value="8787">
          </details>
          <div class="status" id="opencodeStatus" aria-live="polite"></div>
        </section>
      </div>

      <section class="card start">
        <div class="top">
          <div>
            <h2>Ready to connect</h2>
            <p>Setup is saved to <code class="app-root" id="appRoot"></code> as <code>.env</code>.
               Keep that file private.</p>
          </div>
          <div class="actions">
            <span class="status" id="saveStatus" aria-live="polite"></span>
            <button id="start" type="submit">Start TeleCode</button>
          </div>
        </div>
        <div class="error" id="error" role="alert"></div>
      </section>
    </form>

    <p class="setup-note">Requires OpenCode installed on this PC. The free tier is enough, no sign-in needed. Windows executable · local only.</p>
  </main>

  <section class="success" id="successView">
    <div class="tick">✓</div>
    <h1>TeleCode configured.</h1>
    <p id="successText">Starting TeleCode and opening the live panel…</p>
    <p><a id="panelLink" href="#">Open the web panel</a></p>
    <p class="hint">You can close this setup tab. TeleCode keeps running in its own window.</p>
  </section>
</div>

<script>
(function () {
  'use strict';
  var key = new URLSearchParams(location.search).get('key') || '';
  var appRoot = window.__APP_ROOT__ || '';
  document.getElementById('appRoot').textContent = appRoot;

  var tokenEl = document.getElementById('token');
  var userEl = document.getElementById('userId');
  var workspaceEl = document.getElementById('workspace');
  var commandEl = document.getElementById('command');
  var modelEl = document.getElementById('model');
  var portEl = document.getElementById('webPort');
  var errorEl = document.getElementById('error');
  var saveStatus = document.getElementById('saveStatus');
  var startButton = document.getElementById('start');
  var verifiedBot = '';

  function setStatus(id, text, kind) {
    var el = document.getElementById(id);
    el.textContent = text || '';
    el.className = 'status' + (kind ? ' ' + kind : '');
  }

  function setError(text) {
    errorEl.textContent = text || '';
    errorEl.className = 'error' + (text ? ' on' : '');
  }

  function request(path, payload) {
    return fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-setup-key': key },
      body: JSON.stringify(payload || {})
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok || !data.ok) {
          throw new Error(data.error || 'Request failed (' + response.status + ')');
        }
        return data;
      });
    });
  }

  function busy(button, on, label) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = on;
    button.textContent = on && label ? label : button.dataset.label;
  }

  document.getElementById('reveal').addEventListener('click', function () {
    var show = tokenEl.type === 'password';
    tokenEl.type = show ? 'text' : 'password';
    this.textContent = show ? 'Hide' : 'Show';
  });

  document.getElementById('verify').addEventListener('click', async function () {
    if (!tokenEl.value.trim()) {
      setStatus('tokenStatus', 'Paste the bot token first.', 'bad');
      return;
    }
    var button = this;
    busy(button, true, 'Checking…');
    setStatus('tokenStatus', 'Checking with Telegram…', 'busy');
    try {
      var data = await request('/api/validate', { token: tokenEl.value });
      verifiedBot = data.bot.username ? '@' + data.bot.username : data.bot.name;
      setStatus('tokenStatus', 'Connected to ' + verifiedBot + '.', 'ok');
      if (!workspaceEl.value) workspaceEl.value = appRoot;
    } catch (error) {
      verifiedBot = '';
      setStatus('tokenStatus', error.message, 'bad');
    } finally {
      busy(button, false);
    }
  });

  document.getElementById('detect').addEventListener('click', async function () {
    if (!tokenEl.value.trim()) {
      setStatus('detectStatus', 'Verify the bot token first.', 'bad');
      return;
    }
    var button = this;
    busy(button, true, 'Waiting…');
    setStatus('detectStatus', 'Send a message to ' + (verifiedBot || 'your bot') + ' now…', 'busy');
    try {
      var data = await request('/api/detect', { token: tokenEl.value });
      userEl.value = String(data.userId);
      setStatus('detectStatus', 'Detected ' + (data.username ? '@' + data.username : data.name) +
        ' (user ' + data.userId + ').', 'ok');
    } catch (error) {
      setStatus('detectStatus', error.message, 'bad');
    } finally {
      busy(button, false);
    }
  });

  document.getElementById('browse').addEventListener('click', async function () {
    var button = this;
    busy(button, true, '…');
    setStatus('opencodeStatus', 'Waiting for the folder picker…', 'busy');
    try {
      var data = await request('/api/browse', {});
      if (data.path) {
        workspaceEl.value = data.path;
        setStatus('opencodeStatus', 'Folder selected.', 'ok');
      } else {
        setStatus('opencodeStatus', '', '');
      }
    } catch (error) {
      setStatus('opencodeStatus', error.message, 'bad');
    } finally {
      busy(button, false);
    }
  });

  document.getElementById('setupForm').addEventListener('submit', async function (event) {
    event.preventDefault();
    setError('');
    if (!tokenEl.value.trim()) { setError('Paste your Telegram bot token.'); return; }
    if (!userEl.value.trim()) {
      setError('Add your Telegram user ID, or use Detect from a test message.');
      return;
    }
    if (!workspaceEl.value.trim()) { setError('Choose the workspace folder.'); return; }

    busy(startButton, true, 'Starting…');
    setStatus('saveStatus', 'Checking Telegram, OpenCode and the panel port…', 'busy');
    try {
      var data = await request('/api/save', {
        token: tokenEl.value,
        userId: userEl.value,
        workspace: workspaceEl.value,
        opencodeCommand: commandEl.value,
        model: modelEl.value,
        webPort: portEl.value
      });
      tokenEl.value = '';
      document.getElementById('setupView').style.display = 'none';
      document.getElementById('successView').className = 'success on';
      document.getElementById('successText').textContent =
        'TeleCode configured for ' + (data.bot.username ? '@' + data.bot.username : data.bot.name) +
        '. Starting TeleCode and opening the live panel…';
      var link = document.getElementById('panelLink');
      link.href = data.panelUrl;
      link.textContent = data.panelUrl;
      setTimeout(function () { location.href = data.panelUrl; }, 2200);
    } catch (error) {
      setError(error.message);
      setStatus('saveStatus', '', '');
      busy(startButton, false);
    }
  });
})();
</script>
<div style="text-align:center;color:#7b8da3;font-size:12px;margin:24px 0 8px">
  TeleCode made with <span style="color:#3fb950">💚</span> by <a href="https://www.youtube.com/@gilgeekify" target="_blank" rel="noopener noreferrer" style="color:#00ffbb;text-decoration:none">gilgeekify programming</a>
</div>
</body>
</html>`;

function setupHtml(appRoot) {
  const safeRoot = JSON.stringify(appRoot).replace(/</g, '\\u003c');
  return HTML.replace(
    '<script>\n(function () {',
    `<script>window.__APP_ROOT__ = ${safeRoot};</script>\n<script>\n(function () {`,
  );
}

/**
 * Starts the one-time local setup page. It binds to loopback on a random port
 * and requires a per-run key on every API request.
 */
export async function createSetupServer({ appRoot, port = 0 }) {
  const key = randomBytes(24).toString('base64url');
  let savedAt = null;
  let resolveSaved;
  const saved = new Promise((resolve) => {
    resolveSaved = resolve;
  });

  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');

    if (url.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    if (url.pathname === '/') {
      if (url.searchParams.get('key') !== key) {
        sendText(response, 403, 'Open the setup URL printed in the TeleCode console.');
        return;
      }
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        connection: 'close',
      });
      response.end(setupHtml(appRoot));
      return;
    }

    if (!url.pathname.startsWith('/api/')) {
      sendText(response, 404, 'Not found');
      return;
    }

    if (request.headers['x-setup-key'] !== key) {
      sendText(response, 403, 'Unauthorized');
      return;
    }
    if (request.method !== 'POST') {
      sendText(response, 405, 'Method not allowed');
      return;
    }

    void (async () => {
      try {
        const body = await readJsonBody(request);
        if (url.pathname === '/api/validate') {
          const { bot } = await verifyBotToken(body.token);
          await sendJson(response, 200, { ok: true, bot });
          return;
        }
        if (url.pathname === '/api/detect') {
          const detected = await detectTelegramAccount(body.token);
          await sendJson(response, 200, {
            ok: true,
            userId: detected.userId,
            chatType: detected.chatType,
            name: detected.name,
            username: detected.username,
            bot: detected.bot,
          });
          return;
        }
        if (url.pathname === '/api/browse') {
          await sendJson(response, 200, { ok: true, ...browseWorkspace() });
          return;
        }
        if (url.pathname === '/api/save') {
          if (savedAt) {
            await sendJson(response, 409, { ok: false, error: 'Setup was already saved.' });
            return;
          }
          const result = await validateAndSave(body, appRoot);
          savedAt = new Date().toISOString();
          await sendJson(response, 200, result);
          resolveSaved(result);
          return;
        }
        await sendJson(response, 404, { ok: false, error: 'Unknown setup endpoint.' });
      } catch (error) {
        const status = error instanceof SetupError ? error.status : 500;
        const message =
          error instanceof SetupError
            ? error.message
            : 'Unexpected setup error. Check the TeleCode console for details.';
        if (!(error instanceof SetupError)) {
          process.stderr.write(`setup error: ${error.stack || error.message}\n`);
        }
        await sendJson(response, status, { ok: false, error: message });
      }
    })();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://127.0.0.1:${actualPort}/?key=${encodeURIComponent(key)}`;

  return {
    server,
    port: actualPort,
    url,
    saved,
    close: () =>
      new Promise((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export async function runSetup({ appRoot, autoOpen = true }) {
  const setup = await createSetupServer({ appRoot });
  process.stdout.write(`\nSetup page: ${setup.url}\n`);
  if (autoOpen && !openBrowser(setup.url)) {
    process.stdout.write('Open that URL in your browser to finish setup.\n');
  } else if (!autoOpen) {
    process.stdout.write('Open that URL in your browser to finish setup.\n');
  }
  process.stdout.write('Waiting for setup...\n');

  let result;
  try {
    result = await setup.saved;
  } finally {
    await setup.close();
  }
  process.stdout.write('Settings saved. Starting TeleCode...\n');
  return result;
}
