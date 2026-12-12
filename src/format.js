export function truncate(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function splitMessage(text, max = 4000) {
  const value = String(text ?? '').trim();
  if (!value) return [];
  const chunks = [];
  let rest = value;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/**
 * Telegram bold entities for the heading line of an outbound message.
 *
 * Bot UI messages start each section with an emoji-led title (`🤖 TeleCode`,
 * `🧠 Choose a model`, …). Bolding only that first line keeps model answers and
 * code untouched, and Telegram entities avoid escaping the rest of the text.
 * Offsets are UTF-16 code units, which is exactly what JavaScript strings and
 * the Bot API both use.
 */
export function boldHeadingEntities(text) {
  const value = String(text ?? '');
  const newline = value.indexOf('\n');
  const end = newline === -1 ? value.length : newline;
  const line = value.slice(0, end);
  if (!line.trim()) return null;
  if (!/^\p{Extended_Pictographic}/u.test(line.trimStart())) return null;
  const offset = line.length - line.trimStart().length;
  return [{ type: 'bold', offset, length: line.length - offset }];
}

export const CREATOR_NAME = 'gilgeekify programming';
export const CREATOR_URL = 'https://www.youtube.com/@gilgeekify';

/** Bold entities for every occurrence of the creator name (rendered as a link). */
export function creatorLinkEntities(text) {
  const value = String(text ?? '');
  const entities = [];
  let index = value.indexOf(CREATOR_NAME);
  while (index !== -1) {
    entities.push({
      type: 'text_link',
      offset: index,
      length: CREATOR_NAME.length,
      url: CREATOR_URL,
    });
    index = value.indexOf(CREATOR_NAME, index + CREATOR_NAME.length);
  }
  return entities;
}

/** All entities for one outbound Telegram message: heading bold + creator link. */
export function telegramEntities(text, { boldHeading = true } = {}) {
  const entities = [];
  if (boldHeading) {
    const bold = boldHeadingEntities(text);
    if (bold) entities.push(...bold);
  }
  entities.push(...creatorLinkEntities(text));
  return entities.length ? entities : null;
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const TOKEN_OPEN = '\uE000';
const TOKEN_CLOSE = '\uE001';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

/**
 * Inline markdown for a model answer: `code`, **bold**, [links](https://…)
 * and # headings. The text is escaped first, so nothing the model writes can
 * break Telegram's HTML parser; inline code is stashed so its content is never
 * interpreted as markdown.
 */
function renderInline(raw) {
  const code = [];
  const withTokens = String(raw).replace(/`([^`\n]+)`/g, (_match, body) => {
    code.push(`<code>${escapeHtml(body)}</code>`);
    return `${TOKEN_OPEN}${code.length - 1}${TOKEN_CLOSE}`;
  });

  let out = escapeHtml(withTokens);
  out = out.replace(/\*\*([^*\n][^*]*?)\*\*/g, '<b>$1</b>');
  out = out.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2">$1</a>',
  );
  out = out
    .split('\n')
    .map((line) => {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      return heading ? `<b>${heading[1]}</b>` : line;
    })
    .join('\n');
  out = out.replace(
    new RegExp(`${TOKEN_OPEN}(\\d+)${TOKEN_CLOSE}`, 'g'),
    (_match, index) => code[Number(index)],
  );
  return out;
}

/**
 * Renders a model answer as Telegram-safe HTML with fenced code blocks,
 * inline code, bold text, headings and links.
 *
 * Returns `{ text, parseMode }` when formatting applies, or `null` when the
 * answer is already plain, so ordinary prose is never sent through a parser.
 */
export function renderAnswerHtml(text) {
  const value = String(text ?? '');
  if (!value.trim()) return null;
  const looksFormatted =
    value.includes('```') ||
    value.includes('`') ||
    value.includes('**') ||
    /(^|\n)#{1,6}\s/.test(value) ||
    /\[[^\]\n]+\]\(https?:\/\//.test(value);
  if (!looksFormatted) return null;

  const fence = /```([A-Za-z0-9_+.#-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let out = '';
  let last = 0;
  let match;
  while ((match = fence.exec(value))) {
    out += renderInline(value.slice(last, match.index));
    const language = match[1].trim();
    const body = escapeHtml(match[2].replace(/\s+$/, ''));
    out += language
      ? `<pre><code class="language-${language}">${body}</code></pre>`
      : `<pre>${body}</pre>`;
    last = match.index + match[0].length;
  }
  out += renderInline(value.slice(last));

  return { text: out, parseMode: 'HTML' };
}

export function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

export function formatUptime(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Compact token counts: 950, 12.3k, 1.20M. */
export function formatTokens(count) {
  const value = Number(count) || 0;
  if (value < 1000) return String(value);
  if (value < 1_000_000) {
    const scaled = value / 1000;
    return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(1)}k`;
  }
  return `${(value / 1_000_000).toFixed(2)}M`;
}

/**
 * One-line usage summary for a task or session. Cost is omitted when the model
 * is free; token counts are omitted when the provider did not report them.
 */
export function formatUsage({ cost = 0, tokens = null } = {}) {
  const parts = [];
  const money = Number(cost) || 0;
  if (money > 0) parts.push(`$${money.toFixed(4)}`);
  if (tokens && (Number(tokens.input) || Number(tokens.output))) {
    parts.push(`${formatTokens(tokens.input)} in / ${formatTokens(tokens.output)} out`);
  }
  return parts.join(' · ');
}

export function helpText() {
  return [
    '🤖 TeleCode',
    '',
    'Send a message, photo, voice or file and I will run it with OpenCode.',
    '',
    '📊 /status       state, queue, model and MCP servers',
    '🆕 /new          start a fresh session',
    '🧠 /models       choose a model with buttons',
    '🔎 /modelinfo    inputs and details of the active model',
    '💡 /thinking     reasoning level with buttons',
    '📁 /workspace    show or change the OpenCode workspace',
    '🤖 /agent        switch between build and plan',
    '🔐 /approve      auto-approve tools on or off',
    '📋 /queue        view or clear queued messages',
    '🔍 /diff         show what changed in the workspace',
    '🧾 /export       download this chat as Markdown',
    '🗂 /sessions     link a recent session',
    '🛑 /stop         cancel the current task',
    '🌐 /web          open the web panel',
    '📈 /usage        token and cost usage',
    '',
    'Advanced: /send <path> · /session <id> · /model <id>',
    '',
    'Tip: tap the buttons below — no typing needed.',
    '',
    'made with 💚 by gilgeekify programming',
  ].join('\n');
}

/**
 * Every command the bridge accepts, in the shape Telegram's setMyCommands
 * expects. This is what makes the "/" suggestion menu appear in the chat.
 * Telegram limits a command name to 1-32 characters of a-z, 0-9 and "_".
 */
export function botCommands() {
  return [
    { command: 'start', description: 'Open the main menu' },
    { command: 'help', description: 'Show commands and buttons' },
    { command: 'status', description: 'Live state, queue and model' },
    { command: 'new', description: 'Start a fresh session' },
    { command: 'models', description: 'Choose a model with buttons' },
    { command: 'model', description: 'Set a model by id' },
    { command: 'modelinfo', description: 'Inputs and details of the active model' },
    { command: 'thinking', description: 'Set the reasoning level' },
    { command: 'workspace', description: 'Show or change the OpenCode workspace' },
    { command: 'agent', description: 'Switch between build and plan' },
    { command: 'approve', description: 'Turn auto-approve on or off' },
    { command: 'queue', description: 'View or clear queued messages' },
    { command: 'diff', description: 'Show what changed in the workspace' },
    { command: 'export', description: 'Download this chat as Markdown' },
    { command: 'sessions', description: 'Link a recent session' },
    { command: 'session', description: 'Link a session by id' },
    { command: 'stop', description: 'Cancel the current task' },
    { command: 'send', description: 'Send a workspace file' },
    { command: 'web', description: 'Show the web panel URL' },
    { command: 'usage', description: 'Token and cost usage' },
    { command: 'whoami', description: 'Show your chat and user id' },
    { command: 'ping', description: 'Check that the bridge is alive' },
  ];
}

const INPUT_LABELS = {
  text: 'text',
  image: 'images',
  audio: 'voice/audio',
  video: 'video',
  pdf: 'PDF',
};

/** Human labels for a model's supported input modalities. */
export function formatInputs(inputs) {
  const list = Array.isArray(inputs) ? inputs.map((item) => String(item).trim()) : [];
  if (!list.length) return 'unknown';
  return list.map((item) => INPUT_LABELS[item] || item).join(', ');
}

const MCP_ICONS = {
  connected: '✅',
  pending: '⏳',
  disabled: '⚪',
  failed: '❌',
  needs_auth: '🔑',
};

export function formatMcpServers(servers, error = null) {
  if (error) return [`MCP servers: unavailable (${error})`];
  const list = Array.isArray(servers) ? servers : null;
  if (!list) return [];
  if (!list.length) return ['MCP servers: none configured'];
  const lines = [`MCP servers: ${list.length}`];
  for (const server of list.slice(0, 8)) {
    const icon = MCP_ICONS[server.status] || '•';
    const detail = server.error ? `: ${server.error}` : '';
    lines.push(`  ${icon} ${server.name} — ${server.status}${detail}`);
  }
  if (list.length > 8) lines.push(`  …and ${list.length - 8} more`);
  return lines;
}

export function statusText({
  busy,
  queueCount,
  session,
  model,
  modelName,
  variant,
  pid,
  workspace,
  uptimeMs,
  webUrl,
  syncTui,
  syncIntervalMs,
  inputs = null,
  mcp = null,
  mcpError = null,
  agent = null,
  autoApprove = null,
}) {
  const modelLabel = modelName ? `${modelName} (${model || 'default'})` : model || 'default';
  const lines = [
    '📊 TeleCode status',
    '',
    `State: ${busy ? '🟠 working' : '🟢 idle'}`,
    `Queued messages: ${queueCount}`,
    `Session: ${session || 'new (not started yet)'}`,
    `Model: ${modelLabel}`,
    `Inputs: ${formatInputs(inputs)}`,
    `Thinking: ${variant || 'default'}`,
    `Agent: ${agent || 'build'}`,
    `Auto-approve: ${autoApprove === null ? 'unknown' : autoApprove ? 'on' : 'off'}`,
    `Workspace: ${workspace}`,
    `Process: pid ${pid}, up ${formatDuration(uptimeMs)}`,
    `TUI sync: ${syncTui ? `on · every ${Math.round((syncIntervalMs || 0) / 1000)}s` : 'off'}`,
  ];
  lines.push(...formatMcpServers(mcp, mcpError));
  if (webUrl) lines.push(`Web panel: ${webUrl}`);
  return lines.join('\n');
}

/** The pinned Telegram message: the model, reasoning level and workspace. */
export function pinnedStatusText({ model, modelName, variant, workspace, agent = null, autoApprove = null }) {
  const modelLabel = modelName ? `${modelName} (${model || 'default'})` : model || 'OpenCode default';
  const lines = [
    '📌 TeleCode',
    `Model: ${modelLabel}`,
    `Thinking: ${variant || 'default'}`,
    `Agent: ${agent || 'build'} · approve: ${autoApprove === null ? '?' : autoApprove ? 'on' : 'off'}`,
    `Workspace: ${workspace}`,
    '',
    'made with 💚 by gilgeekify programming',
  ];
  return lines.join('\n');
}

/** Detailed capability view for the active model. */
export function modelInfoText({ base, variant, info, inputs = null, outputs = null }) {
  const levels = info?.variants ?? [];
  const lines = [
    '🔎 Active model',
    `Name: ${info?.name ?? base ?? 'OpenCode default'}`,
    `ID: ${base || 'OpenCode default'}`,
    `Thinking: ${variant || 'default'}`,
    `Inputs: ${formatInputs(inputs ?? info?.inputs ?? [])}`,
    `Outputs: ${formatInputs(outputs ?? info?.outputs ?? [])}`,
  ];
  if (info) {
    lines.push(
      `Tools: ${info.tools ? 'yes' : 'no'}`,
      `Context: ${info.context ? `${info.context.toLocaleString('en-US')} tokens` : 'unknown'}`,
      `Cost: ${info.free ? 'free' : 'paid'}`,
      `Status: ${info.status || 'unknown'}`,
    );
  }
  lines.push(
    `Variants: ${levels.length ? levels.join(', ') : 'none'}`,
    '',
    'Use /models to switch models and /thinking to change the level.',
  );
  return lines.join('\n');
}

export function modelStatusText({ base, variant, info }) {
  const levels = info?.variants ?? [];
  return [
    '🧠 Active model',
    `Name: ${info?.name ?? base ?? 'OpenCode default'}`,
    `ID: ${base || 'OpenCode default'}`,
    `Inputs: ${formatInputs(info?.inputs ?? [])}`,
    `Thinking: ${variant || 'default'}`,
    `Variants: ${levels.length ? levels.join(', ') : 'none'}`,
    '',
    'Use /models to list every model.',
    'Switch with /model provider/model or /model provider/model#variant.',
  ].join('\n');
}

export function modelsText(models, activeBase) {
  const lines = [`🧩 Available models (${models.length})`, ''];
  for (const model of models) {
    const active = activeBase && model.id === activeBase ? '  ✅ active' : '';
    const levels = model.variants.length ? ` · thinking: ${model.variants.join('/')}` : '';
    const inputs = ` · inputs: ${formatInputs(model.inputs ?? [])}`;
    lines.push(`${model.id} — ${model.name}${inputs}${levels}${active}`);
  }
  lines.push('', 'Switch with /model <id>.');
  return lines.join('\n');
}

export function thinkingText({ base, variant, info }) {
  const levels = info?.variants ?? [];
  const lines = [
    '🧠 Thinking level',
    `Model: ${info?.name ?? base ?? 'OpenCode default'} (${base || 'default'})`,
    `Inputs: ${formatInputs(info?.inputs ?? [])}`,
    `Current: ${variant || 'default'}`,
  ];
  if (!levels.length) {
    lines.push('Available: none — this model exposes no thinking levels.');
  } else {
    lines.push(`Available: ${levels.join(', ')}`);
    lines.push('Change with /thinking <level>. Use /thinking default to reset.');
    if (levels.includes('none')) {
      lines.push('Use /thinking none (or /thinking off) to disable thinking.');
    }
  }
  return lines.join('\n');
}
