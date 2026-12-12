import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { ConfigError } from './errors.js';

/**
 * The folder that owns `.env` and `.state`. Normal source runs use the project
 * root; the standalone executable sets TELEGRAM_APP_ROOT to the folder that
 * contains the .exe so it stays portable.
 */
export function resolveAppRoot() {
  const override = process.env.TELEGRAM_APP_ROOT?.trim();
  if (override) return path.resolve(override);
  return path.resolve(fileURLToPath(new URL('../', import.meta.url)));
}

function readEnvFile(envFile) {
  try {
    return parseEnv(fs.readFileSync(envFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new ConfigError(`Cannot read ${envFile}: ${error.message}`);
  }
}

/**
 * Encode one value for a `.env` line. Node's parseEnv expands \n and \r inside
 * double quotes, so a path such as C:\new or C:\repo would be corrupted there.
 * Unquoted or single-quoted text keeps Windows backslashes intact; double
 * quotes stay as the fallback for values that contain an apostrophe.
 */
export function formatEnvValue(value) {
  const text = String(value ?? '');
  if (/[\r\n]/.test(text)) {
    throw new ConfigError('A .env value cannot contain a newline.');
  }
  if (text.includes('"')) {
    throw new ConfigError('A .env value cannot contain a double quote.');
  }
  if (!text) return '';
  if (/^[A-Za-z0-9_./:\\-]+$/.test(text) && !text.includes('#')) return text;
  if (!text.includes("'")) return `'${text}'`;
  // Both an apostrophe and a \n/\r sequence cannot be quoted safely; forward
  // slashes are valid Windows separators, so normalize only that rare case.
  const quoted = /\\[nr]/.test(text) ? text.replace(/\\/g, '/') : text;
  return `"${quoted}"`;
}

function integer(value, fallback, { min, max, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function boolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function required(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is missing. Add it to .env.`);
  return value;
}

function telegramId(env, name) {
  const value = required(env, name);
  if (!/^-?\d+$/.test(value)) {
    throw new ConfigError(`${name} must be a numeric Telegram ID.`);
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new ConfigError(`${name} is outside the safe integer range.`);
  }
  return id;
}

function telegramApiBase(env) {
  const raw = env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org';
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' &&
      url.hostname !== '127.0.0.1' &&
      url.hostname !== 'localhost'
    ) {
      throw new Error('Only HTTPS is allowed outside localhost.');
    }
    return url.toString().replace(/\/+$/, '');
  } catch (error) {
    throw new ConfigError(`TELEGRAM_API_BASE is invalid: ${error.message}`);
  }
}

/**
 * Load .env and return a validated, immutable configuration object. Values
 * already present in the real environment win, as they did with dotenv.
 */
export function loadConfig() {
  const appRoot = resolveAppRoot();
  const envFile = process.env.TELEGRAM_ENV_FILE
    ? path.resolve(process.env.TELEGRAM_ENV_FILE)
    : path.join(appRoot, '.env');
  const fileEnv = fs.existsSync(envFile) ? readEnvFile(envFile) : {};
  const env = { ...fileEnv, ...process.env };

  return Object.freeze({ ...buildConfig(env, appRoot), envFile, appRoot });
}

function buildConfig(env = process.env, appRoot = resolveAppRoot()) {
  const botToken = required(env, 'BOT_TOKEN');
  if (botToken.includes('replace-me')) {
    throw new ConfigError('BOT_TOKEN still contains the example placeholder.');
  }

  const stateDirRaw = env.TELEGRAM_STATE_DIR?.trim() || '.state';
  const stateDir = path.isAbsolute(stateDirRaw)
    ? path.resolve(stateDirRaw)
    : path.resolve(appRoot, stateDirRaw);

  const workspaceRaw = env.TELEGRAM_WORKSPACE?.trim() || '.';
  const workspace = path.isAbsolute(workspaceRaw)
    ? path.resolve(workspaceRaw)
    : path.resolve(appRoot, workspaceRaw);

  if (!fs.existsSync(workspace)) {
    throw new ConfigError(`TELEGRAM_WORKSPACE does not exist: ${workspace}`);
  }

  const model = env.TELEGRAM_MODEL?.trim() || null;
  if (model && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._#-]+$/.test(model)) {
    throw new ConfigError('TELEGRAM_MODEL must look like provider/model or provider/model#variant.');
  }

  const sessionId = env.TELEGRAM_SESSION_ID?.trim() || null;
  if (sessionId && !/^ses_[A-Za-z0-9]+$/.test(sessionId)) {
    throw new ConfigError('TELEGRAM_SESSION_ID must be an OpenCode session id like ses_abc123.');
  }

  const webHost = env.TELEGRAM_WEB_HOST?.trim() || '127.0.0.1';
  if (!webHost) throw new ConfigError('TELEGRAM_WEB_HOST cannot be empty.');

  const webPort = integer(env.TELEGRAM_WEB_PORT, 8787, {
    min: 0,
    max: 65_535,
    name: 'TELEGRAM_WEB_PORT',
  });
  const webToken = env.TELEGRAM_WEB_TOKEN?.trim() || null;
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(webHost);
  if (webPort > 0 && !loopback && !webToken) {
    throw new ConfigError(
      'TELEGRAM_WEB_TOKEN is required when TELEGRAM_WEB_HOST is not loopback, because the transcript is sensitive.',
    );
  }

  return Object.freeze({
    botToken,
    // The bot only ever talks in the private chat with this user, and Telegram
    // uses the same number for the chat id and the user id there.
    userId: telegramId(env, 'USER_ID'),
    apiBase: telegramApiBase(env),
    stateDir,
    uploadDir: path.join(stateDir, 'uploads'),
    workspace,
    opencodeCommand: env.TELEGRAM_OPENCODE_CMD?.trim() || 'opencode',
    model,
    sessionId,
    autoApprove: boolean(env.TELEGRAM_AUTO_APPROVE, true),
    syncTui: boolean(env.TELEGRAM_SYNC_TUI, true),
    syncIntervalMs: integer(env.TELEGRAM_SYNC_INTERVAL_MS, 3000, {
      min: 1000,
      max: 60_000,
      name: 'TELEGRAM_SYNC_INTERVAL_MS',
    }),
    webHost,
    webPort,
    webToken,
    maxUploadMb: integer(env.TELEGRAM_MAX_UPLOAD_MB, 20, {
      min: 1,
      max: 2000,
      name: 'TELEGRAM_MAX_UPLOAD_MB',
    }),
    maxSendMb: integer(env.TELEGRAM_MAX_SEND_MB, 50, {
      min: 1,
      max: 2000,
      name: 'TELEGRAM_MAX_SEND_MB',
    }),
    pollIntervalMs: integer(env.TELEGRAM_POLL_INTERVAL_MS, 1000, {
      min: 250,
      max: 10_000,
      name: 'TELEGRAM_POLL_INTERVAL_MS',
    }),
    progressIntervalMs: integer(env.TELEGRAM_PROGRESS_INTERVAL_MS, 2500, {
      min: 1000,
      max: 15_000,
      name: 'TELEGRAM_PROGRESS_INTERVAL_MS',
    }),
    taskTimeoutMinutes: integer(env.TELEGRAM_TASK_TIMEOUT_MINUTES, 60, {
      min: 1,
      max: 1440,
      name: 'TELEGRAM_TASK_TIMEOUT_MINUTES',
    }),
    logLevel: (env.TELEGRAM_LOG_LEVEL?.trim() || 'info').toLowerCase(),
  });
}
