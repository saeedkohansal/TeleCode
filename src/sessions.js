import { spawn, spawnSync } from 'node:child_process';

function winQuote(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

export function runJson({ command, args, workspace, timeoutMs = 15_000 }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child =
        process.platform === 'win32'
          ? // With shell:true Node concatenates args, so quote them ourselves
            // or characters like & in a URL query would be interpreted by cmd.
            spawn([command, ...args].map(winQuote).join(' '), {
              cwd: workspace,
              shell: true,
              windowsHide: true,
            })
          : spawn(command, args, {
              cwd: workspace,
              windowsHide: true,
            });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree(child.pid);
      reject(new Error(`${command} ${args[0]} ${args[1] ?? ''} timed out`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 2_000_000) stdout = stdout.slice(-2_000_000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
    });

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `opencode exited ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || 'null'));
      } catch {
        reject(new Error('opencode returned invalid JSON'));
      }
    });
  });
}

/** Message text from a `/api/session/<id>/message` record. */
export function messageText(message) {
  if (!message) return '';
  if (message.type === 'user') return String(message.text ?? '').trim();
  if (message.type === 'assistant') {
    if (typeof message.content === 'string') return message.content.trim();
    if (Array.isArray(message.content)) {
      return message.content
        .filter((part) => part?.type === 'text' && part.text)
        .map((part) => String(part.text))
        .join('\n')
        .trim();
    }
  }
  return '';
}

/**
 * Turns raw session messages into the last `limit` prompt/answer exchanges,
 * oldest first. OpenCode also records `idle` markers and multiple assistant
 * steps per turn; only text parts count, and the newest assistant text is kept.
 */
export function extractExchanges(messages, limit = 6) {
  const sorted = (Array.isArray(messages) ? messages : [])
    .filter((message) => message && (message.type === 'user' || message.type === 'assistant'))
    .sort(
      (a, b) =>
        (Number(a.time?.created) || 0) - (Number(b.time?.created) || 0),
    );

  const exchanges = [];
  let current = null;
  for (const message of sorted) {
    const text = messageText(message);
    if (message.type === 'user') {
      current = { user: text, assistant: '' };
      exchanges.push(current);
      continue;
    }
    if (!text) continue;
    if (!current) {
      current = { user: '', assistant: text };
      exchanges.push(current);
      continue;
    }
    // A turn can produce several assistant records; the last text is the answer.
    current.assistant = text;
  }

  return exchanges.filter((exchange) => exchange.user || exchange.assistant).slice(-limit);
}

/**
 * Normalizes `/api/session` records into the shape the menus use. The API is
 * global (all projects), unlike `opencode session list`, which only reports the
 * current workspace.
 */
export function normalizeSessions(value) {
  const items = Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : [];
  return items
    .map((item) => ({
      id: String(item?.id ?? '').trim(),
      title: String(item?.title ?? '').trim(),
      directory: String(item?.location?.directory ?? '').trim(),
      projectID: String(item?.projectID ?? '').trim(),
      updated:
        Number(item?.time?.updated ?? 0) ||
        Number(item?.time?.created ?? 0) ||
        0,
    }))
    .filter((item) => item.id)
    .sort((a, b) => b.updated - a.updated);
}

/** Every top-level OpenCode session across all projects, newest first. */export async function listAllSessions({ command, workspace, timeoutMs = 30_000 }) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', '/api/session'],
  });
  return normalizeSessions(value);
}

/** List recent top-level OpenCode sessions for the workspace. */
export async function listSessions({ command, workspace, limit = 10, timeoutMs = 15_000 }) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['session', 'list', '--format', 'json', '--max-count', String(limit)],
  });
  return Array.isArray(value) ? value : [];
}

/** Read a session's recent messages through the OpenCode HTTP API. */
export async function fetchSessionMessages({
  command,
  workspace,
  sessionId,
  limit = 100,
  timeoutMs = 15_000,
}) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: [
      'api',
      'get',
      `/api/session/${encodeURIComponent(sessionId)}/message?order=desc&limit=${limit}`,
    ],
  });
  return Array.isArray(value?.data) ? value.data : [];
}

/**
 * Lists the primary (switchable) OpenCode agents for a workspace. Subagents and
 * hidden internal agents such as title/summary are filtered out.
 */
export function normalizeAgents(value) {
  const items = Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : [];
  return items
    .filter((item) => item && item.mode === 'primary' && item.hidden !== true)
    .map((item) => ({
      id: String(item.id ?? '').trim(),
      name: String(item.name ?? item.id ?? '').trim(),
      description: String(item.description ?? '').trim(),
    }))
    .filter((agent) => agent.id);
}

export async function listAgents({ command, workspace, timeoutMs = 15_000 }) {
  const query = new URLSearchParams({ 'location[directory]': workspace });
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', `/api/agent?${query.toString()}`],
  });
  return normalizeAgents(value);
}

/**
 * Normalizes `GET /api/mcp` into `{ name, status, error, title }` records.
 * OpenCode returns `status` as a tagged object, e.g. `{status: "connected"}`
 * or `{status: "failed", error: "..."}`.
 */
export function normalizeMcpServers(value) {
  const items = Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : [];
  return items
    .map((item) => {
      const status = item?.status && typeof item.status === 'object' ? item.status : {};
      return {
        name: String(item?.name ?? '').trim(),
        status: String(status.status ?? item?.status ?? 'unknown').trim() || 'unknown',
        error: typeof status.error === 'string' ? status.error.trim() : null,
        title: String(item?.title ?? '').trim() || null,
      };
    })
    .filter((server) => server.name);
}

/**
 * Lists the MCP servers configured for a workspace and their live status.
 * The location is passed explicitly because `opencode api` otherwise queries
 * the server's default (home) directory, not the bridge workspace.
 */
export async function listMcpServers({ command, workspace, timeoutMs = 15_000 }) {
  const query = new URLSearchParams({ 'location[directory]': workspace });
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', `/api/mcp?${query.toString()}`],
  });
  return normalizeMcpServers(value);
}
