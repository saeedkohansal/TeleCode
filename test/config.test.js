import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ConfigError } from '../src/errors.js';
import { loadConfig, resolveAppRoot } from '../src/config.js';

const MANAGED = [
  'TELEGRAM_APP_ROOT',
  'TELEGRAM_ENV_FILE',
  'BOT_TOKEN',
  'USER_ID',
  'TELEGRAM_WORKSPACE',
  'TELEGRAM_STATE_DIR',
  'TELEGRAM_WEB_PORT',
];

function isolateEnv(t) {
  const previous = new Map(MANAGED.map((name) => [name, process.env[name]]));
  for (const name of MANAGED) delete process.env[name];
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

async function tempRoot(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-bridge-config-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'workspace'));
  return root;
}

function envText(overrides = {}) {
  const values = {
    BOT_TOKEN: '123456:test-token',
    USER_ID: '42',
    TELEGRAM_WORKSPACE: 'workspace',
    TELEGRAM_STATE_DIR: 'runtime',
    TELEGRAM_WEB_PORT: '8788',
    ...overrides,
  };
  return Object.entries(values)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}=${value}`)
    .join('\n');
}

test('relative paths resolve against the app root', async (t) => {
  isolateEnv(t);
  const root = await tempRoot(t);
  await fs.writeFile(path.join(root, '.env'), `${envText()}\n`, 'utf8');
  process.env.TELEGRAM_APP_ROOT = root;

  assert.equal(resolveAppRoot(), root);
  const config = loadConfig();
  assert.equal(config.appRoot, root);
  assert.equal(config.envFile, path.join(root, '.env'));
  assert.equal(config.stateDir, path.join(root, 'runtime'));
  assert.equal(config.workspace, path.join(root, 'workspace'));
  assert.equal(config.webPort, 8788);
});

test('real environment values override .env', async (t) => {
  isolateEnv(t);
  const root = await tempRoot(t);
  await fs.writeFile(path.join(root, '.env'), `${envText()}\n`, 'utf8');
  process.env.TELEGRAM_APP_ROOT = root;
  process.env.TELEGRAM_WEB_PORT = '9123';

  assert.equal(loadConfig().webPort, 9123);
});

test('a missing workspace is a configuration error', async (t) => {
  isolateEnv(t);
  const root = await tempRoot(t);
  await fs.writeFile(
    path.join(root, '.env'),
    `${envText({ TELEGRAM_WORKSPACE: 'missing-folder' })}\n`,
    'utf8',
  );
  process.env.TELEGRAM_APP_ROOT = root;

  assert.throws(() => loadConfig(), (error) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, /TELEGRAM_WORKSPACE does not exist/);
    return true;
  });
});
