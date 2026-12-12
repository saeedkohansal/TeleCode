import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '../src/logger.js';

async function makeLog(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'telecode-logger-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'bridge.log') };
}

test('logger appends below the size cap without rotating', async (t) => {
  const { file } = await makeLog(t);
  await fs.writeFile(file, 'existing line\n', 'utf8');

  const logger = createLogger({ level: 'info', file });
  logger.info('new line');

  const text = await fs.readFile(file, 'utf8');
  assert.match(text, /existing line/);
  assert.match(text, /new line/);
  await assert.rejects(fs.stat(`${file}.1`), { code: 'ENOENT' });
});

test('logger rotates a full bridge.log to one backup', async (t) => {
  const { file } = await makeLog(t);
  const cap = 5 * 1024 * 1024;
  await fs.writeFile(file, 'x'.repeat(cap), 'utf8');

  const logger = createLogger({ level: 'info', file });
  logger.info('first line after rotation');
  logger.info('second line');

  const current = await fs.readFile(file, 'utf8');
  assert.match(current, /first line after rotation/);
  assert.match(current, /second line/);
  assert.ok((await fs.stat(file)).size < 1024);

  const backup = await fs.readFile(`${file}.1`, 'utf8');
  assert.equal(backup.length, cap);
});
