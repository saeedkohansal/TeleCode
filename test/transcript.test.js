import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Transcript } from '../src/transcript.js';

test('transcript appends, lists and survives a reload', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-transcript-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'transcript.jsonl');

  const first = new Transcript({ filePath });
  await first.init();
  first.append({ role: 'user', text: 'hello' });
  first.append({ role: 'assistant', text: 'hi', taskId: 'tsk_1' });
  first.append({ role: 'system', text: 'done' });

  assert.equal(first.list().length, 3);
  assert.equal(first.list(1)[0].text, 'done');
  assert.deepEqual(
    first.list().map((entry) => entry.id),
    [1, 2, 3],
  );

  const second = new Transcript({ filePath });
  await second.init();
  assert.equal(second.list().length, 3);
  assert.equal(second.list()[1].taskId, 'tsk_1');
  second.append({ role: 'user', text: 'again' });
  assert.equal(second.list().at(-1).id, 4);
});

test('transcript clear empties memory and the file but keeps ids unique', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-transcript-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'transcript.jsonl');

  const transcript = new Transcript({ filePath });
  await transcript.init();
  transcript.append({ role: 'user', text: 'first' });
  transcript.append({ role: 'assistant', text: 'second' });
  assert.equal(transcript.list().length, 2);

  transcript.clear();
  assert.equal(transcript.list().length, 0);
  assert.equal(await fs.readFile(filePath, 'utf8'), '');

  const next = transcript.append({ role: 'user', text: 'after clear' });
  assert.equal(next.id, 3);

  const reloaded = new Transcript({ filePath });
  await reloaded.init();
  assert.equal(reloaded.list().length, 1);
  assert.equal(reloaded.list()[0].text, 'after clear');
});

test('transcript rotates when the file grows beyond its byte budget', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-transcript-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'transcript.jsonl');
  const transcript = new Transcript({ filePath, limit: 5, maxBytes: 700 });
  await transcript.init();
  for (let index = 0; index < 30; index += 1) {
    transcript.append({ role: 'assistant', text: `message ${index} ${'x'.repeat(20)}` });
  }
  const raw = await fs.readFile(filePath, 'utf8');
  assert.ok(Buffer.byteLength(raw) <= 700, `file is ${Buffer.byteLength(raw)} bytes`);
  assert.ok(transcript.list(5).length <= 5);

  const reloaded = new Transcript({ filePath, limit: 5, maxBytes: 700 });
  await reloaded.init();
  assert.equal(reloaded.list(5).at(-1).text, `message 29 ${'x'.repeat(20)}`);
});

test('transcript ignores a torn final line and keeps the limit', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-transcript-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'transcript.jsonl');

  await fs.writeFile(
    filePath,
    `${JSON.stringify({ id: 1, role: 'user', text: 'ok' })}\n{"id":2,"role":`,
  );

  const transcript = new Transcript({ filePath, limit: 10 });
  await transcript.init();
  assert.equal(transcript.list().length, 1);
  assert.equal(transcript.list()[0].text, 'ok');
});
