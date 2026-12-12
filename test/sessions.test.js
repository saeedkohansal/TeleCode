import test from 'node:test';
import assert from 'node:assert/strict';
import { extractExchanges, listMcpServers, messageText, normalizeAgents, normalizeMcpServers, normalizeSessions } from '../src/sessions.js';

test('normalizeAgents keeps only switchable primary agents', () => {
  const agents = normalizeAgents({
    data: [
      { id: 'build', name: 'Build', mode: 'primary', hidden: false, description: 'Default' },
      { id: 'plan', name: 'Plan', mode: 'primary', description: 'Read-only' },
      { id: 'general', name: 'General', mode: 'subagent' },
      { id: 'title', name: 'Title', mode: 'primary', hidden: true },
      { name: 'Broken', mode: 'primary' },
    ],
  });
  assert.deepEqual(agents, [
    { id: 'build', name: 'Build', description: 'Default' },
    { id: 'plan', name: 'Plan', description: 'Read-only' },
  ]);
  assert.deepEqual(normalizeAgents({ data: [] }), []);
});

test('normalizeMcpServers unwraps the tagged status object', () => {
  const servers = normalizeMcpServers({
    location: { directory: 'D:\\work' },
    data: [
      { name: 'github', status: { status: 'connected' }, title: 'GitHub' },
      { name: 'freecad', status: { status: 'failed', error: 'Connection closed' } },
      { name: '' },
    ],
  });
  assert.deepEqual(servers, [
    { name: 'github', status: 'connected', error: null, title: 'GitHub' },
    { name: 'freecad', status: 'failed', error: 'Connection closed', title: null },
  ]);
  assert.deepEqual(normalizeMcpServers({ data: [] }), []);
});

test('normalizeSessions merges every project and sorts newest first', () => {
  const value = [
    {
      id: 'ses_b',
      title: 'B',
      projectID: 'p2',
      time: { updated: 100 },
      location: { directory: 'C:\\Two' },
    },
    {
      id: 'ses_a',
      title: 'A',
      projectID: 'p1',
      time: { created: 50 },
      location: { directory: 'C:\\One' },
    },
    { id: '', title: 'bad' },
    {
      id: 'ses_c',
      title: 'C',
      time: { updated: 300 },
      location: { directory: 'C:\\Three' },
    },
  ];

  assert.deepEqual(normalizeSessions(value), [
    { id: 'ses_c', title: 'C', directory: 'C:\\Three', projectID: '', updated: 300 },
    { id: 'ses_b', title: 'B', directory: 'C:\\Two', projectID: 'p2', updated: 100 },
    { id: 'ses_a', title: 'A', directory: 'C:\\One', projectID: 'p1', updated: 50 },
  ]);
});

test('normalizeSessions accepts the wrapped API shape and ignores junk', () => {
  assert.deepEqual(normalizeSessions({ data: [{ id: 'ses_x', title: 'X', time: { updated: 5 } }] }), [
    { id: 'ses_x', title: 'X', directory: '', projectID: '', updated: 5 },
  ]);
  assert.deepEqual(normalizeSessions(null), []);
  assert.deepEqual(normalizeSessions({ nope: true }), []);
});

test('messageText reads user text and assistant text parts only', () => {
  assert.equal(messageText({ type: 'user', text: ' hello \n' }), 'hello');
  assert.equal(
    messageText({
      type: 'assistant',
      content: [
        { type: 'reasoning', text: 'hidden' },
        { type: 'text', text: 'first' },
        { type: 'tool', tool: 'read' },
        { type: 'text', text: 'second' },
      ],
    }),
    'first\nsecond',
  );
  assert.equal(messageText({ type: 'idle' }), '');
  assert.equal(messageText({ type: 'assistant', content: 'raw' }), 'raw');
});

test('extractExchanges pairs prompts with answers and drops idle records', () => {
  const now = 1000;
  const messages = [
    { type: 'idle', time: { created: now + 4 } },
    { type: 'user', text: 'second question', time: { created: now + 3 } },
    { type: 'assistant', content: [{ type: 'text', text: 'second answer' }], time: { created: now + 3 } },
    { type: 'assistant', content: [{ type: 'text', text: 'final second answer' }], time: { created: now + 3 } },
    { type: 'user', text: 'first question', time: { created: now } },
    { type: 'assistant', content: [{ type: 'tool', tool: 'bash' }], time: { created: now + 1 } },
    { type: 'assistant', content: [{ type: 'text', text: 'first answer' }], time: { created: now + 1 } },
  ];

  assert.deepEqual(extractExchanges(messages, 6), [
    { user: 'first question', assistant: 'first answer' },
    { user: 'second question', assistant: 'final second answer' },
  ]);
});

test('extractExchanges keeps only the newest six exchanges', () => {
  const messages = [];
  for (let index = 0; index < 10; index += 1) {
    messages.push({ type: 'user', text: `q${index}`, time: { created: index * 2 } });
    messages.push({
      type: 'assistant',
      content: [{ type: 'text', text: `a${index}` }],
      time: { created: index * 2 + 1 },
    });
  }

  const exchanges = extractExchanges(messages, 6);
  assert.equal(exchanges.length, 6);
  assert.equal(exchanges[0].user, 'q4');
  assert.equal(exchanges[5].user, 'q9');
});

