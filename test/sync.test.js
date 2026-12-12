import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SessionSync, assistantText, userDisplay } from '../src/sync.js';

function message(id, type, created, extra = {}) {
  return { id, type, time: { created, ...(extra.time ?? {}) }, ...extra.data };
}

async function makeSync({ messages, paused = false }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-sync-'));
  const users = [];
  const assistants = [];
  const sync = new SessionSync({
    command: 'opencode',
    workspace: dir,
    filePath: path.join(dir, 'sync.json'),
    logger: null,
    getSessionId: () => 'ses_test',
    isPaused: () => paused.ref,
    onUser: async (_message, display) => users.push(display),
    onAssistant: async (_message, text) => assistants.push(text),
    fetchMessages: async () => messages.slice(),
  });
  await sync.init();
  return {
    sync,
    users,
    assistants,
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

test('assistantText joins only text parts and userDisplay lists files', () => {
  assert.equal(
    assistantText({
      content: [
        { type: 'text', text: ' first ' },
        { type: 'reasoning', text: 'hidden' },
        { type: 'text', text: 'second' },
      ],
    }),
    'first\n\nsecond',
  );
  assert.equal(assistantText({ content: [] }), '');
  assert.equal(
    userDisplay({ text: 'look', files: [{ name: 'a.pdf' }, { filename: 'b.txt' }] }),
    'look\n📎 a.pdf\n📎 b.txt',
  );
});

test('first tick baselines history, then forwards new user and completed assistant', async (t) => {
  const messages = [message('m1', 'user', 100, { data: { text: 'old' } })];
  const paused = { ref: false };
  const ctx = await makeSync({ messages, paused });
  t.after(ctx.cleanup);

  await ctx.sync.tick();
  assert.deepEqual(ctx.users, []);
  assert.deepEqual(ctx.assistants, []);

  messages.push(message('m2', 'user', 200, { data: { text: 'new prompt', files: [] } }));
  messages.push(
    message('m3', 'assistant', 300, {
      data: { content: [{ type: 'text', text: 'partial' }] },
    }),
  );
  await ctx.sync.tick();
  assert.deepEqual(ctx.users, ['new prompt']);
  assert.deepEqual(ctx.assistants, []);

  // The assistant finishes; it must now be forwarded exactly once.
  messages[2].time.completed = 350;
  messages.push(message('m4', 'idle', 400, { data: {} }));
  await ctx.sync.tick();
  assert.deepEqual(ctx.assistants, ['partial']);

  await ctx.sync.tick();
  assert.deepEqual(ctx.users, ['new prompt']);
  assert.deepEqual(ctx.assistants, ['partial']);
});

test('pause prevents forwarding and resumes cleanly', async (t) => {
  const messages = [message('m1', 'user', 100, { data: { text: 'old' } })];
  const paused = { ref: false };
  const ctx = await makeSync({ messages, paused });
  t.after(ctx.cleanup);

  await ctx.sync.tick();

  paused.ref = true;
  messages.push(message('m2', 'user', 200, { data: { text: 'while busy' } }));
  await ctx.sync.tick();
  assert.deepEqual(ctx.users, []);

  paused.ref = false;
  await ctx.sync.tick();
  assert.deepEqual(ctx.users, ['while busy']);
});

test('a zero baseline resets instead of replaying history', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-sync-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'sync.json');
  await fs.writeFile(
    filePath,
    JSON.stringify({ sessionID: 'ses_test', lastCreated: 0, seen: [] }),
  );

  const users = [];
  const assistants = [];
  const sync = new SessionSync({
    command: 'opencode',
    workspace: dir,
    filePath,
    logger: null,
    getSessionId: () => 'ses_test',
    isPaused: () => false,
    onUser: async (_message, display) => users.push(display),
    onAssistant: async (_message, text) => assistants.push(text),
    fetchMessages: async () => [
      message('m1', 'user', 100, { data: { text: 'history' } }),
      message('m2', 'assistant', 200, {
        time: { completed: 210 },
        data: { content: [{ type: 'text', text: 'old answer' }] },
      }),
    ],
  });

  await sync.init();
  await sync.tick();
  assert.deepEqual(users, []);
  assert.deepEqual(assistants, []);
  assert.equal(sync.lastCreated, 200);
});

test('a failed forward keeps earlier progress so messages are not replayed', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-sync-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const messages = [message('m1', 'user', 100, { data: { text: 'old' } })];
  const users = [];
  const assistants = [];
  let failAssistant = false;

  const sync = new SessionSync({
    command: 'opencode',
    workspace: dir,
    filePath: path.join(dir, 'sync.json'),
    logger: null,
    getSessionId: () => 'ses_test',
    isPaused: () => false,
    onUser: async (_message, display) => users.push(display),
    onAssistant: async (_message, text) => {
      if (failAssistant) throw new Error('telegram down');
      assistants.push(text);
    },
    fetchMessages: async () => messages.slice(),
  });

  await sync.init();
  await sync.tick();

  messages.push(message('m2', 'user', 200, { data: { text: 'new' } }));
  messages.push(
    message('m3', 'assistant', 300, {
      time: { completed: 310 },
      data: { content: [{ type: 'text', text: 'answer' }] },
    }),
  );

  failAssistant = true;
  await assert.rejects(sync.tick(), /telegram down/);
  assert.deepEqual(users, ['new']);
  assert.deepEqual(assistants, []);

  failAssistant = false;
  await sync.tick();
  // The already-delivered prompt must not be forwarded twice.
  assert.deepEqual(users, ['new']);
  assert.deepEqual(assistants, ['answer']);
});

test('persisted baseline prevents replay after a restart', async (t) => {
  const messages = [message('m1', 'user', 100, { data: { text: 'old' } })];
  const paused = { ref: false };
  const ctx = await makeSync({ messages, paused });
  t.after(ctx.cleanup);

  await ctx.sync.tick();

  messages.push(message('m2', 'user', 200, { data: { text: 'new' } }));
  messages.push(
    message('m3', 'assistant', 300, {
      time: { completed: 310 },
      data: { content: [{ type: 'text', text: 'answer' }] },
    }),
  );
  await ctx.sync.tick();
  assert.deepEqual(ctx.users, ['new']);
  assert.deepEqual(ctx.assistants, ['answer']);

  const users = [];
  const assistants = [];
  const restarted = new SessionSync({
    command: 'opencode',
    workspace: ctx.dir,
    filePath: path.join(ctx.dir, 'sync.json'),
    logger: null,
    getSessionId: () => 'ses_test',
    isPaused: () => false,
    onUser: async (_message, display) => users.push(display),
    onAssistant: async (_message, text) => assistants.push(text),
    fetchMessages: async () => messages.slice(),
  });
  await restarted.init();
  await restarted.tick();
  assert.deepEqual(users, []);
  assert.deepEqual(assistants, []);
});
