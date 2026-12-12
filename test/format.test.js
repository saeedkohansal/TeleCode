import test from 'node:test';
import assert from 'node:assert/strict';
import { boldHeadingEntities, botCommands, creatorLinkEntities, formatInputs, formatTokens, formatUsage, helpText, renderAnswerHtml, statusText, telegramEntities } from '../src/format.js';

test('help lists the common commands and stays short', () => {
  const text = helpText();
  for (const command of [
    '/status',
    '/new',
    '/models',
    '/thinking',
    '/sessions',
    '/stop',
    '/web',
    '/modelinfo',
    '/workspace',
    '/agent',
    '/approve',
    '/queue',
    '/diff',
    '/export',
  ]) {
    assert.ok(text.includes(command), `help is missing ${command}`);
  }
  assert.ok(!text.includes('/whoami'), 'help still mentions /whoami');
  assert.ok(!text.includes('/ping'), 'help still mentions /ping');
  assert.ok(text.length < 1300, `help is too long (${text.length} chars)`);
  assert.ok(text.includes('/usage'), 'help is missing /usage');
  assert.ok(
    text.includes('made with 💚 by gilgeekify programming'),
    'help is missing the creator heart',
  );
});

test('heading lines get bold entities without touching the body', () => {
  const text = '🤖 TeleCode\n\nSend a message.';
  assert.deepEqual(boldHeadingEntities(text), [
    { type: 'bold', offset: 0, length: '🤖 TeleCode'.length },
  ]);
  // Only the first line, and only when it starts with an emoji.
  assert.equal(boldHeadingEntities('plain message\nmore'), null);
  assert.equal(boldHeadingEntities('Usage: /send <path>'), null);
  assert.equal(boldHeadingEntities(''), null);
  // Leading spaces are skipped so the bold run starts at the emoji.
  const indented = boldHeadingEntities('   🧠 Choose a model\nbody');
  assert.deepEqual(indented, [{ type: 'bold', offset: 3, length: '🧠 Choose a model'.length }]);
});

test('creator credit links the exact lowercase name to YouTube', () => {
  const text = '📊 TeleCode status\n\nmade with 💚 by gilgeekify programming';
  const entities = creatorLinkEntities(text);
  assert.deepEqual(entities, [
    {
      type: 'text_link',
      offset: text.indexOf('gilgeekify programming'),
      length: 'gilgeekify programming'.length,
      url: 'https://www.youtube.com/@gilgeekify',
    },
  ]);
  assert.equal(creatorLinkEntities('no credit here').length, 0);

  // Heading bold and creator link are combined into one entity list.
  const combined = telegramEntities(text);
  assert.equal(combined.length, 2);
  assert.equal(combined[0].type, 'bold');
  assert.equal(combined[1].type, 'text_link');
});

test('model input modalities are labeled for humans', () => {
  assert.equal(formatInputs(['text', 'image']), 'text, images');
  assert.equal(formatInputs(['text', 'audio', 'video', 'pdf']), 'text, voice/audio, video, PDF');
  assert.equal(formatInputs([]), 'unknown');
  assert.equal(formatInputs(null), 'unknown');
});

test('status text shows inputs and MCP states', () => {
  const text = statusText({
    busy: false,
    queueCount: 0,
    session: null,
    model: 'opencode/mimo',
    modelName: 'MiMo',
    variant: 'high',
    pid: 42,
    workspace: 'D:\\work',
    uptimeMs: 1000,
    inputs: ['text', 'audio'],
    mcp: [
      { name: 'github', status: 'connected', error: null },
      { name: 'freecad', status: 'failed', error: 'Connection closed' },
    ],
  });
  assert.ok(text.includes('Inputs: text, voice/audio'), text);
  assert.ok(text.includes('✅ github — connected'), text);
  assert.ok(text.includes('❌ freecad — failed: Connection closed'), text);
  assert.ok(text.includes('MCP servers: 2'), text);

  const none = statusText({
    busy: false,
    queueCount: 0,
    session: null,
    model: null,
    variant: null,
    pid: 1,
    workspace: '.',
    uptimeMs: 0,
    mcp: [],
  });
  assert.ok(none.includes('MCP servers: none configured'), none);
});

test('model answers render code, bold and links as safe Telegram HTML', () => {
  const rendered = renderAnswerHtml(
    [
      '## Result',
      '',
      'Use `npm test` and **keep it green**.',
      '',
      '```js',
      'const a = 1 < 2 && "ok";',
      '```',
      '',
      'See [the docs](https://example.test/a?b=1&c=2).',
    ].join('\n'),
  );
  assert.ok(rendered, 'expected HTML output');
  assert.equal(rendered.parseMode, 'HTML');
  assert.ok(rendered.text.includes('<b>Result</b>'), rendered.text);
  assert.ok(rendered.text.includes('<code>npm test</code>'), rendered.text);
  assert.ok(rendered.text.includes('<b>keep it green</b>'), rendered.text);
  assert.ok(
    rendered.text.includes('<pre><code class="language-js">const a = 1 &lt; 2 &amp;&amp; &quot;ok&quot;;</code></pre>'),
    rendered.text,
  );
  assert.ok(rendered.text.includes('<a href="https://example.test/a?b=1&amp;c=2">the docs</a>'), rendered.text);

  // Plain prose is left alone so it never goes through a parser.
  assert.equal(renderAnswerHtml('Just a normal answer.'), null);
  // Inline code must not be interpreted as bold.
  const codeOnly = renderAnswerHtml('Run `a ** b` now.');
  assert.ok(codeOnly.text.includes('<code>a ** b</code>'), codeOnly.text);
});

test('token counts are compact', () => {  assert.equal(formatTokens(0), '0');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12_345), '12.3k');
  assert.equal(formatTokens(123_456), '123k');
  assert.equal(formatTokens(1_234_567), '1.23M');
});

test('usage skips a zero cost and empty tokens', () => {
  assert.equal(formatUsage({}), '');
  assert.equal(formatUsage({ cost: 0, tokens: null }), '');
  assert.equal(formatUsage({ cost: 0.0123, tokens: null }), '$0.0123');
  assert.equal(
    formatUsage({ cost: 0.5, tokens: { input: 1200, output: 300 } }),
    '$0.5000 · 1.2k in / 300 out',
  );
});

test('bot commands satisfy the Telegram menu rules', () => {
  const commands = botCommands();
  const names = commands.map((entry) => entry.command);

  assert.ok(commands.length > 0 && commands.length <= 100, 'Telegram allows 1-100 commands');
  assert.equal(new Set(names).size, names.length, 'command names must be unique');
  for (const entry of commands) {
    assert.match(entry.command, /^[a-z0-9_]{1,32}$/, `bad command name: ${entry.command}`);
    assert.ok(
      typeof entry.description === 'string' &&
        entry.description.length >= 1 &&
        entry.description.length <= 256,
      `bad description for ${entry.command}`,
    );
  }

  for (const expected of ['start', 'help', 'status', 'new', 'models', 'thinking', 'sessions', 'stop', 'usage']) {
    assert.ok(names.includes(expected), `menu is missing /${expected}`);
  }
});
