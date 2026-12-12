import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../src/web.js';

async function startPanel() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-web-test-'));
  const uploads = path.join(root, 'uploads');
  await fs.mkdir(uploads);
  await fs.writeFile(path.join(uploads, 'photo.jpg'), Buffer.from([1, 2, 3, 4, 5, 6]));
  await fs.writeFile(path.join(uploads, 'photo café 🎉.jpg'), Buffer.from([9, 8, 7]));
  await fs.writeFile(path.join(uploads, 'notes.pdf'), Buffer.from('%PDF'));
  await fs.writeFile(path.join(root, 'secret.jpg'), Buffer.from('secret'));

  const calls = { clear: 0 };
  let messages = [];
  const server = await createWebServer({
    host: '127.0.0.1',
    port: 0,
    token: 'test-token',
    getState: () => ({ ok: true }),
    transcript: {
      list: () => messages,
      clear: () => {
        calls.clear += 1;
        messages = [];
      },
    },
    mediaDir: uploads,
    logger: null,
  });
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    root,
    calls,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}

test('media endpoint serves uploaded images and supports ranges', async () => {
  const panel = await startPanel();
  try {
    const url = `${panel.base}/api/media?name=photo.jpg&token=test-token`;
    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'image/jpeg');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual([...new Uint8Array(await full.arrayBuffer())], [1, 2, 3, 4, 5, 6]);

    const partial = await fetch(url, { headers: { range: 'bytes=1-3' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('content-range'), 'bytes 1-3/6');
    assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [2, 3, 4]);

    const unicode = await fetch(
      `${panel.base}/api/media?name=${encodeURIComponent('photo café 🎉.jpg')}&token=test-token`,
    );
    assert.equal(unicode.status, 200);
    assert.deepEqual([...new Uint8Array(await unicode.arrayBuffer())], [9, 8, 7]);
  } finally {
    await panel.close();
  }
});

test('clear endpoint wipes the transcript only for an authorized POST', async () => {
  const panel = await startPanel();
  try {
    const url = `${panel.base}/api/messages/clear?token=test-token`;

    const get = await fetch(url);
    assert.equal(get.status, 405);

    const noHeader = await fetch(url, { method: 'POST' });
    assert.equal(noHeader.status, 405);
    assert.equal(panel.calls.clear, 0);

    const ok = await fetch(url, {
      method: 'POST',
      headers: { 'x-requested-with': 'telecode' },
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true });
    assert.equal(panel.calls.clear, 1);

    const unauthorized = await fetch(`${panel.base}/api/messages/clear`, {
      method: 'POST',
      headers: { 'x-requested-with': 'telecode' },
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(panel.calls.clear, 1);
  } finally {
    await panel.close();
  }
});

test('media endpoint refuses traversal, documents and missing tokens', async () => {
  const panel = await startPanel();
  try {
    const traversal = await fetch(
      `${panel.base}/api/media?name=..%2Fsecret.jpg&token=test-token`,
    );
    assert.equal(traversal.status, 404);

    const document = await fetch(`${panel.base}/api/media?name=notes.pdf&token=test-token`);
    assert.equal(document.status, 404);

    const missing = await fetch(`${panel.base}/api/media?name=missing.jpg&token=test-token`);
    assert.equal(missing.status, 404);

    const unauthorized = await fetch(`${panel.base}/api/media?name=photo.jpg`);
    assert.equal(unauthorized.status, 401);
  } finally {
    await panel.close();
  }
});
