import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Lifecycle } from '../src/lifecycle.js';

async function makeLifecycle() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-lifecycle-'));
  const lifecycle = new Lifecycle({
    filePath: path.join(dir, 'lifecycle.json'),
    logger: null,
  });
  await lifecycle.init();
  return {
    dir,
    lifecycle,
    filePath: path.join(dir, 'lifecycle.json'),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

test('first start reports no downtime and marks the bridge running', async (t) => {
  const ctx = await makeLifecycle();
  t.after(ctx.cleanup);

  const result = await ctx.lifecycle.begin();
  assert.equal(result.unclean, false);
  assert.equal(result.downtimeMs, null);

  const record = JSON.parse(await fs.readFile(ctx.filePath, 'utf8'));
  assert.equal(record.running, true);
  assert.equal(record.pid, process.pid);
});

test('a graceful stop is measured as downtime on the next start', async (t) => {
  const ctx = await makeLifecycle();
  t.after(ctx.cleanup);

  await ctx.lifecycle.begin();
  await ctx.lifecycle.end('npm run stop');

  const stopped = JSON.parse(await fs.readFile(ctx.filePath, 'utf8'));
  assert.equal(stopped.running, false);
  assert.equal(stopped.stopReason, 'npm run stop');

  await new Promise((resolve) => setTimeout(resolve, 20));
  const next = await ctx.lifecycle.begin();
  assert.equal(next.unclean, false);
  assert.ok(next.downtimeMs >= 10, `downtime was ${next.downtimeMs}`);
});

test('an abrupt stop is reported as unclean using the last heartbeat', async (t) => {
  const ctx = await makeLifecycle();
  t.after(ctx.cleanup);

  const stale = {
    pid: 999_999,
    running: true,
    startedAt: Date.now() - 60_000,
    lastSeenAt: Date.now() - 30_000,
  };
  await fs.writeFile(ctx.filePath, JSON.stringify(stale), 'utf8');

  const result = await ctx.lifecycle.begin();
  assert.equal(result.unclean, true);
  assert.ok(result.downtimeMs >= 29_000, `downtime was ${result.downtimeMs}`);
});

test('stop requests are detected and cleared', async (t) => {
  const ctx = await makeLifecycle();
  t.after(ctx.cleanup);

  assert.equal(await ctx.lifecycle.stopRequested(), false);
  await fs.writeFile(
    path.join(ctx.dir, 'stop.request'),
    JSON.stringify({ requestedAt: new Date().toISOString() }),
    'utf8',
  );
  assert.equal(await ctx.lifecycle.stopRequested(), true);
  await ctx.lifecycle.clearStopRequest();
  assert.equal(await ctx.lifecycle.stopRequested(), false);
});
