import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { TelegramClient, ensureWebhookCleared } from '../src/telegram.js';
import { StateStore } from '../src/state.js';
import { resolveWebUrl } from '../src/web.js';

function shellQuote(value) {
  const text = String(value);
  return /[\s"&|<>^()]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function opencodeVersion(command) {
  const options = {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  };
  const result =
    process.platform === 'win32'
      ? spawnSync(`${shellQuote(command)} --version`, { ...options, shell: true })
      : spawnSync(command, ['--version'], options);
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || '').trim() || `exit ${result.status}` };
  }
  return { ok: true, version: (result.stdout || '').trim() };
}

async function main() {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });
  const api = new TelegramClient({
    token: config.botToken,
    apiBase: config.apiBase,
  });
  const state = new StateStore({ stateDir: config.stateDir });
  await state.init();

  const me = await api.getMe();
  const cleared = await ensureWebhookCleared(api, logger);
  const webhook = await api.getWebhookInfo();
  const [offset, queue, session] = await Promise.all([
    state.readOffset(),
    state.listQueue(),
    state.readSession(),
  ]);
  const webhookActive = Boolean(webhook.url);
  const opencode = opencodeVersion(config.opencodeCommand);

  let lifecycle = null;
  try {
    lifecycle = JSON.parse(
      fs.readFileSync(path.join(config.stateDir, 'lifecycle.json'), 'utf8'),
    );
  } catch {
    // No lifecycle record yet.
  }

  const report = {
    ok: !webhookActive && opencode.ok,
    app_root: config.appRoot,
    env_file: fs.existsSync(config.envFile) ? config.envFile : 'missing',
    bot: { id: me.id, username: me.username, first_name: me.first_name },
    authorized: { user_id: config.userId },
    mode: 'telegram -> opencode',
    webhook: {
      active: webhookActive,
      cleared: cleared.cleared,
      previous_url: cleared.previous_url ?? null,
      pending_update_count: webhook.pending_update_count ?? 0,
    },
    opencode: {
      command: config.opencodeCommand,
      ...opencode,
    },
    workspace: config.workspace,
    workspace_exists: fs.existsSync(config.workspace),
    auto_approve: config.autoApprove,
    model: session.model || config.model || 'default',
    thinking: session.variant || 'default',
    session: session.sessionID || 'new',
    lifecycle: lifecycle
      ? {
          running: Boolean(lifecycle.running),
          pid: lifecycle.pid ?? null,
          started_at: lifecycle.startedAt ?? null,
          last_stopped_at: lifecycle.lastStoppedAt ?? null,
          stop_reason: lifecycle.stopReason ?? null,
        }
      : null,
    sync: {
      tui_to_telegram: config.syncTui,
      interval_ms: config.syncIntervalMs,
    },
    web:
      config.webPort > 0
        ? {
            url: resolveWebUrl(config.webHost, config.webPort),
            host: config.webHost,
            port: config.webPort,
            token_required: Boolean(config.webToken),
          }
        : { enabled: false },
    files: {
      upload_dir: config.uploadDir,
      max_upload_mb: config.maxUploadMb,
      max_send_mb: config.maxSendMb,
    },
    offset,
    queued_messages: queue.length,
    limits: {
      poll_interval_ms: config.pollIntervalMs,
      progress_interval_ms: config.progressIntervalMs,
      task_timeout_minutes: config.taskTimeoutMinutes,
    },
    state_dir: config.stateDir,
    next: [
      webhookActive
        ? 'Webhook still active: rerun "npm run doctor".'
        : 'Polling is ready.',
      opencode.ok
        ? 'OpenCode CLI found.'
        : 'OpenCode CLI not found: install it or set TELEGRAM_OPENCODE_CMD.',
      'Start the bridge with: npm start, or double-click TeleCode.exe.',
    ],
  };

  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`doctor failed: ${error.message}`);
  process.exitCode = 1;
});
