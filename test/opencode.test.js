import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenCodeRunner, cleanOutput, normalizeProviderError, parseEvent } from '../src/opencode.js';
import { splitMessage } from '../src/format.js';

test('parseEvent reads NDJSON including a UTF-8 BOM and ignores junk', () => {
  const line = '{"type":"text","sessionID":"ses_1","part":{"id":"p1","text":"hello"}}';
  assert.equal(parseEvent(`\uFEFF${line}`).part.text, 'hello');
  assert.equal(parseEvent('not json'), null);
  assert.equal(parseEvent('   '), null);
  assert.equal(parseEvent('null'), null);
});

test('cleanOutput strips ANSI escape codes', () => {
  assert.equal(cleanOutput('\u001b[31merror\u001b[0m'), 'error');
});

test('structured provider errors are normalized for the bridge', () => {
  assert.deepEqual(
    normalizeProviderError({
      type: 'provider.no-route',
      message: 'Model unavailable: opencode/missing',
      status: 404,
      retryAfterMs: 1500,
    }),
    {
      type: 'provider.no-route',
      message: 'Model unavailable: opencode/missing',
      status: 404,
      retryAfterMs: 1500,
    },
  );
  assert.equal(normalizeProviderError(null), null);
  assert.equal(normalizeProviderError({}), null);
  assert.deepEqual(normalizeProviderError({ message: 'boom' }), {
    type: 'error',
    message: 'boom',
    status: null,
    retryAfterMs: null,
  });
});

test('runner builds session, model and auto-approve arguments', () => {
  const runner = new OpenCodeRunner({
    command: 'opencode',
    workspace: '.',
    autoApprove: true,
  });
  assert.deepEqual(runner.buildArgs({ sessionID: 'ses_abc', model: 'opencode/big-pickle' }), [
    'run',
    '--format',
    'json',
    '--auto',
    '--session',
    'ses_abc',
    '--model',
    'opencode/big-pickle',
  ]);

  const minimal = new OpenCodeRunner({ command: 'opencode', workspace: '.', autoApprove: false });
  assert.deepEqual(minimal.buildArgs({}), ['run', '--format', 'json']);
});

test('runner passes the agent and attached files through', () => {
  const runner = new OpenCodeRunner({
    command: 'opencode',
    workspace: '.',
    autoApprove: false,
    agent: 'plan',
  });
  assert.deepEqual(
    runner.buildArgs({ sessionID: 'ses_x', model: 'opencode/big-pickle', files: ['C:\\a b\\pic.png', ''] }),
    [
      'run',
      '--format',
      'json',
      '--agent',
      'plan',
      '--session',
      'ses_x',
      '--model',
      'opencode/big-pickle',
      '--file',
      'C:\\a b\\pic.png',
    ],
  );
});

test('splitMessage keeps every chunk under the limit and loses no text', () => {
  const text = Array.from({ length: 300 }, (_, index) => `line ${index} ${'x'.repeat(40)}`).join('\n');
  const chunks = splitMessage(text, 500);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 500, `chunk too long: ${chunk.length}`);
  assert.equal(chunks.join('').replace(/\s+/g, ''), text.replace(/\s+/g, ''));
});

test('splitMessage handles empty input', () => {
  assert.deepEqual(splitMessage('   '), []);
});
