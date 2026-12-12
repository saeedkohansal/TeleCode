import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TelegramClient } from '../src/telegram.js';

async function withTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tg-telegram-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function stubFetch(t, impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => {
    globalThis.fetch = original;
  });
}

test('sendMessage forwards and omits an inline keyboard', async (t) => {
  const calls = [];
  stubFetch(t, async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const keyboard = { inline_keyboard: [[{ text: 'Menu', callback_data: 'menu:help' }]] };

  await client.sendMessage({ chatId: 1, text: 'hi', replyMarkup: keyboard });
  assert.deepEqual(calls[0].reply_markup, keyboard);

  await client.sendMessage({ chatId: 1, text: 'plain' });
  assert.equal('reply_markup' in calls[1], false);
  assert.equal('entities' in calls[1], false);

  await client.sendMessage({ chatId: 1, text: '🤖 TeleCode\nworkspace ready' });
  assert.deepEqual(calls[2].entities, [
    { type: 'bold', offset: 0, length: '🤖 TeleCode'.length },
  ]);

  await client.sendMessage({ chatId: 1, text: '🤖 TeleCode', boldHeading: false });
  assert.equal('entities' in calls[3], false);

  await client.sendMessage({ chatId: 1, text: 'by gilgeekify programming' });
  assert.deepEqual(calls[4].entities, [
    {
      type: 'text_link',
      offset: 3,
      length: 'gilgeekify programming'.length,
      url: 'https://www.youtube.com/@gilgeekify',
    },
  ]);
});

test('a raw HTML answer falls back to plain text if Telegram rejects the markup', async (t) => {
  const calls = [];
  stubFetch(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: 400,
          description: "Bad Request: can't parse entities: unsupported start tag",
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const result = await client.sendMessage({
    chatId: 1,
    text: '<b>broken',
    parseMode: 'HTML',
    fallbackText: '**broken**',
  });
  assert.equal(result.message_id, 7);
  assert.equal(calls[0].parse_mode, 'HTML');
  assert.equal('entities' in calls[0], false);
  assert.equal('parse_mode' in calls[1], false);
  assert.equal(calls[1].text, '**broken**');
});

test('editMessageText can add and clear an inline keyboard', async (t) => {
  const calls = [];
  stubFetch(t, async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });

  await client.editMessageText({
    chatId: 1,
    messageId: 2,
    text: 'menu',
    replyMarkup: { inline_keyboard: [] },
  });
  assert.deepEqual(calls[0].reply_markup, { inline_keyboard: [] });

  await client.editMessageText({ chatId: 1, messageId: 2, text: 'done' });
  assert.equal('reply_markup' in calls[1], false);
});

test('downloadFile streams the body to disk', async (t) => {
  const dir = await withTempDir(t);
  stubFetch(t, async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const destination = path.join(dir, 'image.bin');
  const result = await client.downloadFile('photos/file.bin', destination);

  assert.equal(result.size, 4);
  assert.deepEqual([...(await fs.readFile(destination))], [1, 2, 3, 4]);
  assert.equal((await fs.readdir(dir)).length, 1, 'the temporary file is renamed away');
});

test('downloadFile aborts when the declared size is too large', async (t) => {
  const dir = await withTempDir(t);
  stubFetch(
    t,
    async () =>
      new Response(new Uint8Array(64), {
        status: 200,
        headers: { 'content-length': '64' },
      }),
  );

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const destination = path.join(dir, 'big.bin');
  await assert.rejects(
    client.downloadFile('documents/big.bin', destination, { maxBytes: 10 }),
    /larger than the configured upload limit/,
  );
  await assert.rejects(fs.stat(destination), /ENOENT/);
});

test('downloadFile stops a chunked body that crosses the limit', async (t) => {
  const dir = await withTempDir(t);
  stubFetch(t, async () => new Response(new Uint8Array(64), { status: 200 }));

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const destination = path.join(dir, 'chunked.bin');
  await assert.rejects(
    client.downloadFile('documents/chunked.bin', destination, { maxBytes: 10 }),
    /larger than the configured upload limit/,
  );
  assert.equal((await fs.readdir(dir)).length, 0, 'the partial file is removed');
});

test('setMyCommands registers a chat-scoped menu', async (t) => {
  const calls = [];
  stubFetch(t, async (_url, init) => {
    calls.push({ body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  const commands = [{ command: 'start', description: 'Open the main menu' }];
  await client.setMyCommands(commands, { chatId: 123 });

  assert.deepEqual(calls[0].body, {
    commands,
    scope: { type: 'chat', chat_id: 123 },
  });
});

test('downloadFile reports a failed body as a network error', async (t) => {
  const dir = await withTempDir(t);
  const body = new ReadableStream({
    start(controller) {
      controller.error(new Error('socket closed'));
    },
  });
  stubFetch(t, async () => new Response(body, { status: 200 }));

  const client = new TelegramClient({ token: 'token', apiBase: 'https://example.test' });
  await assert.rejects(
    client.downloadFile('documents/file.bin', path.join(dir, 'file.bin')),
    /network|socket closed/i,
  );
});
