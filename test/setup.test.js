import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { createSetupServer, renderEnvFile, writeConfigFile } from '../src/setup.js';
import { buildEnvContent, setupPrefill } from '../src/native-setup.js';

async function tempRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-bridge-setup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('the generated .env round-trips paths, spaces and model variants', () => {
  const content = renderEnvFile({
    botToken: '123456:test-token',
    userId: 42,
    workspace: 'C:\\Users\\Test User\\My Project',
    opencodeCommand: 'C:\\Tools\\OpenCode\\opencode.cmd',
    model: 'opencode/deepseek-v4.1-flash-free#high',
    webPort: 8787,
  });
  const env = parseEnv(content);
  assert.equal(env.BOT_TOKEN, '123456:test-token');
  assert.equal(env.USER_ID, '42');
  assert.equal(env.CHAT_ID, undefined);
  assert.equal(env.TELEGRAM_WORKSPACE, 'C:\\Users\\Test User\\My Project');
  assert.equal(env.TELEGRAM_OPENCODE_CMD, 'C:\\Tools\\OpenCode\\opencode.cmd');
  assert.equal(env.TELEGRAM_MODEL, 'opencode/deepseek-v4.1-flash-free#high');
  assert.equal(env.TELEGRAM_WEB_PORT, '8787');
});

test('the generated .env keeps Windows paths with \\n, \\r and # intact', () => {
  const workspace = 'C:\\new\\repo #1\\temp';
  const content = renderEnvFile({
    botToken: '123456:test-token',
    userId: 42,
    workspace,
    opencodeCommand: 'C:\\Tools\\temp\\opencode.cmd',
    model: 'opencode/deepseek-v4.1-flash-free#high',
    webPort: 8787,
  });
  const env = parseEnv(content);
  assert.equal(env.TELEGRAM_WORKSPACE, workspace);
  assert.equal(env.TELEGRAM_OPENCODE_CMD, 'C:\\Tools\\temp\\opencode.cmd');
});

test('native setup updates managed keys without touching the rest of .env', () => {
  const existing = [
    '# keep this comment',
    'TELEGRAM_MODEL="opencode/big-pickle"',
    'CHAT_ID=999',
    'TELEGRAM_WORKSPACE=C:\\old',
    '',
  ].join('\n');
  const content = buildEnvContent(existing, {
    BOT_TOKEN: '123456:test-token',
    USER_ID: '42',
    TELEGRAM_WORKSPACE: "C:\\Users\\O'Brien\\My Project",
    TELEGRAM_AUTO_APPROVE: 'true',
  });
  const env = parseEnv(content);
  assert.equal(env.USER_ID, '42');
  assert.equal(env.CHAT_ID, undefined);
  assert.doesNotMatch(content, /^CHAT_ID=/m);
  assert.equal(env.TELEGRAM_WORKSPACE, "C:\\Users\\O'Brien\\My Project");
  assert.equal(env.TELEGRAM_MODEL, 'opencode/big-pickle');
  assert.equal(env.BOT_TOKEN, '123456:test-token');
  assert.match(content, /# keep this comment/);
});

test('native setup uses the exe folder, not the data folder, as the workspace default', () => {
  const dataFolder = 'D:\\Tools\\TeleCode\\TeleCode';
  const exeFolder = 'D:\\Tools\\TeleCode';
  const prefill = setupPrefill(dataFolder, null, exeFolder);
  assert.equal(prefill.workspace, exeFolder);
  assert.equal(prefill.autoApprove, true);
});

test('saving the configuration creates the data folder, not the launcher', async (t) => {
  const root = await tempRoot(t);
  const appRoot = path.join(root, 'nested', 'TeleCode');
  await assert.rejects(fs.stat(appRoot));

  const envFile = path.join(appRoot, '.env');
  await writeConfigFile(envFile, 'BOT_TOKEN=123456:test-token\n');

  assert.equal(await fs.readFile(envFile, 'utf8'), 'BOT_TOKEN=123456:test-token\n');
  assert.equal((await fs.stat(appRoot)).isDirectory(), true);
});

test('setup page requires its per-run key', async (t) => {
  const appRoot = await tempRoot(t);
  const setup = await createSetupServer({ appRoot });
  t.after(() => setup.close());

  const page = await fetch(setup.url);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Put your coding agent in your pocket/);
  assert.match(html, /window\.__APP_ROOT__/);

  const noKey = await fetch(setup.url.replace(/\?.*$/, ''));
  assert.equal(noKey.status, 403);

  const apiUrl = new URL(setup.url);
  apiUrl.pathname = '/api/validate';
  apiUrl.search = '';
  const api = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(api.status, 403);
});
