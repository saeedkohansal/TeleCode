import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StateStore } from '../src/state.js';

async function makeStore() {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-opencode-state-'));
  const state = new StateStore({ stateDir });
  await state.init();
  return { state, stateDir };
}

test('settings and single queued tasks are persisted and removable', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  assert.deepEqual(await state.readSettings(), {});
  await state.saveSettings({ autoApprove: false });
  await state.saveSettings({ agent: 'plan' });
  assert.deepEqual(await state.readSettings(), { autoApprove: false, agent: 'plan' });

  const base = { chatId: 1, userId: 2, createdAt: new Date().toISOString() };
  await state.addTask({ ...base, id: 'tsk_aaaaaaaa', messageId: 1, text: 'first' });
  await state.addTask({ ...base, id: 'tsk_bbbbbbbb', messageId: 2, text: 'second' });
  const removed = await state.removeTaskAt(0);
  assert.equal(removed.id, 'tsk_aaaaaaaa');
  assert.deepEqual((await state.listQueue()).map((task) => task.id), ['tsk_bbbbbbbb']);
  assert.equal(await state.removeTaskAt(5), null);
});

test('workspace override and pinned status id are persisted', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  assert.equal(await state.readWorkspace(), null);
  const workspacePath = process.platform === 'win32' ? 'D:\\work' : '/work';
  await state.saveWorkspace(workspacePath);
  assert.equal(await state.readWorkspace(), workspacePath);
  await state.clearWorkspace();
  assert.equal(await state.readWorkspace(), null);

  assert.equal(await state.readPinnedStatus(), null);
  await state.savePinnedStatus(123);
  assert.equal(await state.readPinnedStatus(), 123);
});

test('offset is persisted', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  assert.equal(await state.readOffset(), null);
  await state.writeOffset(12345);
  assert.equal(await state.readOffset(), 12345);
});

test('queue is FIFO, deduplicated by message id and clearable', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  const base = {
    chatId: 1,
    userId: 2,
    createdAt: new Date().toISOString(),
  };

  await state.addTask({ ...base, id: 'tsk_11111111-1111-1111-1111-111111111111', text: 'first', messageId: 10 });
  await state.addTask({ ...base, id: 'tsk_22222222-2222-2222-2222-222222222222', text: 'second', messageId: 11 });
  // Replayed Telegram update: same chat + message id must not queue twice.
  await state.addTask({ ...base, id: 'tsk_33333333-3333-3333-3333-333333333333', text: 'first', messageId: 10 });

  assert.equal(await state.queueCount(), 2);
  assert.equal((await state.takeNextTask()).text, 'first');
  assert.equal((await state.takeNextTask()).text, 'second');
  assert.equal(await state.takeNextTask(), null);

  await state.addTask({ ...base, id: 'tsk_44444444-4444-4444-4444-444444444444', text: 'third', messageId: 12 });
  await state.clearQueue();
  assert.equal(await state.queueCount(), 0);
});

test('session id is saved, cleared and keeps the chosen model', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  await state.saveSession({
    sessionID: 'ses_abc',
    model: 'opencode/big-pickle',
    variant: 'high',
  });
  assert.deepEqual(
    {
      sessionID: (await state.readSession()).sessionID,
      model: (await state.readSession()).model,
      variant: (await state.readSession()).variant,
    },
    { sessionID: 'ses_abc', model: 'opencode/big-pickle', variant: 'high' },
  );

  // An empty string explicitly clears the variant and survives a reload.
  await state.saveSession({ variant: '' });
  assert.equal((await state.readSession()).variant, '');

  await state.clearSession();
  const session = await state.readSession();
  assert.equal(session.sessionID, null);
  assert.equal(session.model, 'opencode/big-pickle');
  assert.equal(session.variant, '');
});

test('outbox keeps failed replies until they are delivered or cleared', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  const item = {
    id: 'out_11111111-1111-1111-1111-111111111111',
    text: 'final answer',
    role: 'assistant',
    meta: { source: 'telegram' },
    createdAt: new Date().toISOString(),
  };
  await state.addOutbox(item);
  await state.addOutbox(item);
  assert.equal((await state.listOutbox()).length, 1);

  await state.addOutbox({ ...item, id: 'out_22222222-2222-2222-2222-222222222222', text: 'second' });
  assert.equal((await state.listOutbox()).length, 2);

  await state.removeOutbox(item.id);
  assert.deepEqual((await state.listOutbox()).map((entry) => entry.text), ['second']);

  await state.clearOutbox();
  assert.deepEqual(await state.listOutbox(), []);
});

test('the in-flight task is persisted until it is cleared', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  assert.equal(await state.readCurrentTask(), null);
  const task = {
    id: 'tsk_11111111-1111-1111-1111-111111111111',
    text: 'run me',
    messageId: 7,
    chatId: 8,
    userId: 9,
    createdAt: new Date().toISOString(),
  };
  await state.saveCurrentTask(task);
  assert.deepEqual(await state.readCurrentTask(), task);

  await assert.rejects(state.saveCurrentTask({ id: 'bad', text: 'x' }), /valid task id/);

  await state.clearCurrentTask();
  assert.equal(await state.readCurrentTask(), null);
});

test('a live foreign lock is refused and a stale lock is reclaimed', async (t) => {
  const { state, stateDir } = await makeStore();
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));

  await fs.writeFile(
    path.join(stateDir, 'bridge.lock'),
    JSON.stringify({ pid: process.ppid, startedAt: new Date().toISOString() }),
  );
  await assert.rejects(() => state.acquireLock(), /already running/);

  await fs.writeFile(
    path.join(stateDir, 'bridge.lock'),
    JSON.stringify({ pid: 999_999, startedAt: new Date().toISOString() }),
  );
  assert.equal(await state.acquireLock(), true);
  await state.releaseLock();
});
