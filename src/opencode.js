import { spawn, spawnSync } from 'node:child_process';

const MAX_STDERR = 20_000;
const ANSI = /\u001b\[[0-9;]*m/g;

export function cleanOutput(text) {
  return String(text ?? '').replace(ANSI, '');
}

/**
 * Normalizes the structured error event `opencode run --format json` emits,
 * e.g. {"type":"error","error":{"type":"provider.no-route",...}}. Without this
 * the process exits non-zero with empty stderr and the bridge can only report
 * "no output".
 */
export function normalizeProviderError(error) {
  if (!error || typeof error !== 'object') return null;
  const message = String(error.message ?? error.name ?? '').trim();
  const type = String(error.type ?? '').trim();
  if (!message && !type) return null;
  return {
    type: type || 'error',
    message: message || 'OpenCode reported an error.',
    status: Number.isInteger(error.status) ? error.status : null,
    retryAfterMs: Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : null,
  };
}

/** Parse one NDJSON line from `opencode run --format json`. */
export function parseEvent(line) {
  const value = String(line ?? '').replace(/^\uFEFF/, '').trim();
  if (!value) return null;
  try {
    const event = JSON.parse(value);
    return event && typeof event === 'object' ? event : null;
  } catch {
    return null;
  }
}

/**
 * Quote one token for `cmd.exe`. Node deprecates passing an args array together
 * with `shell: true`, so on Windows we build the command line ourselves.
 */
function shellQuote(value) {
  const text = String(value);
  return /[\s"&|<>^()]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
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

/**
 * Runs one prompt through `opencode run --format json`, streams parsed events
 * to the caller, and returns the final text, session id and usage.
 */
export class OpenCodeRunner {
  constructor({ command, workspace, autoApprove = true, agent = null, logger }) {
    this.command = command;
    this.workspace = workspace;
    this.autoApprove = autoApprove;
    this.agent = agent;
    this.logger = logger;
    this.child = null;
    this.cancelled = false;
  }

  get running() {
    return Boolean(this.child);
  }

  cancel() {
    this.cancelled = true;
    if (this.child) {
      killTree(this.child.pid);
      return true;
    }
    return false;
  }

  buildArgs({ sessionID, model, files = [] }) {
    const args = ['run', '--format', 'json'];
    if (this.autoApprove) args.push('--auto');
    if (this.agent) args.push('--agent', this.agent);
    if (sessionID) args.push('--session', sessionID);
    if (model) args.push('--model', model);
    for (const file of Array.isArray(files) ? files : []) {
      if (file) args.push('--file', file);
    }
    return args;
  }

  run({ prompt, sessionID = null, model = null, files = [], timeoutMs, onEvent }) {
    const args = this.buildArgs({ sessionID, model, files });
    this.cancelled = false;

    return new Promise((resolve) => {
      let child;
      const spawnOptions = {
        cwd: this.workspace,
        windowsHide: true,
        env: {
          ...process.env,
          // Keep OpenCode's own logs off stdout so NDJSON stays parseable.
          OPENCODE_LOG_LEVEL: process.env.OPENCODE_LOG_LEVEL || 'warn',
        },
      };
      try {
        child =
          process.platform === 'win32'
            ? spawn([this.command, ...args].map(shellQuote).join(' '), {
                ...spawnOptions,
                shell: true,
              })
            : spawn(this.command, args, spawnOptions);
      } catch (error) {
        resolve({
          exitCode: -1,
          sessionID,
          text: '',
          stderr: error.message,
          error,
          cancelled: false,
          timedOut: false,
        });
        return;
      }

      this.child = child;

      let stdoutBuffer = '';
      let stderr = '';
      let resolvedSession = sessionID;
      let cost = 0;
      const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
      let sawTokens = false;
      let providerError = null;
      const textParts = new Map();
      let settled = false;
      let timedOut = false;

      const finish = (extra) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.child = null;
        const text = [...textParts.values()].join('\n\n').trim();
        resolve({
          exitCode: extra.exitCode,
          sessionID: resolvedSession,
          text,
          stderr: cleanOutput(stderr).trim(),
          cost,
          tokens: sawTokens ? tokens : null,
          cancelled: this.cancelled,
          timedOut,
          error: extra.error ?? null,
          providerError,
        });
      };

      const handleEvent = (event) => {
        if (event.sessionID) resolvedSession = event.sessionID;
        const part = event.part ?? {};
        if (event.type === 'text' && typeof part.text === 'string') {
          textParts.set(part.id ?? `text-${textParts.size}`, part.text);
        }
        if (event.type === 'step_finish') {
          if (typeof part.cost === 'number') cost += part.cost;
          if (part.tokens) {
            const usage = part.tokens;
            tokens.input += Number(usage.input) || 0;
            tokens.output += Number(usage.output) || 0;
            tokens.reasoning += Number(usage.reasoning) || 0;
            tokens.cache.read += Number(usage.cache?.read) || 0;
            tokens.cache.write += Number(usage.cache?.write) || 0;
            sawTokens = true;
          }
        }
        if (event.type === 'error') {
          providerError = normalizeProviderError(event.error);
        }
        try {
          onEvent?.(event);
        } catch (error) {
          this.logger?.warn('Event handler failed.', { error: error.message });
        }
      };

      const handleLine = (line) => {
        const event = parseEvent(line);
        if (event) handleEvent(event);
      };

      child.stdout?.on('data', (chunk) => {
        stdoutBuffer += chunk.toString();
        let index;
        while ((index = stdoutBuffer.indexOf('\n')) !== -1) {
          const line = stdoutBuffer.slice(0, index);
          stdoutBuffer = stdoutBuffer.slice(index + 1);
          handleLine(line);
        }
      });

      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString();
        if (stderr.length > MAX_STDERR) stderr = stderr.slice(-MAX_STDERR);
      });

      child.stdin?.on('error', () => {});
      try {
        child.stdin?.write(`${prompt}\n`);
        child.stdin?.end();
      } catch {
        // The child may exit before reading stdin; the close handler reports it.
      }

      const timer = setTimeout(() => {
        timedOut = true;
        this.logger?.warn('Task timed out; terminating OpenCode.', { pid: child.pid });
        killTree(child.pid);
      }, Math.max(60_000, timeoutMs ?? 60 * 60_000));
      timer.unref?.();

      child.once('error', (error) => {
        finish({ exitCode: -1, error });
      });

      child.once('close', (code) => {
        if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
        finish({ exitCode: code ?? -1 });
      });
    });
  }
}
