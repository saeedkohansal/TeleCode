import { randomUUID, createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { TelegramClient, ensureWebhookCleared } from './telegram.js';
import { StateStore } from './state.js';
import { OpenCodeRunner } from './opencode.js';
import { Transcript } from './transcript.js';
import { createWebServer, resolveWebUrl } from './web.js';
import { openBrowser } from './browser.js';
import {
  closeControlPanel,
  ensureControlPanel,
  relaunchTeleCode,
  setPanelHandlers,
  updatePanelStatus,
} from './control-panel.js';
import { listAllSessions, listSessions, listAgents, listMcpServers, fetchSessionMessages, extractExchanges } from './sessions.js';
import { SessionSync } from './sync.js';
import { Lifecycle } from './lifecycle.js';
import {
  buildModelRef,
  findModel,
  getSessionModel,
  getSessionStats,
  listModels,
  parseModelRef,
  resolveModelChoice,
} from './models.js';
import {
  assertSendable,
  attachmentsFromMessage,
  buildAttachmentPrompt,
  formatBytes,
  inputKind,
  isInside,
  mediaKind,
  numberedFileName,
  safeFileName,
} from './files.js';
import {
  botCommands,
  formatDuration,
  formatInputs,
  formatTokens,
  formatUptime,
  formatUsage,
  helpText,
  modelInfoText,
  pinnedStatusText,
  renderAnswerHtml,
  splitMessage,
  statusText,
  truncate,
} from './format.js';
import { isWebhookConflict } from './errors.js';
import {
  isModelUnavailableError,
  openCodeFailureText,
  openCodeProviderErrorText,
  telegramConnectionReason,
  telegramRetryAfterSeconds,
} from './connectivity.js';

const MODEL_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._#-]+$/;
const SESSION_PATTERN = /^ses_[A-Za-z0-9]+$/;

async function sha256File(file) {
  const hash = createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function commandParts(text) {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  return { command: rawCommand.split('@')[0].toLowerCase(), args };
}

async function main() {
  const config = loadConfig();
  // The live workspace. Starts from .env but can be changed from Telegram and
  // is then persisted in state so a restart keeps the same folder.
  let activeWorkspace = config.workspace;
  const logger = createLogger({
    level: config.logLevel,
    file: path.join(config.stateDir, 'bridge.log'),
  });

  const api = new TelegramClient({
    token: config.botToken,
    apiBase: config.apiBase,
  });
  const state = new StateStore({ stateDir: config.stateDir });
  // Runtime switches from Telegram. They start from .env and are then kept in
  // .state/settings.json so a restart preserves the user's choice.
  let autoApprove = config.autoApprove;
  let activeAgent = null;
  const runner = new OpenCodeRunner({
    command: config.opencodeCommand,
    workspace: activeWorkspace,
    autoApprove,
    logger,
  });

  const configuredModel = parseModelRef(config.model);
  let configuredBase = configuredModel.base;
  let configuredVariant = configuredModel.variant;

  await state.init();
  await fs.mkdir(config.uploadDir, { recursive: true });

  // A workspace chosen from Telegram survives restarts. Ignore it only if the
  // folder is gone; .env stays the source of truth for the initial value.
  try {
    const savedWorkspace = await state.readWorkspace();
    if (savedWorkspace && savedWorkspace !== activeWorkspace) {
      const stat = await fs.stat(savedWorkspace).catch(() => null);
      if (stat?.isDirectory()) {
        activeWorkspace = savedWorkspace;
        runner.workspace = activeWorkspace;
        logger.info('Using the workspace saved from a previous run.', {
          workspace: activeWorkspace,
        });
      } else {
        logger.warn('Ignoring a saved workspace that no longer exists.', {
          workspace: savedWorkspace,
        });
        await state.clearWorkspace().catch(() => {});
      }
    }
  } catch (error) {
    logger.warn('Could not read the saved workspace.', { error: error.message });
  }

  // Auto-approve and agent chosen from Telegram survive restarts too.
  try {
    const settings = await state.readSettings();
    if (typeof settings.autoApprove === 'boolean') {
      autoApprove = settings.autoApprove;
      runner.autoApprove = autoApprove;
    }
    if (settings.agent) {
      activeAgent = settings.agent;
      runner.agent = activeAgent;
    }
  } catch (error) {
    logger.warn('Could not read the saved settings.', { error: error.message });
  }

  await state.acquireLock();
  await state.writePid();
  await ensureWebhookCleared(api, logger);

  let botUsername = '';
  try {
    const me = await api.getMe();
    botUsername = me?.username ? `@${me.username}` : me?.first_name || '';
  } catch {
    // The startup message reports the real connection problem; the panel can
    // simply show a placeholder until the next run.
  }

  // Publish the "/" command list for the authorized chat. Telegram stores it
  // server-side, so it survives restarts; re-registering keeps it up to date.
  try {
    const commands = botCommands();
    await api.setMyCommands(commands, { chatId: config.userId });
    logger.info('Registered the Telegram command menu.', { commands: commands.length });
  } catch (error) {
    logger.warn('Could not register the Telegram command menu.', { error: error.message });
  }

  // Telegram's commands menu button has no label field: the client always
  // shows its localized "Menu" text. Only a web_app button accepts custom
  // text, and that needs an HTTPS URL, so the standard commands button stays.

  const lifecycle = new Lifecycle({
    filePath: path.join(config.stateDir, 'lifecycle.json'),
    logger,
  });
  await lifecycle.init();
  const previousRun = await lifecycle.begin();
  // A request left behind by a crash must not stop the fresh process.
  await lifecycle.clearStopRequest();

  const transcript = new Transcript({
    filePath: path.join(config.stateDir, 'transcript.jsonl'),
    logger,
  });
  await transcript.init();

  const startedAt = Date.now();
  let running = true;
  let busy = false;
  let pendingCount = await state.queueCount();
  // A hard crash can leave the in-flight prompt behind after takeNextTask()
  // removed it from the queue. Put it back so that message is not lost.
  try {
    const interrupted = await state.readCurrentTask();
    if (interrupted) {
      await state.addTask(interrupted);
      await state.clearCurrentTask();
      pendingCount = await state.queueCount();
      logger.warn('Requeued a task interrupted by the previous run.', { taskId: interrupted.id });
    }
  } catch (error) {
    logger.warn('Could not recover an interrupted task.', { error: error.message });
  }
  let sessionInfo = await state.readSession();
  // Bumped whenever /new, /session or /workspace changes the link while a task
  // may be running, so a finishing task cannot silently re-attach the session
  // the user just left (this also covers the first task, where both ids are null).
  let sessionEpoch = 0;
  let webServer = null;
  let modelCatalog = [];
  let modelCatalogAt = 0;

  // Models are resolved from live OpenCode data on every run. A model pin
  // saved by an older version would break as soon as the free-model list
  // changes, so retire it once.
  if (sessionInfo.model || sessionInfo.variant) {
    sessionInfo = await state.saveSession({ model: null, variant: null });
    logger.info('Retired the saved model pin; models now resolve live.');
  }

  if (!sessionInfo.sessionID && config.sessionId) {
    sessionInfo = await state.saveSession({ sessionID: config.sessionId });
  }

  let liveModelBase = null;
  let liveModelVariant = null;
  let liveModelSource = 'default';

  const activeBase = () => liveModelBase;
  const activeVariant = () => liveModelVariant;
  const activeRef = () => buildModelRef(activeBase(), activeVariant());

  function setActiveModel(base, variant = null) {
    liveModelBase = base || null;
    liveModelVariant = variant || null;
    liveModelSource = base ? 'selected' : 'default';
  }

  async function refreshModels(force = false) {
    if (!force && modelCatalog.length && Date.now() - modelCatalogAt < 120_000) {
      return modelCatalog;
    }
    try {
      modelCatalog = await listModels({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
      });
      modelCatalogAt = Date.now();
    } catch (error) {
      logger.debug('Could not list OpenCode models.', { error: error.message });
    }
    return modelCatalog;
  }

  /**
   * Resolves the model right before use from the live OpenCode catalog and the
   * live session record. A stale selection never reaches `opencode run`; the
   * chain falls back to the session, the configured preference, or a currently
   * available free model.
   */
  async function resolveLiveModel({ force = false, preferSession = false, exclude = null } = {}) {
    const models = await refreshModels(force);

    if (models.length && configuredBase && !findModel(models, configuredBase)) {
      logger.warn('Ignoring TELEGRAM_MODEL because it is not in the live catalog.', {
        model: configuredBase,
      });
      configuredBase = null;
      configuredVariant = null;
    }

    if (preferSession) {
      liveModelBase = null;
      liveModelVariant = null;
      liveModelSource = 'session';
    }

    let actual = null;
    if (sessionInfo.sessionID && liveModelSource !== 'selected') {
      try {
        actual = await getSessionModel({
          command: config.opencodeCommand,
          workspace: activeWorkspace,
          sessionId: sessionInfo.sessionID,
        });
      } catch (error) {
        logger.debug('Could not read the session model.', { error: error.message });
      }
    }

    const choice = resolveModelChoice({
      models,
      selected:
        liveModelSource === 'selected'
          ? { base: liveModelBase, variant: liveModelVariant }
          : null,
      session: actual ? { base: actual.id, variant: actual.variant } : null,
      configured: configuredBase ? { base: configuredBase, variant: configuredVariant } : null,
      autoFree: true,
      exclude,
    });

    const changed =
      choice.base !== liveModelBase ||
      choice.variant !== liveModelVariant ||
      choice.source !== liveModelSource;
    liveModelBase = choice.base;
    liveModelVariant = choice.variant;
    liveModelSource = choice.source;
    if (changed) {
      logger.info('Resolved the live model.', {
        model: choice.base ?? 'default',
        variant: choice.variant ?? 'default',
        source: choice.source,
        catalog_size: models.length,
      });
    }
    return choice;
  }

  const live = {
    task: null,
    activity: 'Idle',
    preview: '',
    taskStartedAt: null,
  };
  let lastTaskUsage = null;

  // ── Pinned, always-visible status message ─────────────────────────
  // One Telegram message, pinned in the chat, shows the active model, thinking
  // level and workspace. It is edited in place whenever any of them changes.
  let pinnedStatusId = null;

  function pinnedText() {
    return pinnedStatusText({
      model: activeBase(),
      modelName: findModel(modelCatalog, activeBase())?.name ?? null,
      variant: activeVariant(),
      workspace: activeWorkspace,
      agent: activeAgent || 'build',
      autoApprove,
    });
  }

  async function publishPinnedStatus() {
    if (!running) return false;
    const text = pinnedText();
    if (pinnedStatusId) {
      try {
        await api.editMessageText({
          chatId: config.userId,
          messageId: pinnedStatusId,
          text,
        });
        return true;
      } catch (error) {
        logger.debug('Could not edit the pinned status; posting a new one.', {
          error: error.message,
        });
        pinnedStatusId = null;
      }
    }
    try {
      const sent = await api.sendMessage({ chatId: config.userId, text });
      if (!sent?.message_id) return false;
      pinnedStatusId = sent.message_id;
      await state.savePinnedStatus(pinnedStatusId).catch(() => {});
      await api.pinChatMessage({ chatId: config.userId, messageId: pinnedStatusId }).catch((error) =>
        logger.debug('Could not pin the status message.', { error: error.message }),
      );
      return true;
    } catch (error) {
      logger.warn('Could not publish the pinned status message.', { error: error.message });
      return false;
    }
  }

  let webUrl = config.webPort > 0 ? resolveWebUrl(config.webHost, config.webPort) : null;

  // ── Pagination for the sessions menu ──────────────────────────────
  let sessionsPage = 0; // zero‑based page number; each page shows 6 sessions

  const sync = config.syncTui
    ? new SessionSync({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
        filePath: path.join(config.stateDir, 'sync.json'),
        logger,
        getSessionId: () => sessionInfo.sessionID,
        isPaused: () => busy,
        onUser: async (_message, display) => {
          await send(`💬 From OpenCode:\n\n${display}`, {
            role: 'user',
            meta: { source: 'opencode-tui' },
          });
        },
        onAssistant: async (_message, text) => {
          await send(text, {
            role: 'assistant',
            meta: { source: 'opencode-tui' },
          });
        },
      })
    : null;

  if (sync) {
    await sync.init();
  }

  await resolveLiveModel({ force: true });

  function snapshot() {
    const base = activeBase();
    return {
      ok: true,
      busy,
      queue: pendingCount,
      session: sessionInfo.sessionID,
      model: base,
      modelName: findModel(modelCatalog, base)?.name ?? null,
      variant: activeVariant() || null,
      agent: activeAgent || 'build',
      autoApprove,
      workspace: activeWorkspace,
      pid: process.pid,
      uptimeMs: Date.now() - startedAt,
      task: live.task,
      activity: live.activity,
      preview: live.preview,
      taskStartedAt: live.taskStartedAt,
      webUrl,
      lastUsage: lastTaskUsage,
    };
  }

  const isAuthorized = (message) =>
    message?.chat?.id === config.userId &&
    message?.from?.id === config.userId &&
    message.from?.is_bot !== true;

  /** Send to Telegram and record the message in the web transcript. */
  async function deliver(text, { role = 'assistant', meta = {}, replyMarkup = null } = {}) {
    const value = String(text ?? '').trim();
    if (!value) return null;
    const chunks = splitMessage(value, 4000);
    let last = null;
    for (let index = 0; index < chunks.length; index += 1) {
      const html = role === 'assistant' ? renderAnswerHtml(chunks[index]) : null;
      // Inline keyboards attach to the last chunk so the buttons always sit
      // under the complete message, not between split parts.
      const markup = index === chunks.length - 1 ? replyMarkup : null;
      last = await api.sendMessage(
        html
          ? {
              chatId: config.userId,
              text: html.text,
              parseMode: html.parseMode,
              fallbackText: chunks[index],
              replyMarkup: markup,
            }
          : {
              chatId: config.userId,
              text: chunks[index],
              // Bot headings on the first chunk are bold; answers stay plain.
              boldHeading: role !== 'assistant' && index === 0,
              replyMarkup: markup,
            },
      );
    }
    const source =
      meta.source || (role === 'user' || role === 'assistant' ? 'telegram' : 'bridge');
    transcript.append({ role, text: value, ...meta, source });
    return last;
  }

  let flushingOutbox = false;
  let outboxPending = false;

  /** Retry replies that were saved while Telegram was unreachable. */
  async function flushOutbox() {
    if (flushingOutbox) return;
    flushingOutbox = true;
    try {
      for (const item of await state.listOutbox()) {
        try {
          await deliver(item.text, {
            role: item.role,
            meta: item.meta,
            replyMarkup: item.replyMarkup ?? null,
          });
          await state.removeOutbox(item.id);
        } catch (error) {
          if (telegramConnectionReason(error) || telegramRetryAfterSeconds(error)) {
            outboxPending = true;
            break;
          }
          logger.warn('Dropped an undeliverable queued reply.', { error: error.message });
          await state.removeOutbox(item.id).catch(() => {});
        }
      }
      if (!(await state.listOutbox()).length) outboxPending = false;
    } finally {
      flushingOutbox = false;
    }
  }

  async function send(text, { role = 'assistant', meta = {}, replyMarkup = null } = {}) {
    const value = String(text ?? '').trim();
    if (!value) return null;
    try {
      return await deliver(value, { role, meta, replyMarkup });
    } catch (error) {
      const retryAfter = telegramRetryAfterSeconds(error);
      const reason = telegramConnectionReason(error) || (retryAfter ? 'rate limited' : null);
      if (!reason) throw error;

      const item = {
        id: `out_${randomUUID()}`,
        text: value,
        role,
        meta,
        ...(replyMarkup ? { replyMarkup } : {}),
        createdAt: new Date().toISOString(),
      };
      try {
        await state.addOutbox(item);
      } catch (saveError) {
        logger.error('Could not save a reply for later delivery.', {
          error: saveError.message,
        });
        throw error;
      }
      logger.warn('Telegram is unreachable; saved a reply for later delivery.', {
        chars: value.length,
        reason,
      });
      outboxPending = true;
      transcript.append({
        role: 'system',
        source: 'bridge',
        text: '📥 Saved a reply for delivery when Telegram reconnects.',
        level: 'warn',
      });
      return null;
    }
  }

  const reply = (text) => send(text, { role: 'bridge' });

  // ── Interactive menus ──────────────────────────────────────────────────
  // Telegram caps callback_data at 64 bytes, so buttons point at short numeric
  // indexes into these per-process caches instead of full model/session ids.
  let menuModels = [];
  let menuSessions = [];
  let menuModelsAt = 0;
  let menuSessionsAt = 0;
  const MENU_TTL_MS = 10 * 60_000;

  const backKeyboard = () => ({
    inline_keyboard: [[{ text: '🏠 Main menu', callback_data: 'menu:help' }]],
  });

  const mainKeyboard = () => ({
    inline_keyboard: [
      [
        { text: '📊 Status', callback_data: 'menu:status' },
        { text: '🆕 New session', callback_data: 'menu:new' },
      ],
      [
        { text: '🧠 Models', callback_data: 'menu:models' },
        { text: '💡 Thinking', callback_data: 'menu:thinking' },
      ],
      [
        { text: '🗂 Sessions', callback_data: 'menu:sessions' },
        { text: '📈 Usage', callback_data: 'menu:usage' },
      ],
      [
        { text: '📁 Workspace', callback_data: 'menu:workspace' },
        { text: '🔎 Model info', callback_data: 'menu:modelinfo' },
      ],
      [
        { text: '🤖 Agent', callback_data: 'menu:agent' },
        { text: '🔐 Auto-approve', callback_data: 'menu:approve' },
      ],
      [
        { text: '📋 Queue', callback_data: 'menu:queue' },
        { text: '🔍 Diff', callback_data: 'menu:diff' },
      ],
      [
        { text: '🧾 Export', callback_data: 'menu:export' },
        { text: '🌐 Web panel', callback_data: 'menu:web' },
      ],
      [{ text: '🛑 Stop', callback_data: 'menu:stop' }],
      [{ text: '🔄 Refresh', callback_data: 'menu:help' }],
    ],
  });

  async function sendMenu(text, keyboard) {
    return api.sendMessage({ chatId: config.userId, text, replyMarkup: keyboard });
  }

  async function replyMenu(text, keyboard) {
    try {
      await sendMenu(text, keyboard);
    } catch (error) {
      logger.warn('Could not send the menu.', { error: error.message });
      await reply(text).catch(() => {});
    }
  }

  /** Edit the menu message in place, falling back to a new message. */
  async function showMenu(query, text, keyboard) {
    try {
      await api.editMessageText({
        chatId: config.userId,
        messageId: query.message.message_id,
        text,
        replyMarkup: keyboard,
      });
    } catch (error) {
      logger.debug('Menu edit failed; sending a fresh menu.', { error: error.message });
      await replyMenu(text, keyboard);
    }
  }

  async function readMcpStatus() {
    try {
      const servers = await listMcpServers({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
        timeoutMs: 10_000,
      });
      return { servers, error: null };
    } catch (error) {
      logger.debug('Could not list OpenCode MCP servers.', { error: error.message });
      return { servers: null, error: truncate(error.message, 120) };
    }
  }

  async function statusNowText() {
    const info = findModel(modelCatalog, activeBase());
    const mcp = await readMcpStatus();
    const text = statusText({
      busy,
      queueCount: pendingCount,
      session: sessionInfo.sessionID,
      model: activeBase(),
      modelName: info?.name ?? null,
      inputs: info?.inputs ?? null,
      variant: activeVariant(),
      pid: process.pid,
      workspace: activeWorkspace,
      agent: activeAgent || 'build',
      autoApprove,
      uptimeMs: Date.now() - startedAt,
      webUrl,
      syncTui: config.syncTui,
      syncIntervalMs: config.syncIntervalMs,
      mcp: mcp.servers,
      mcpError: mcp.error,
    });
    const usage = formatUsage(lastTaskUsage ?? {});
    return usage ? `${text}\nLast usage: ${usage}` : text;
  }

  async function modelsView(page = 0) {
    const models = await refreshModels(true);
    if (!models.length) {
      return {
        text: '❌ Could not read the model list from OpenCode. Check the bridge log.',
        keyboard: backKeyboard(),
      };
    }

    menuModels = models;
    menuModelsAt = Date.now();

    const perPage = 10;
    const pages = Math.max(1, Math.ceil(models.length / perPage));
    const current = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    const first = current * perPage;
    const slice = models.slice(first, first + perPage);
    const rows = [];

    for (let index = 0; index < slice.length; index += 2) {
      rows.push(
        slice.slice(index, index + 2).map((model, offset) => ({
          text: `${model.id === activeBase() ? '✅ ' : ''}${truncate(model.name, 24)}`,
          callback_data: `ms:${first + index + offset}`,
        })),
      );
    }

    const nav = [];
    if (pages > 1) {
      if (current > 0) nav.push({ text: '⬅️', callback_data: `mp:${current - 1}` });
      nav.push({ text: `${current + 1}/${pages}`, callback_data: 'mp:noop' });
      if (current < pages - 1) nav.push({ text: '➡️', callback_data: `mp:${current + 1}` });
    }
    nav.push({ text: '🏠 Main menu', callback_data: 'menu:help' });
    rows.push(nav);

    const active = activeBase() || 'OpenCode default';
    const activeInfo = findModel(models, activeBase());
    return {
      text: [
        '🧠 Choose a model',
        '',
        `Active: ${active}${activeVariant() ? ` #${activeVariant()}` : ''}`,
        `Inputs: ${formatInputs(activeInfo?.inputs ?? [])}`,
        '',
        'Tap a model to use it for the next message.',
      ].join('\n'),
      keyboard: { inline_keyboard: rows },
    };
  }

  async function thinkingView() {
    const models = await refreshModels(true);
    const info = findModel(models, activeBase());
    const levels = info?.variants ?? [];
    const active = activeVariant() || 'default';
    const options = ['default', ...levels];
    const rows = [];
    for (let index = 0; index < options.length; index += 2) {
      rows.push(
        options.slice(index, index + 2).map((level) => ({
          text: `${level === active ? '✅ ' : ''}${level === 'default' ? 'Default' : level}`,
          callback_data: `th:${level}`,
        })),
      );
    }
    rows.push([{ text: '🏠 Main menu', callback_data: 'menu:help' }]);

    return {
      text: [
        '💡 Thinking level',
        '',
        `Model: ${info?.name ?? (activeBase() || 'OpenCode default')}`,
        `Inputs: ${formatInputs(info?.inputs ?? [])}`,
        `Current: ${active}`,
        '',
        levels.length
          ? 'Tap a level to apply it to the next message.'
          : 'This model exposes no thinking levels.',
      ].join('\n'),
      keyboard: { inline_keyboard: rows },
    };
  }

  async function sessionsView(page = 0) {
    let sessions = [];
    try {
      // `/api/session` covers every OpenCode project, not just this workspace.
      sessions = await listAllSessions({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
      });
    } catch (error) {
      logger.debug('Could not list every OpenCode session; using this workspace.', {
        error: error.message,
      });
      try {
        const local = await listSessions({
          command: config.opencodeCommand,
          workspace: activeWorkspace,
          limit: 100,
        });
        sessions = local
          .map((session) => ({
            id: String(session.id ?? '').trim(),
            title: String(session.title ?? '').trim(),
            directory: String(session.directory ?? activeWorkspace).trim(),
            updated: Number(session.time?.updated ?? 0),
          }))
          .filter((session) => session.id)
          .sort((a, b) => b.updated - a.updated);
      } catch (fallbackError) {
        return {
          text: `❌ Could not list sessions: ${fallbackError.message}`,
          keyboard: backKeyboard(),
        };
      }
    }

    menuSessions = sessions;
    menuSessionsAt = Date.now();

    if (!sessions.length) {
      return { text: '🗂 No OpenCode sessions found.', keyboard: backKeyboard() };
    }

    const perPage = 6;
    const total = sessions.length;
    const lastPage = Math.max(0, Math.ceil(total / perPage) - 1);
    const currentPage = Math.min(Math.max(page, 0), lastPage);
    sessionsPage = currentPage; // store for callback handlers

    const start = currentPage * perPage;
    const pageSessions = sessions.slice(start, start + perPage);
    const workspacePath = path.resolve(activeWorkspace);

    const rows = pageSessions.map((session, index) => {
      const directory = session.directory ? path.resolve(session.directory) : '';
      const folder = directory && directory !== workspacePath ? path.basename(directory) : '';
      const label = `${session.title || '(untitled)'}${folder ? ` · ${folder}` : ''}`;
      return [
        {
          text: `${session.id === sessionInfo.sessionID ? '✅ ' : ''}${truncate(label, 40)}`,
          callback_data: `ss:${start + index}`, // global index, used to link the session
        },
      ];
    });

    const nav = [];
    if (currentPage > 0) nav.push({ text: '⬅️ Prev', callback_data: 'sessions:prev' });
    nav.push({
      text: `📄 ${currentPage + 1}/${lastPage + 1}`,
      callback_data: 'menu:sessions',
    });
    if (currentPage < lastPage) nav.push({ text: 'Next ➡️', callback_data: 'sessions:next' });
    rows.push(nav);
    rows.push([{ text: '🏠 Main menu', callback_data: 'menu:help' }]);

    return {
      text: [
        '🗂 All OpenCode sessions',
        `${total} session${total === 1 ? '' : 's'} · page ${currentPage + 1} of ${lastPage + 1}`,
        '',
        'Tap one to link it to this chat.',
      ].join('\n'),
      keyboard: { inline_keyboard: rows },
    };
  }

  /**
   * Posts the last few prompt/answer pairs of a linked session. History is
   * informational: a failure here never breaks the link.
   */
  async function sendSessionHistory({ sessionId, title = '' }) {
    if (!sessionId) return;
    let messages = [];
    try {
      messages = await fetchSessionMessages({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
        sessionId,
        limit: 80,
      });
    } catch (error) {
      logger.debug('Could not load the session history.', { error: error.message });
      await send(`⚠️ Session linked, but its history could not be loaded: ${error.message}`, {
        role: 'system',
      }).catch(() => {});
      return;
    }

    const exchanges = extractExchanges(messages, 6);
    if (!exchanges.length) {
      await send('📜 This session has no recent text exchanges to show.', {
        role: 'system',
      }).catch(() => {});
      return;
    }

    const lines = [
      `📜 Last ${exchanges.length} exchange${exchanges.length === 1 ? '' : 's'}${
        title ? ` · ${truncate(title, 60)}` : ''
      }`,
    ];
    for (const exchange of exchanges) {
      lines.push(
        '',
        `👤 You:\n${truncate(exchange.user || '(no prompt text)', 400)}`,
        `🤖 OpenCode:\n${truncate(exchange.assistant || '(no answer text)', 700)}`,
      );
    }

    for (const chunk of splitMessage(lines.join('\n'), 4000)) {
      await api.sendMessage({ chatId: config.userId, text: chunk });
    }
  }

  async function usageView() {
    if (!sessionInfo.sessionID) {
      return {
        text: '📈 Usage\n\nNo session is linked yet. Send a message first, then check usage again.',
        keyboard: backKeyboard(),
      };
    }

    let stats;
    try {
      stats = await getSessionStats({
        command: config.opencodeCommand,
        workspace: activeWorkspace,
        sessionId: sessionInfo.sessionID,
      });
    } catch (error) {
      return { text: `❌ Could not read usage: ${error.message}`, keyboard: backKeyboard() };
    }

    const tokens = stats.tokens;
    const lines = [
      '📈 OpenCode usage',
      '',
      `Session: ${sessionInfo.sessionID}`,
      `Cost: ${stats.cost > 0 ? `$${stats.cost.toFixed(4)}` : 'free'}`,
    ];
    if (tokens) {
      lines.push(
        `Tokens: ${formatTokens(tokens.input)} in · ${formatTokens(tokens.output)} out`,
        `Reasoning: ${formatTokens(tokens.reasoning)}`,
        `Cache: ${formatTokens(tokens.cache.read)} read · ${formatTokens(tokens.cache.write)} write`,
      );
    } else {
      lines.push('Tokens: not reported by OpenCode yet.');
    }
    const last = formatUsage(lastTaskUsage ?? {});
    if (last) lines.push('', `Last task: ${last}`);
    lines.push('', 'Totals are read live from the linked OpenCode session.');
    return { text: lines.join('\n'), keyboard: backKeyboard() };
  }

  async function handleCallbackQuery(query) {
    const data = String(query.data ?? '');
    const toast = (text) => api.answerCallbackQuery(query.id, text);

    if (data === 'menu:help' || data === 'menu:main') {
      await toast('🏠 Main menu');
      await showMenu(query, helpText(), mainKeyboard());
      return;
    }

    if (data === 'menu:status') {
      await toast();
      await showMenu(query, await statusNowText(), backKeyboard());
      return;
    }

    if (data === 'menu:new') {
      sessionInfo = await state.clearSession();
      sessionEpoch += 1;
      if (liveModelBase) liveModelSource = 'selected';
      await toast('🆕 New session');
      await showMenu(
        query,
        '🆕 Session cleared. The next message starts a fresh OpenCode session.',
        mainKeyboard(),
      );
      return;
    }

    if (data === 'menu:stop') {
      const killed = runner.cancel();
      await state.clearQueue();
      pendingCount = 0;
      await toast(killed ? '⏹ Stopping…' : 'Queue cleared');
      await showMenu(
        query,
        killed
          ? '⏹ Stopping the running task and clearing the queue.'
          : '🟢 Nothing is running. Queue cleared.',
        mainKeyboard(),
      );
      return;
    }

    if (data === 'menu:modelinfo') {
      await toast();
      const view = await modelInfoView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data === 'menu:agent') {
      await toast();
      const view = await agentsView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data.startsWith('agent:')) {
      const index = Number(data.slice(6));
      const agent = menuAgents[index];
      if (!agent || Date.now() - menuAgentsAt > MENU_TTL_MS) {
        await toast('Menu expired. Send /agent.');
        return;
      }
      activeAgent = agent.id;
      runner.agent = agent.id;
      await state.saveSettings({ agent: agent.id }).catch(() => {});
      await publishPinnedStatus().catch(() => {});
      await toast(`🤖 ${agent.name}`);
      const view = await agentsView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data === 'menu:approve') {
      autoApprove = !autoApprove;
      runner.autoApprove = autoApprove;
      await state.saveSettings({ autoApprove }).catch(() => {});
      await publishPinnedStatus().catch(() => {});
      await toast(autoApprove ? '🔐 Auto-approve on' : '🔐 Auto-approve off');
      await showMenu(
        query,
        [
          '🔐 Auto-approve',
          '',
          `Current: ${autoApprove ? 'on' : 'off'}`,
          autoApprove
            ? 'Tools run without asking.'
            : 'Tools that need approval may be refused.',
          '',
          'Tap the button again to toggle.',
        ].join('\n'),
        {
          inline_keyboard: [
            [{ text: autoApprove ? 'Turn off' : 'Turn on', callback_data: 'menu:approve' }],
            [{ text: '🏠 Main menu', callback_data: 'menu:help' }],
          ],
        },
      );
      return;
    }

    if (data === 'menu:queue') {
      await toast();
      const queue = await state.listQueue();
      pendingCount = queue.length;
      const lines = queue.length
        ? [
            `📋 Queued messages (${queue.length})`,
            '',
            ...queue.slice(0, 10).map(
              (task, index) => `${index + 1}. ${truncate(task.text.replace(/\s+/g, ' '), 140)}`,
            ),
            '',
            'Manage with /queue remove <number> or /queue clear.',
          ]
        : ['📋 Queue is empty.'];
      await showMenu(query, lines.join('\n'), backKeyboard());
      return;
    }

    if (data === 'menu:diff') {
      await toast();
      const view = await workspaceDiff();
      await showMenu(query, truncate(view.text, 3500), backKeyboard());
      return;
    }

    if (data === 'menu:export') {
      await toast('🧾 Preparing the export…');
      await handleExport();
      return;
    }

    if (data === 'menu:workspace') {
      await toast();
      await showMenu(query, workspaceText(), backKeyboard());
      return;
    }

    if (data === 'menu:web') {
      await toast();
      await showMenu(
        query,
        webUrl
          ? `🌐 Web panel\n${webUrl}\n\nLive transcript of this conversation. Use the Clear chat button in the panel to wipe it.`
          : '🌐 Web panel is disabled. Set TELEGRAM_WEB_PORT to a non-zero port in .env and restart.',
        backKeyboard(),
      );
      return;
    }

    if (data === 'menu:usage') {
      await toast();
      const view = await usageView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data === 'menu:models') {
      await toast();
      const view = await modelsView(0);
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data.startsWith('mp:')) {
      const page = data.slice(3);
      if (page === 'noop') {
        await toast();
        return;
      }
      await toast();
      const view = await modelsView(Number(page));
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data.startsWith('ms:')) {
      const index = Number(data.slice(3));
      const model = menuModels[index];
      if (!model || Date.now() - menuModelsAt > MENU_TTL_MS) {
        await toast('Menu expired. Send /help.');
        return;
      }
      const sameBase = model.id === activeBase();
      const variant = sameBase ? activeVariant() : '';
      setActiveModel(model.id, variant);
      await publishPinnedStatus();
      await toast(`✅ ${model.name}`);
      const view = await modelsView(Math.floor(index / 10));
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data === 'menu:thinking') {
      await toast();
      const view = await thinkingView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data.startsWith('th:')) {
      const level = data.slice(3);
      const models = await refreshModels(true);
      const info = findModel(models, activeBase());
      const levels = info?.variants ?? [];
      if (level !== 'default' && !levels.includes(level)) {
        await toast('That level is no longer available.');
        return;
      }
      setActiveModel(activeBase(), level === 'default' ? null : level);
      await publishPinnedStatus();
      await toast(`💡 ${level === 'default' ? 'Default' : level}`);
      const view = await thinkingView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data === 'menu:sessions') {
      await toast();
      const view = await sessionsView();
      await showMenu(query, view.text, view.keyboard);
      return;
    }

    if (data.startsWith('ss:')) {
      const index = Number(data.slice(3));
      const session = menuSessions[index];
      if (!session || Date.now() - menuSessionsAt > MENU_TTL_MS) {
        await toast('Menu expired. Send /help.');
        return;
      }
      await state.saveSession({ sessionID: session.id });
      sessionInfo = await state.readSession();
      sessionEpoch += 1;
      await resolveLiveModel({ force: true, preferSession: true });
      await publishPinnedStatus().catch(() => {});
      if (sync) await sync.resetBaseline(session.id);
      await toast('🔗 Session linked');
      const view = await sessionsView();
      await showMenu(query, view.text, view.keyboard);
      await sendSessionHistory({ sessionId: session.id, title: session.title }).catch((error) =>
        logger.debug('Could not send the session history.', { error: error.message }),
      );
      return;
    }

    if (data === 'sessions:prev') {
      if (sessionsPage > 0) {
        sessionsPage--;
        const view = await sessionsView(sessionsPage);
        await showMenu(query, view.text, view.keyboard);
      } else {
        await toast('Already on the first page.');
      }
      return;
    }

    if (data === 'sessions:next') {
      const total = menuSessions?.length ?? 0;
      const lastPage = Math.max(0, Math.ceil(total / 6) - 1);
      if (sessionsPage < lastPage) {
        sessionsPage++;
        const view = await sessionsView(sessionsPage);
        await showMenu(query, view.text, view.keyboard);
      } else {
        await toast('Already on the last page.');
      }
      return;
    }

    await toast('Menu expired. Send /help.');
  }

  async function saveAttachment(attachment) {
    const limit = config.maxUploadMb * 1024 * 1024;
    if (attachment.size && attachment.size > limit) {
      throw new Error(
        `file is ${formatBytes(attachment.size)}, the upload limit is ${config.maxUploadMb} MB`,
      );
    }

    const info = await api.getFile(attachment.fileId);
    if (!info?.file_path) throw new Error('Telegram did not return a file path');
    if (Number(info.file_size) > limit) {
      throw new Error(
        `file is ${formatBytes(info.file_size)}, the upload limit is ${config.maxUploadMb} MB`,
      );
    }

    await fs.mkdir(config.uploadDir, { recursive: true });
    const desired = safeFileName(attachment.name, 'file');
    const temporary = path.join(
      config.uploadDir,
      `.incoming-${process.pid}-${randomUUID()}.part`,
    );
    try {
      const result = await api.downloadFile(info.file_path, temporary, { maxBytes: limit });
      if (result.size > limit) {
        throw new Error(`file is larger than the ${config.maxUploadMb} MB limit`);
      }

      // Keep the original name. A suffix is added only when a different file
      // with the same name already exists; an identical re-send reuses it.
      const digest = await sha256File(temporary);
      let name = null;
      for (let index = 1; index <= 999; index += 1) {
        const candidate = numberedFileName(desired, index);
        const target = path.join(config.uploadDir, candidate);
        const existing = await fs.stat(target).catch(() => null);
        if (!existing) {
          await fs.rename(temporary, target);
          name = candidate;
          break;
        }
        if (existing.isFile() && existing.size === result.size) {
          if ((await sha256File(target)) === digest) {
            await fs.rm(temporary, { force: true });
            name = candidate;
            break;
          }
        }
      }
      if (!name) throw new Error('too many files with the same name');

      return {
        path: path.join(config.uploadDir, name),
        name,
        size: result.size,
        mime: attachment.mime,
        kind: mediaKind(attachment.mime, name),
      };
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function handleSendFile(args) {
    const requested = args.join(' ').trim();
    if (!requested) {
      await reply('Usage: /send <path inside the workspace>');
      return;
    }

    let filePath;
    try {
      filePath = assertSendable(activeWorkspace, requested);
    } catch (error) {
      await reply(`⛔ ${error.message}`);
      return;
    }

    // The check above is lexical. Resolve junctions and symlinks as well so an
    // alias inside the workspace cannot expose .env, .state or an outside file.
    try {
      const realWorkspace = await fs.realpath(activeWorkspace);
      const realTarget = await fs.realpath(filePath);
      if (!isInside(realWorkspace, realTarget)) {
        throw new Error('Path is outside the workspace.');
      }
      assertSendable(realWorkspace, path.relative(realWorkspace, realTarget));
      filePath = realTarget;
    } catch (error) {
      if (error.code === 'ENOENT') {
        await reply(`❌ File not found: ${requested}`);
      } else {
        await reply(`⛔ ${error.message}`);
      }
      return;
    }

    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      await reply(`❌ File not found: ${requested}`);
      return;
    }
    if (!stat.isFile()) {
      await reply(`❌ Not a file: ${requested}`);
      return;
    }
    if (stat.size > config.maxSendMb * 1024 * 1024) {
      await reply(
        `❌ File is ${formatBytes(stat.size)}; the send limit is ${config.maxSendMb} MB.`,
      );
      return;
    }

    const fileName = path.basename(filePath);
    try {
      await api.sendDocument({
        chatId: config.userId,
        filePath,
        fileName,
        caption: `📎 ${fileName}`,
      });
      transcript.append({
        role: 'file',
        source: 'bridge',
        text: `Sent ${fileName} (${formatBytes(stat.size)})`,
        files: [fileName],
      });
    } catch (error) {
      logger.warn('Could not send a document.', { error: error.message });
      await reply(`❌ Could not send the file: ${error.message}`);
    }
  }

  async function handleSession(args) {
    const requested = args[0]?.trim();

    if (!requested) {
      if (!sessionInfo.sessionID) {
        await reply(
          '🔗 No session linked yet.\nSend a message to create one, or /sessions then /session <id>.',
        );
        return;
      }
      const base = activeBase();
      const info = findModel(modelCatalog, base);
      await reply(
        [
          `🔗 Linked session: ${sessionInfo.sessionID}`,
          `Model: ${info ? `${info.name} (${base})` : base || 'default'}`,
          `Thinking: ${activeVariant() || 'default'}`,
          '',
          'Open this session in the OpenCode UI to see the Telegram conversation there.',
          'Use /session <id> to link another session, or /new to start fresh.',
        ].join('\n'),
      );
      return;
    }

    let target = requested;
    if (requested.toLowerCase() === 'auto') {
      try {
        const sessions = await listSessions({
          command: config.opencodeCommand,
          workspace: activeWorkspace,
          limit: 1,
        });
        if (!sessions.length) {
          await reply('No OpenCode sessions found.');
          return;
        }
        target = sessions[0].id;
      } catch (error) {
        await reply(`❌ Could not list sessions: ${error.message}`);
        return;
      }
    }

    if (!SESSION_PATTERN.test(target)) {
      await reply('Usage: /session ses_... or /session auto');
      return;
    }

    await state.saveSession({ sessionID: target });
    sessionInfo = await state.readSession();
    sessionEpoch += 1;
    await resolveLiveModel({ force: true, preferSession: true });
    await publishPinnedStatus().catch(() => {});
    if (sync) await sync.resetBaseline(target);
    const base = activeBase();
    const info = findModel(modelCatalog, base);
    await reply(
      [
        `🔗 Linked to ${target}.`,
        `Model: ${info ? `${info.name} (${base})` : base || 'default'}`,
        `Thinking: ${activeVariant() || 'default'}`,
        'Telegram messages now continue this OpenCode session.',
        'Open it in the OpenCode UI to see the messages appear there.',
      ].join('\n'),
    );
    await sendSessionHistory({ sessionId: target }).catch((error) =>
      logger.debug('Could not send the session history.', { error: error.message }),
    );
  }

  function workspaceText() {
    const isOverride = path.resolve(activeWorkspace) !== path.resolve(config.workspace);
    return [
      '📁 OpenCode workspace',
      `Active: ${activeWorkspace}`,
      `Source: ${isOverride ? 'set from Telegram (saved in .state)' : '.env (TELEGRAM_WORKSPACE)'}`,
      '',
      'Change with /workspace <path>. Relative paths resolve against the current workspace; use ~ for your home folder.',
      'Changing the workspace starts a fresh session there.',
    ].join('\n');
  }

  async function applyWorkspace(target) {
    const previous = activeWorkspace;
    activeWorkspace = target;
    runner.workspace = target;
    if (sync) sync.workspace = target;
    modelCatalog = [];
    modelCatalogAt = 0;
    if (path.resolve(target) !== path.resolve(previous)) {
      sessionInfo = await state.clearSession();
      sessionEpoch += 1;
      if (sync) sync.sessionID = null;
    }
    if (path.resolve(target) === path.resolve(config.workspace)) {
      await state.clearWorkspace().catch(() => {});
    } else {
      await state.saveWorkspace(target).catch((error) =>
        logger.warn('Could not save the workspace.', { error: error.message }),
      );
    }
    await resolveLiveModel({ force: true });
    await publishPinnedStatus();
  }

  async function handleWorkspace(args) {
    const requested = args.join(' ').trim();

    if (!requested) {
      await reply(workspaceText());
      return;
    }

    let target = requested.replace(/^"(.*)"$/, '$1');
    if (target === '~' || target.startsWith('~/') || target.startsWith('~\\')) {
      target = path.join(os.homedir(), target.slice(1));
    }
    target = path.isAbsolute(target) ? path.resolve(target) : path.resolve(activeWorkspace, target);

    const stat = await fs.stat(target).catch(() => null);
    if (!stat?.isDirectory()) {
      await reply(`❌ Not a directory: ${target}`);
      return;
    }

    const changed = path.resolve(target) !== path.resolve(activeWorkspace);
    await applyWorkspace(target);
    const info = findModel(modelCatalog, activeBase());
    await reply(
      [
        `${changed ? '✅ Workspace changed.' : '📁 Workspace unchanged.'}`,
        `Active: ${target}`,
        `Model: ${info ? `${info.name} (${activeBase()})` : activeBase() || 'OpenCode default'}`,
        `Thinking: ${activeVariant() || 'default'}`,
        changed ? 'The next message starts a fresh OpenCode session here.' : null,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }

  async function modelInfoView() {
    await refreshModels(true);
    const base = activeBase();
    const info = findModel(modelCatalog, base);
    return {
      text: modelInfoText({
        base,
        variant: activeVariant(),
        info,
        inputs: info?.inputs ?? [],
        outputs: info?.outputs ?? [],
      }),
      keyboard: backKeyboard(),
    };
  }

  // ── Agent switching ────────────────────────────────────────────────
  let menuAgents = [];
  let menuAgentsAt = 0;

  async function fetchAgents() {
    return listAgents({
      command: config.opencodeCommand,
      workspace: activeWorkspace,
      timeoutMs: 15_000,
    }).catch((error) => {
      logger.debug('Could not list OpenCode agents.', { error: error.message });
      return [];
    });
  }

  async function agentsView() {
    const agents = await fetchAgents();
    const active = activeAgent || 'build';
    if (!agents.length) {
      return {
        text: [
          '🤖 Agent',
          '',
          `Current: ${active}`,
          'Could not read the agent list from OpenCode.',
          'Use /agent build or /agent plan to switch anyway.',
        ].join('\n'),
        keyboard: backKeyboard(),
      };
    }
    menuAgents = agents;
    menuAgentsAt = Date.now();
    const rows = agents.map((agent, index) => [
      {
        text: `${agent.id === active ? '✅ ' : ''}${agent.name}`,
        callback_data: `agent:${index}`,
      },
    ]);
    rows.push([{ text: '🏠 Main menu', callback_data: 'menu:help' }]);
    return {
      text: [
        '🤖 Agent',
        '',
        `Active: ${active}`,
        '',
        ...agents.map(
          (agent) =>
            `• ${agent.name} (${agent.id})${agent.description ? ` — ${truncate(agent.description, 110)}` : ''}`,
        ),
        '',
        'Build can edit files and run tools. Plan is read-only and only proposes a plan.',
      ].join('\n'),
      keyboard: { inline_keyboard: rows },
    };
  }

  async function applyAgent(requested) {
    const id = String(requested ?? '').trim();
    if (!/^[A-Za-z0-9._-]+$/.test(id)) {
      await reply('Usage: /agent <id>\nExample: /agent plan');
      return;
    }
    const agents = await fetchAgents();
    const found = agents.find((agent) => agent.id.toLowerCase() === id.toLowerCase());
    if (agents.length && !found) {
      await reply(
        `❌ Unknown agent: ${id}\nAvailable: ${agents.map((agent) => agent.id).join(', ')}`,
      );
      return;
    }
    const target = found?.id ?? id;
    activeAgent = target;
    runner.agent = target;
    await state.saveSettings({ agent: target }).catch((error) =>
      logger.warn('Could not save the agent.', { error: error.message }),
    );
    await publishPinnedStatus().catch(() => {});
    await reply(
      [
        `🤖 Agent set to ${found?.name ?? target} (${target}).`,
        target === 'plan'
          ? 'Plan is read-only: it will describe changes but not edit files.'
          : 'It applies to the next message and continues the same session.',
      ].join('\n'),
    );
  }

  // ── Auto-approve toggle ────────────────────────────────────────────
  async function handleApprove(args) {
    const requested = args[0]?.trim().toLowerCase();
    if (!requested) {
      await reply(
        [
          '🔐 Auto-approve',
          '',
          `Current: ${autoApprove ? 'on' : 'off'}`,
          '',
          autoApprove
            ? 'Tools run without asking. Use /approve off to require approval.'
            : 'Tools that need approval may be refused. Use /approve on to run freely.',
          '',
          'Change with /approve on or /approve off.',
        ].join('\n'),
      );
      return;
    }
    const on = ['on', 'true', 'yes', '1', 'enable'].includes(requested);
    const off = ['off', 'false', 'no', '0', 'disable'].includes(requested);
    if (!on && !off) {
      await reply('Usage: /approve on|off');
      return;
    }
    autoApprove = on;
    runner.autoApprove = on;
    await state.saveSettings({ autoApprove: on }).catch((error) =>
      logger.warn('Could not save auto-approve.', { error: error.message }),
    );
    await publishPinnedStatus().catch(() => {});
    await reply(
      on
        ? '🔐 Auto-approve is on. Tools run without asking.'
        : '🔐 Auto-approve is off. Tools that require approval may be refused instead of run.',
    );
  }

  // ── Queue inspection ───────────────────────────────────────────────
  async function handleQueue(args) {
    const action = (args[0] ?? '').toLowerCase();
    const queue = await state.listQueue();
    pendingCount = queue.length;

    if (!queue.length) {
      await reply('📋 Queue is empty.');
      return;
    }

    if (action === 'clear') {
      await state.clearQueue();
      pendingCount = 0;
      await reply('📋 Queue cleared.');
      return;
    }

    if (action === 'remove' || action === 'rm') {
      const position = Number.parseInt(args[1] ?? '', 10);
      if (!Number.isInteger(position) || position < 1) {
        await reply('Usage: /queue remove <number>\nNumbers come from /queue.');
        return;
      }
      const removed = await state.removeTaskAt(position - 1);
      if (!removed) {
        await reply(`❌ No queued message at #${position}.`);
        return;
      }
      pendingCount = await state.queueCount();
      await reply(`🗑 Removed #${position}: ${truncate(removed.text, 200)}`);
      return;
    }

    if (action === 'remove-all' || action === 'rm-all') {
      await state.clearQueue();
      pendingCount = 0;
      await reply('📋 Queue cleared.');
      return;
    }

    const lines = [`📋 Queued messages (${queue.length})`, ''];
    queue.slice(0, 15).forEach((task, index) => {
      lines.push(`${index + 1}. ${truncate(task.text.replace(/\s+/g, ' '), 160)}`);
    });
    if (queue.length > 15) lines.push(`…and ${queue.length - 15} more`);
    if (busy) lines.push('', 'One message is running now; these start next.');
    lines.push('', 'Remove one with /queue remove <number> · clear all with /queue clear.');
    await reply(lines.join('\n'));
  }

  // ── Workspace diff ─────────────────────────────────────────────────
  const execFileAsync = promisify(execFile);

  async function git(args) {
    const { stdout } = await execFileAsync('git', ['-C', activeWorkspace, ...args], {
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return String(stdout ?? '');
  }

  async function workspaceDiff({ patch = false } = {}) {
    try {
      const inside = (await git(['rev-parse', '--is-inside-work-tree'])).trim();
      if (inside !== 'true') throw new Error('not a work tree');
    } catch {
      return {
        text: [
          '🔍 Workspace changes',
          '',
          `Workspace: ${activeWorkspace}`,
          'This workspace is not a git repository, so there is nothing to diff.',
          'Run git init there to see changed files after each task.',
        ].join('\n'),
      };
    }

    let status = '';
    let stat = '';
    let diff = '';
    try {
      status = (await git(['status', '--short'])).trim();
      stat = (await git(['diff', '--stat'])).trim();
      if (patch) diff = (await git(['diff', '--no-color', '-U2'])).trim();
    } catch (error) {
      return { text: `🔍 Workspace changes\n\nCould not read the diff: ${error.message}` };
    }

    if (!status && !stat) {
      return { text: `🔍 Workspace changes\n\nNo uncommitted changes in ${activeWorkspace}.` };
    }

    const statusLines = status ? status.split('\n') : [];
    const lines = [
      '🔍 Workspace changes',
      `Workspace: ${activeWorkspace}`,
      '',
      ...statusLines.slice(0, 20),
    ];
    if (statusLines.length > 20) lines.push(`…and ${statusLines.length - 20} more files`);
    if (stat) lines.push('', stat);
    if (patch && diff) lines.push('', '────────', truncate(diff, 3000));
    if (!patch) lines.push('', 'Use /diff to see the full patch.');
    return { text: lines.join('\n') };
  }

  async function sendTaskDiff() {
    try {
      const view = await workspaceDiff();
      if (!view.text.includes('No uncommitted changes') && !view.text.includes('not a git repository')) {
        await send(view.text, { role: 'bridge', meta: { source: 'bridge' } });
      }
    } catch (error) {
      logger.debug('Could not build the task diff summary.', { error: error.message });
    }
  }

  // ── Markdown export of the conversation ────────────────────────────
  async function handleExport() {
    const entries = transcript.list(1000);
    if (!entries.length) {
      await reply('🧾 Nothing to export yet.');
      return;
    }

    const lines = [
      '# TeleCode conversation',
      '',
      `Exported: ${new Date().toISOString()}`,
      `Workspace: ${activeWorkspace}`,
      `Model: ${activeBase() || 'OpenCode default'}`,
      '',
    ];
    let chars = 0;
    for (const entry of entries) {
      if (chars > 400_000) {
        lines.push('…transcript truncated for export.');
        break;
      }
      const label =
        entry.role === 'user'
          ? 'You'
          : entry.role === 'assistant'
            ? 'OpenCode'
            : entry.role === 'file'
              ? 'File'
              : 'TeleCode';
      const body = String(entry.text ?? '').trim();
      if (!body) continue;
      lines.push(`## ${label}`, '', body, '');
      chars += body.length;
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `telecode-chat-${stamp}.md`;
    const filePath = path.join(config.stateDir, 'exports', fileName);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, lines.join('\n'), 'utf8');

    try {
      await api.sendDocument({
        chatId: config.userId,
        filePath,
        fileName,
        caption: '🧾 Conversation export',
      });
      transcript.append({
        role: 'file',
        source: 'bridge',
        text: `Exported the conversation as ${fileName}`,
        files: [fileName],
      });
      await reply(
        `🧾 Exported ${entries.length} entries as Markdown.\nSaved on the PC at ${filePath}`,
      );
    } catch (error) {
      logger.warn('Could not send the export file.', { error: error.message });
      await reply(`❌ Could not send the export: ${error.message}`);
    } finally {
      await fs.rm(filePath, { force: true }).catch(() => {});
    }
  }

  async function handleCommand(message, command, args) {
    if (command === '/start' || command === '/help') {
      await replyMenu(helpText(), mainKeyboard());
      return;
    }

    if (command === '/whoami') {
      await reply(`Your Telegram user ID: ${message.from.id}`);
      return;
    }

    if (command === '/status') {
      await reply(await statusNowText());
      return;
    }

    if (command === '/workspace') {
      await handleWorkspace(args);
      return;
    }

    if (command === '/modelinfo') {
      const view = await modelInfoView();
      await replyMenu(view.text, view.keyboard);
      return;
    }

    if (command === '/agent') {
      if (!args.length) {
        const view = await agentsView();
        await replyMenu(view.text, view.keyboard);
      } else {
        await applyAgent(args[0]);
      }
      return;
    }

    if (command === '/approve' || command === '/auto') {
      await handleApprove(args);
      return;
    }

    if (command === '/queue') {
      await handleQueue(args);
      return;
    }

    if (command === '/diff') {
      const view = await workspaceDiff({
        patch: ['full', 'patch', 'all'].includes((args[0] ?? '').toLowerCase()),
      });
      await reply(truncate(view.text, 3900));
      return;
    }

    if (command === '/export') {
      await handleExport();
      return;
    }

    if (command === '/new') {
      sessionInfo = await state.clearSession();
      sessionEpoch += 1;
      if (liveModelBase) liveModelSource = 'selected';
      await reply('🆕 Session cleared. The next message starts a fresh OpenCode session.');
      return;
    }

    if (command === '/stop') {
      const killed = runner.cancel();
      await state.clearQueue();
      pendingCount = 0;
      await reply(
        killed
          ? '⏹ Stopping the running task and clearing the queue.'
          : '🟢 Nothing is running. Queue cleared.',
      );
      return;
    }

    if (command === '/model') {
      const requested = args[0]?.trim();
      const models = await refreshModels(true);

      if (!requested) {
        const view = await modelsView(0);
        await replyMenu(view.text, view.keyboard);
        return;
      }

      if (!MODEL_PATTERN.test(requested)) {
        await reply(
          'Usage: /model provider/model or /model provider/model#variant\nExample: /model opencode/big-pickle',
        );
        return;
      }

      const parsed = parseModelRef(requested);
      const info = findModel(models, parsed.base);
      if (models.length && !info) {
        await reply(`❌ Unknown model: ${parsed.base}\nUse /models to see the available models.`);
        return;
      }
      if (parsed.variant && info && !info.variants.includes(parsed.variant)) {
        await reply(
          `❌ ${info.name} has no "${parsed.variant}" thinking level.\nAvailable: ${info.variants.join(', ') || 'none'}`,
        );
        return;
      }

      const sameBase = parsed.base === activeBase();
      // "" explicitly clears a variant, so a TELEGRAM_MODEL#variant default
      // cannot leak into a different model or override /thinking default.
      const variant = parsed.variant ?? (sameBase ? activeVariant() : '');
      setActiveModel(parsed.base, variant);
      await publishPinnedStatus();
      await reply(
        [
          `✅ Model set to ${info?.name ?? parsed.base} (${parsed.base}).`,
          `Inputs: ${formatInputs(info?.inputs ?? [])}`,
          `Thinking: ${variant || 'default'}`,
          'It applies to the next message and continues the same session.',
        ].join('\n'),
      );
      return;
    }

    if (command === '/models') {
      const view = await modelsView(0);
      await replyMenu(view.text, view.keyboard);
      return;
    }

    if (command === '/thinking') {
      const requested = args[0]?.trim().toLowerCase();
      const models = await refreshModels(true);
      const base = activeBase();
      const info = findModel(models, base);

      if (!requested) {
        const view = await thinkingView();
        await replyMenu(view.text, view.keyboard);
        return;
      }

      if (requested === 'default' || requested === 'auto') {
        setActiveModel(activeBase(), null);
        await publishPinnedStatus();
        await reply(
          `🧠 Thinking reset to the model default for ${(info?.name ?? base) || 'the active model'}.`,
        );
        return;
      }

      const levels = info?.variants ?? [];
      if (!levels.length) {
        await reply(
          `❌ ${(info?.name ?? base) || 'The active model'} has no thinking levels.\n` +
            'Switch to a model with a reasoning variant, for example opencode/deepseek-v4.1-flash-free.',
        );
        return;
      }

      const level = requested === 'off' ? 'none' : requested;
      if (!levels.includes(level)) {
        await reply(
          `❌ Unknown thinking level: ${requested}\nAvailable: ${levels.join(', ')}\nUse /thinking default to reset.`,
        );
        return;
      }

      setActiveModel(activeBase(), level);
      await publishPinnedStatus();
      await reply(
        [
          `🧠 Thinking set to ${level} for ${info?.name ?? base}.`,
          'It applies to the next message and continues the same session.',
        ].join('\n'),
      );
      return;
    }

    if (command === '/session') {
      await handleSession(args);
      return;
    }

    if (command === '/sessions') {
      const view = await sessionsView();
      await replyMenu(view.text, view.keyboard);
      return;
    }

    if (command === '/send') {
      await handleSendFile(args);
      return;
    }

    if (command === '/web') {
      await reply(
        webUrl
          ? `🌐 Web panel: ${webUrl}\nLive transcript of this Telegram ↔ OpenCode conversation. Use the Clear chat button to wipe it.`
          : 'Web panel is disabled. Set TELEGRAM_WEB_PORT to a non-zero port in .env and restart.',
      );
      return;
    }

    if (command === '/usage') {
      const view = await usageView();
      await replyMenu(view.text, view.keyboard);
      return;
    }

    if (command === '/ping') {
      await reply('🏓 pong');
      return;
    }

    await reply(`Unknown command: ${command}\n\n${helpText()}`);
  }

  async function enqueue(message, text, { files = [], display = text } = {}) {
    const task = {
      id: `tsk_${randomUUID()}`,
      text,
      messageId: message.message_id ?? null,
      chatId: message.chat.id,
      userId: message.from.id,
      createdAt: new Date().toISOString(),
      attachments: files.map((file) => file?.path).filter(Boolean),
    };
    const saved = await state.addTask(task);
    if (!saved) return;

    pendingCount = await state.queueCount();
    const names = files.map((file) => file.name || String(file));
    const media = files
      .filter((file) => file && typeof file === 'object' && file.name)
      .map((file) => ({
        name: file.name,
        mime: file.mime || '',
        kind: file.kind || mediaKind(file.mime, file.name),
        size: file.size || 0,
      }))
      .filter((file) => file.kind);
    transcript.append({
      role: 'user',
      source: 'telegram',
      text: display,
      files: names,
      ...(media.length ? { media } : {}),
    });

    const fileNote = files.length
      ? `\n📎 ${files.map((file) => file.name).join(', ')}`
      : '';
    await send(`📥 Queued (#${pendingCount})\n${truncate(display, 300)}${fileNote}`, {
      role: 'system',
    });
  }

  async function handleUpdate(update) {
    if (update.callback_query) {
      const query = update.callback_query;
      if (
        query.message?.chat?.id !== config.userId ||
        query.from?.id !== config.userId ||
        query.from?.is_bot === true
      ) {
        logger.warn('Ignored a callback query from an unauthorized chat/user.', {
          chat_id: query.message?.chat?.id,
          user_id: query.from?.id,
        });
        return;
      }
      await handleCallbackQuery(query);
      return;
    }

    const message = update.message;
    if (!message) return;
    if (!isAuthorized(message)) {
      logger.warn('Ignored a message from an unauthorized chat/user.', {
        chat_id: message.chat?.id,
        user_id: message.from?.id,
      });
      return;
    }

    const text = message.text?.trim() ?? '';
    const attachments = attachmentsFromMessage(message);

    if (text.startsWith('/') && !attachments.length) {
      const { command, args } = commandParts(text);
      await handleCommand(message, command, args);
      return;
    }

    if (attachments.length) {
      const saved = [];
      try {
        for (const attachment of attachments) {
          saved.push(await saveAttachment(attachment));
        }
      } catch (error) {
        logger.warn('Could not download an attachment.', { error: error.message });
        await reply(`❌ Could not download the attachment: ${error.message}`);
        return;
      }

      const caption = text || message.caption?.trim() || '';
      const prompt = buildAttachmentPrompt(caption, saved);
      const display = caption || saved.map((file) => file.name).join(', ');

      // Warn early when the active model cannot read this kind of input; the
      // file is still attached and passed as a path, so the task can proceed.
      const modelInfo = findModel(modelCatalog, activeBase());
      const supported = modelInfo?.inputs ?? [];
      if (supported.length) {
        const labels = { image: 'images', audio: 'voice/audio', video: 'video', pdf: 'PDF' };
        const missing = [...new Set(saved.map((file) => inputKind(file.mime, file.name)).filter(Boolean))]
          .filter((kind) => !supported.includes(kind));
        if (missing.length) {
          await send(
            `⚠️ ${modelInfo.name} cannot read ${missing.map((kind) => labels[kind] || kind).join(', ')}. ` +
              'The file is still attached, but use /models to pick a model that supports it.',
            { role: 'system', meta: { source: 'bridge', level: 'warn' } },
          ).catch(() => {});
        }
      }

      await enqueue(message, prompt, { files: saved, display });
      return;
    }

    if (!text) {
      if (message.sticker) {
        await reply('Stickers are not supported. Send the file itself instead.');
      }
      return;
    }

    await enqueue(message, text, { display: text });
  }

  async function pollOnce() {
    const previousOffset = await state.readOffset();
    const params = { limit: 100, timeout: 0, allowedUpdates: ['message', 'callback_query'] };
    if (previousOffset !== null) params.offset = previousOffset + 1;

    let updates;
    try {
      updates = await api.getUpdates(params);
    } catch (error) {
      if (isWebhookConflict(error)) {
        await ensureWebhookCleared(api, logger);
      }
      throw error;
    }

    if (!Array.isArray(updates)) return;

    let lastUpdateId = previousOffset;
    let retryError = null;
    for (const update of updates) {
      try {
        await handleUpdate(update);
      } catch (error) {
        logger.warn('Failed to handle a Telegram update.', {
          update_id: update.update_id,
          error: error.message,
        });
        // A temporary failure must not advance the offset past this update, or
        // the message would be lost. Leave the offset untouched and retry.
        if (telegramConnectionReason(error) || telegramRetryAfterSeconds(error)) {
          retryError = error;
          break;
        }
      }
      if (Number.isInteger(update.update_id)) {
        lastUpdateId =
          lastUpdateId === null ? update.update_id : Math.max(lastUpdateId, update.update_id);
      }
    }

    if (lastUpdateId !== null && lastUpdateId !== previousOffset) {
      await state.writeOffset(lastUpdateId);
    }
    if (retryError) throw retryError;
  }

  async function runTask(task) {
    const taskSessionID = sessionInfo.sessionID;
    const taskSessionEpoch = sessionEpoch;
    const taskStartedAt = Date.now();

    let statusMessageId = null;
    try {
      const status = await api.sendMessage({
        chatId: config.userId,
        text: `⏳ Working…\n${truncate(task.text, 300)}`,
      });
      statusMessageId = status.message_id;
    } catch (error) {
      logger.warn('Could not send the progress message.', { error: error.message });
    }

    let activity = 'Starting OpenCode…';
    let preview = '';
    let lastEditAt = 0;
    let editing = false;
    let pendingText = null;

    live.task = task.text;
    live.activity = activity;
    live.preview = '';
    live.taskStartedAt = taskStartedAt;

    const modelBadge = () => {
      const base = activeBase();
      const info = findModel(modelCatalog, base);
      const name = info?.name ?? base ?? 'OpenCode default';
      return `${name}${activeVariant() ? ` #${activeVariant()}` : ''}`;
    };

    const statusTextNow = () => {
      const lines = [
        `⏳ Working… ${formatDuration(Date.now() - taskStartedAt)}`,
        `🤖 ${modelBadge()}${activeAgent && activeAgent !== 'build' ? ` · agent ${activeAgent}` : ''}`,
        activity,
        '',
        `▶ ${truncate(task.text, 200)}`,
      ];
      if (preview) {
        lines.push('', '────────', truncate(preview, 1200));
      }
      return lines.join('\n');
    };

    async function flushStatus(force = false) {
      if (!statusMessageId) return;
      pendingText = statusTextNow();
      if (editing) return;
      const wait = config.progressIntervalMs - (Date.now() - lastEditAt);
      if (!force && wait > 0) return;
      editing = true;
      const value = pendingText;
      try {
        await api.editMessageText({
          chatId: config.userId,
          messageId: statusMessageId,
          text: value,
        });
        lastEditAt = Date.now();
      } catch (error) {
        logger.debug('Progress edit failed.', { error: error.message });
      } finally {
        editing = false;
        if (pendingText !== value) void flushStatus();
      }
    }

    const progressTimer = setInterval(() => void flushStatus(), config.progressIntervalMs);
    progressTimer.unref?.();

    const handleEvent = (event) => {
      const part = event.part ?? {};
      if (event.type === 'tool_use') {
        const title = part.state?.title || part.tool || 'tool';
        const status = part.state?.status === 'running' ? '…' : '✓';
        activity = `🔧 ${title} ${status}`;
      } else if (event.type === 'text') {
        activity = '✍️ Writing the answer…';
        if (typeof part.text === 'string' && part.text.trim()) {
          preview = part.text.trim();
        }
      } else if (event.type === 'step_start') {
        activity = '🧠 Thinking…';
      } else if (event.type === 'step_finish') {
        activity = '✅ Finishing…';
      }
      live.activity = activity;
      live.preview = preview;
      void flushStatus();
    };

    const runOnce = () =>
      runner.run({
        prompt: task.text,
        sessionID: sessionInfo.sessionID,
        model,
        files: Array.isArray(task.attachments) ? task.attachments : [],
        timeoutMs: config.taskTimeoutMinutes * 60_000,
        onEvent: handleEvent,
      });

    activity = '🔎 Resolving the live model…';
    live.activity = activity;
    await flushStatus(true);
    await resolveLiveModel({ force: true });
    let model = activeRef() || null;
    await flushStatus(true);
    await publishPinnedStatus().catch(() => {});
    activity = 'Starting OpenCode…';
    live.activity = activity;
    await flushStatus(true);

    let result = await runOnce();

    // `opencode run` sometimes exits immediately with no output while its
    // background server is restarting. Nothing ran, so one retry is safe.
    const transient =
      result.exitCode !== 0 &&
      !result.error &&
      !result.providerError &&
      !result.cancelled &&
      !result.timedOut &&
      !result.stderr &&
      !result.text;
    if (transient) {
      logger.warn('OpenCode exited with no output; retrying once.', {
        exit_code: result.exitCode,
      });
      activity = '🔁 Retrying OpenCode…';
      live.activity = activity;
      await flushStatus(true);
      await sleep(2000);
      result = await runOnce();
    }

    // The catalog said this model exists, but the provider disagreed. Re-resolve
    // from live data (excluding the dead model) and retry the prompt once.
    if (model && isModelUnavailableError(result.providerError)) {
      const missing = model;
      const missingBase = parseModelRef(missing).base;
      logger.warn('The selected model is not available; re-resolving from live data.', {
        model: missing,
        provider_type: result.providerError?.type ?? null,
      });
      if (configuredBase === missingBase) {
        configuredBase = null;
        configuredVariant = null;
      }
      await state
        .saveSession({ model: null, variant: null })
        .then((value) => {
          sessionInfo = value;
        })
        .catch(() => {});
      await resolveLiveModel({ force: true, preferSession: true, exclude: missingBase });
      model = activeRef() || null;
      await publishPinnedStatus().catch(() => {});
      const replacement = model || 'the OpenCode default model';
      activity = '🔁 Model changed; retrying…';
      live.activity = activity;
      await flushStatus(true);
      await send(
        `⚠️ Model ${missing} is no longer available. Switched to ${replacement}. Use /models to choose another.`,
        { role: 'system', meta: { level: 'warn' } },
      ).catch(() => {});
      result = await runOnce();
    }

    clearInterval(progressTimer);

    const seconds = formatDuration(Date.now() - taskStartedAt);
    const durationMs = Date.now() - taskStartedAt;

    if (result.sessionID) {
      if (sessionEpoch === taskSessionEpoch) {
        sessionInfo = await state
          .saveSession({
            sessionID: result.sessionID,
          })
          .catch((error) => {
            logger.warn('Could not save the session id.', { error: error.message });
            return sessionInfo;
          });
      } else {
        // /new or /session changed the link while this task was running. Do
        // not silently switch the chat back to the session it just left.
        logger.info('Kept the newly linked session; ignored the finishing task session.', {
          task_session: taskSessionID,
          linked_session: sessionInfo.sessionID,
        });
      }
    }

    if (result.cancelled) {
      live.activity = 'Stopped';
      if (statusMessageId) {
        await api
          .editMessageText({
            chatId: config.userId,
            messageId: statusMessageId,
            text: `⏹ Stopped after ${seconds}.`,
          })
          .catch(() => {});
      }
      transcript.append({
        role: 'system',
        source: 'bridge',
        text: `⏹ Stopped after ${seconds}.`,
        level: 'warn',
      });
      return;
    }

    if (result.timedOut) {
      live.activity = 'Timed out';
      if (statusMessageId) {
        await api
          .editMessageText({
            chatId: config.userId,
            messageId: statusMessageId,
            text: `⌛ Timed out after ${seconds}; OpenCode was terminated.`,
          })
          .catch(() => {});
      }
      transcript.append({
        role: 'system',
        source: 'bridge',
        text: `⌛ Timed out after ${seconds}; OpenCode was terminated.`,
        level: 'error',
      });
      return;
    }

    const startupFailure = openCodeFailureText(result);
    if (startupFailure) {
      const detail = truncate(result.stderr || result.text || '', 1500);
      logger.error('OpenCode could not be started or could not connect.', {
        exit_code: result.exitCode,
        error: result.error?.message ?? null,
        stderr: result.stderr?.slice(0, 1000) ?? '',
      });
      live.activity = 'Connection failed';
      const message = `❌ ${startupFailure}${detail ? `\n\n${detail}` : ''}`;
      if (statusMessageId) {
        await api
          .editMessageText({
            chatId: config.userId,
            messageId: statusMessageId,
            text: message,
          })
          .catch(() => {});
        transcript.append({
          role: 'system',
          source: 'bridge',
          text: message,
          level: 'error',
        });
      } else {
        await send(message, { role: 'system', meta: { level: 'error' } }).catch(() => {});
      }
      return;
    }

    const providerFailure =
      result.exitCode !== 0 || !result.text
        ? openCodeProviderErrorText(result.providerError)
        : null;
    if (providerFailure) {
      logger.error('OpenCode provider rejected the request.', {
        type: result.providerError?.type ?? null,
        status: result.providerError?.status ?? null,
        message: result.providerError?.message ?? null,
        retry_after_ms: result.providerError?.retryAfterMs ?? null,
        model: model || 'default',
      });
      live.activity = 'Failed';
      const message = `❌ ${providerFailure}`;
      if (statusMessageId) {
        await api
          .editMessageText({
            chatId: config.userId,
            messageId: statusMessageId,
            text: message,
          })
          .catch(() => {});
        transcript.append({
          role: 'system',
          source: 'bridge',
          text: message,
          level: 'error',
        });
      } else {
        await send(message, { role: 'system', meta: { level: 'error' } }).catch(() => {});
      }
      return;
    }

    if (result.exitCode !== 0) {
      const detail = truncate(result.stderr || result.text || 'no output', 3000);
      logger.error('OpenCode task failed.', {
        exit_code: result.exitCode,
        stderr: (result.stderr || '').slice(0, 1000),
        error: result.error?.message ?? null,
        session: result.sessionID ?? null,
      });
      live.activity = 'Failed';
      if (statusMessageId) {
        await api
          .editMessageText({
            chatId: config.userId,
            messageId: statusMessageId,
            text: `❌ Failed (exit ${result.exitCode}) after ${seconds}.\n\n${detail}`,
          })
          .catch(() => {});
      } else {
        await send(`❌ Failed (exit ${result.exitCode}) after ${seconds}.\n\n${detail}`, {
          role: 'system',
          meta: { level: 'error' },
        });
      }
      transcript.append({
        role: 'system',
        source: 'bridge',
        text: `❌ Failed (exit ${result.exitCode}) after ${seconds}. ${detail}`,
        level: 'error',
      });
      return;
    }

    const usageSummary = formatUsage({ cost: result.cost, tokens: result.tokens });
    lastTaskUsage = { cost: result.cost || 0, tokens: result.tokens ?? null };
    const usageSuffix = usageSummary ? ` · ${usageSummary}` : '';
    live.activity = 'Finishing…';
    if (statusMessageId) {
      await api
        .editMessageText({
          chatId: config.userId,
          messageId: statusMessageId,
          text: `✅ Done in ${seconds}${usageSuffix} · ${modelBadge()}\n${truncate(task.text, 200)}`,
        })
        .catch(() => {});
    }

    if (result.text) {
      await send(result.text, {
        role: 'assistant',
        meta: {
          source: 'telegram',
          taskId: task.id,
          durationMs,
          cost: result.cost || 0,
          tokens: result.tokens ?? null,
          usage: usageSummary || null,
        },
      });
      await sendTaskDiff().catch(() => {});
    } else {
      await send(`✅ Done in ${seconds}${usageSuffix}, but OpenCode returned no text.`, {
        role: 'system',
      });
    }
  }

  async function pump() {
    if (busy || !running) return;
    const task = await state.takeNextTask();
    if (!task) return;
    pendingCount = Math.max(0, pendingCount - 1);
    busy = true;
    await state.saveCurrentTask(task).catch((error) =>
      logger.warn('Could not record the running task.', { error: error.message }),
    );
    const run = runTask(task)
      .catch(async (error) => {
        logger.error('Task failed unexpectedly.', { error: error.message });
        await send(`❌ Task failed: ${error.message}`, {
          role: 'system',
          meta: { level: 'error' },
        }).catch(() => {});
      })
      .finally(async () => {
        await state.clearCurrentTask().catch(() => {});
        if (sync) {
          await sync.catchUp().catch((error) => {
            logger.debug('Session sync catch-up failed.', { error: error.message });
          });
        }
        busy = false;
        live.task = null;
        live.activity = 'Idle';
        live.preview = '';
        live.taskStartedAt = null;
      });
    void run;
  }

  let closing = false;
  async function shutdown(reason, { notify = true, exit = true } = {}) {
    if (closing) return;
    closing = true;
    running = false;
    logger.info('Bridge shutting down.', { reason, busy, queued: pendingCount });
    runner.cancel();
    // An intentional stop must not leave the task behind for crash recovery.
    await state.clearCurrentTask().catch(() => {});
    await lifecycle.clearStopRequest().catch(() => {});
    await lifecycle.end(reason).catch((error) =>
      logger.warn('Could not write the lifecycle stop record.', { error: error.message }),
    );
    await state.clearPid().catch(() => {});
    await state.releaseLock().catch(() => {});
    if (webServer) await new Promise((resolve) => webServer.close(resolve)).catch(() => {});
    await closeControlPanel();
    updatePanelStatus({ online: false, label: 'Stopped', activity: 'TeleCode is offline' });

    const details = [];
    if (busy) details.push('A running OpenCode task was stopped.');
    if (pendingCount > 0) {
      details.push(`${pendingCount} queued message(s) will resume on the next start.`);
    }
    if (notify) {
      await send([`🔴 TeleCode offline (${reason}).`, ...details].join('\n'), {
        role: 'system',
        meta: { source: 'bridge', level: 'warn' },
      }).catch(() => {});
    }
    if (exit) process.exit(0);
  }

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGBREAK', () => void shutdown('SIGBREAK'));
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception.', { error: error.message });
    void shutdown('uncaught exception');
  });
  process.on('unhandledRejection', (error) => {
    logger.error('Unhandled rejection.', {
      error: error instanceof Error ? error.message : String(error),
    });
    void shutdown('unhandled rejection');
  });

  // ── Native dashboard actions ─────────────────────────────────────
  // The window only sends an action name; everything below runs in this
  // process with the live state, so the panel never needs a second config.
  let panelRestarting = false;

  async function scheduleRestart({ setup = false, reset = false } = {}) {
    if (panelRestarting) return;
    panelRestarting = true;
    logger.info('Restart requested from the TeleCode window.', { setup, reset });
    await shutdown('restart requested', { notify: false, exit: false });
    relaunchTeleCode({ appRoot: config.appRoot, setup, reset });
    setTimeout(() => process.exit(0), 300);
  }

  function openExternal(target) {
    if (process.platform === 'win32') {
      const child = spawn('explorer.exe', [target], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
    }
  }

  async function clearUploadsFolder() {
    let entries = [];
    try {
      entries = await fs.readdir(config.uploadDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    let removed = 0;
    for (const entry of entries) {
      try {
        await fs.rm(path.join(config.uploadDir, entry.name), {
          recursive: true,
          force: true,
        });
        removed += 1;
      } catch {
        // A file still open by OpenCode stays; the next clear can remove it.
      }
    }
    return removed;
  }

  setPanelHandlers({
    openPanel: async () => {
      if (!webUrl) {
        return { ok: false, message: 'The web panel is disabled in .env (TELEGRAM_WEB_PORT=0).' };
      }
      const target = new URL(webUrl);
      if (config.webToken) target.searchParams.set('token', config.webToken);
      openBrowser(target.toString());
      return { ok: true, message: 'Opened the web panel in your browser.' };
    },
    openData: async () => {
      openExternal(config.appRoot);
      return { ok: true, message: 'Opened the data folder.' };
    },
    openWorkspace: async () => {
      openExternal(activeWorkspace);
      return { ok: true, message: 'Opened the workspace folder.' };
    },
    openLog: async () => {
      const logFile = path.join(config.stateDir, 'bridge.log');
      const stat = await fs.stat(logFile).catch(() => null);
      if (!stat) return { ok: false, message: 'No log file has been written yet.' };
      openExternal(logFile);
      return { ok: true, message: 'Opened bridge.log.' };
    },
    clearChat: async () => {
      await transcript.clear();
      return { ok: true, message: 'Chat history cleared.' };
    },
    clearUploads: async () => {
      const removed = await clearUploadsFolder();
      return {
        ok: true,
        message: removed
          ? `Deleted ${removed} uploaded file(s).`
          : 'There were no uploaded files to delete.',
      };
    },
    newSession: async () => {
      sessionInfo = await state.clearSession();
      sessionEpoch += 1;
      await publishPinnedStatus().catch(() => {});
      return { ok: true, message: 'Session cleared. The next message starts fresh.' };
    },
    changeToken: async () => {
      void scheduleRestart({ setup: true });
      return { ok: true, message: 'Opening the setup dialog...' };
    },
    restart: async () => {
      void scheduleRestart({});
      return { ok: true, message: 'Restarting TeleCode...' };
    },
    resetAll: async () => {
      void scheduleRestart({ setup: true, reset: true });
      return { ok: true, message: 'Resetting TeleCode...' };
    },
    quit: async () => {
      setTimeout(() => void shutdown('control panel'), 150);
      return { ok: true, message: 'Stopping TeleCode...' };
    },
  });

  const panelState = () => {
    const base = activeBase();
    const info = findModel(modelCatalog, base);
    return {
      online: running,
      label: running ? 'Online' : 'Offline',
      activity: busy
        ? live.activity || 'Working'
        : pendingCount > 0
          ? `${pendingCount} message(s) queued`
          : 'Idle',
      workspace: activeWorkspace,
      model: info?.name || base || 'OpenCode default',
      queue: String(pendingCount),
      uptime: formatUptime(Date.now() - startedAt),
      bot: botUsername || 'connected',
      pending: pendingCount,
    };
  };

  const panelTimer = setInterval(() => updatePanelStatus(panelState()), 2000);
  panelTimer.unref?.();
  // If the window is force-closed, bring it back instead of running headless.
  const panelWatchdog = setInterval(() => void ensureControlPanel(), 5000);
  panelWatchdog.unref?.();
  updatePanelStatus(panelState());

  if (config.webPort > 0) {
    try {
      webServer = await createWebServer({
        host: config.webHost,
        port: config.webPort,
        token: config.webToken,
        getState: snapshot,
        transcript,
        logger,
        mediaDir: config.uploadDir,
      });
      logger.info('Web panel listening.', { url: webUrl, token_required: Boolean(config.webToken) });
    } catch (error) {
      logger.error('Web panel failed to start.', { error: error.message });
      webServer = null;
      webUrl = null;
    }
  }

  const base = activeBase();
  const modelInfo = findModel(modelCatalog, base);
  const modelLabel = modelInfo ? `${modelInfo.name} (${base})` : base || 'default';
  const autoFreeNote = liveModelSource === 'auto-free' ? ' — auto-selected free model' : '';
  const variant = activeVariant();
  const modelWarning = !modelCatalog.length
    ? null
    : base && !modelInfo
      ? `⚠️ Model ${base} is not available in this OpenCode installation. Use /models to choose one; tasks will fail until then.`
      : modelInfo && variant && modelInfo.variants.length && !modelInfo.variants.includes(variant)
        ? `⚠️ Thinking level "${variant}" is not available for ${base}. Use /thinking to choose one; tasks may fail until then.`
        : null;
  if (modelWarning) {
    logger.warn('The selected model or thinking level is not in the OpenCode catalog.', {
      model: base,
      variant,
      catalog_size: modelCatalog.length,
    });
  }
  const onlineNote = previousRun.unclean
    ? previousRun.downtimeMs != null
      ? `⚠️ Previous run ended unexpectedly; last heartbeat ${formatUptime(previousRun.downtimeMs)} ago.`
      : '⚠️ Previous run ended unexpectedly.'
    : previousRun.downtimeMs != null && previousRun.downtimeMs > 5000
      ? `Back online after ${formatUptime(previousRun.downtimeMs)} offline.`
      : null;

  logger.info('TeleCode bridge online.', {
    workspace: activeWorkspace,
    model: activeRef() || 'default',
    auto_approve: config.autoApprove,
    web: webUrl,
    pid: process.pid,
    previous_unclean: previousRun.unclean,
    downtime_ms: previousRun.downtimeMs,
  });

  await flushOutbox().catch((error) =>
    logger.warn('Could not flush queued replies.', { error: error.message }),
  );

  // Reuse the pinned status message from a previous run when possible.
  pinnedStatusId = await state.readPinnedStatus().catch(() => null);

  // The pinned card is the permanent status line (model, thinking, agent,
  // workspace). Publish it first so the startup notice can point at it instead
  // of repeating the same fields.
  const pinnedOk = await publishPinnedStatus().catch((error) => {
    logger.warn('Could not publish the pinned status.', { error: error.message });
    return false;
  });

  await send(
    [
      '🟢 TeleCode online.',
      onlineNote,
      modelWarning,
      pinnedOk
        ? 'Model, thinking, agent and workspace are in the pinned status above.'
        : [
            `Workspace: ${activeWorkspace}`,
            `Model: ${modelLabel}${autoFreeNote}`,
            `Inputs: ${formatInputs(modelInfo?.inputs ?? [])}`,
            `Thinking: ${variant || 'default'}`,
            `Agent: ${activeAgent || 'build'} · auto-approve: ${autoApprove ? 'on' : 'off'}`,
          ].join('\n'),
      webUrl ? `Web panel: ${webUrl}` : null,
      `Process: pid ${process.pid}`,
      '',
      'Send text, photos or files. /help opens the command menu.',
      '',
      'made with 💚 by gilgeekify programming',
    ]
      .filter(Boolean)
      .join('\n'),
    { role: 'bridge', meta: { source: 'bridge' } },
  ).catch((error) => {
    const reason = telegramConnectionReason(error);
    logger.warn(
      reason
        ? `Could not send the startup message: Telegram is unreachable (${reason}).`
        : 'Could not send the startup message.',
      reason ? undefined : { error: error.message },
    );
  });

  // automatically execute /help right after the bridge comes online,
  // so the command menu (the only message with buttons) appears immediately.
  ;(async () => {
    try {
      await handleCommand(
        {
          chat: { id: config.userId },
          from: { id: config.userId, is_bot: false },
          text: '/help',
          date: Date.now(),
        },
        '/help',
        [],
      );
    } catch (e) {
      logger.warn('Auto‑/help on startup failed.', { error: e.message });
    }
  })();

  async function syncLoop() {
    while (running) {
      await sleep(config.syncIntervalMs);
      if (!running || !sync) break;
      try {
        await sync.tick();
      } catch (error) {
        logger.debug('Session sync poll failed.', { error: error.message });
      }
    }
  }
  if (sync) void syncLoop();

  let telegramOfflineSince = null;
  let telegramOfflineLoggedAt = 0;
  let telegramOfflineAttempts = 0;
  let pollDelayMs = config.pollIntervalMs;
  let throttled = false;

  while (running) {
    if (await lifecycle.stopRequested()) {
      await shutdown('stop requested');
      break;
    }

    try {
      await pollOnce();
      throttled = false;
      if (outboxPending) await flushOutbox();
      if (telegramOfflineSince !== null) {
        const downtimeMs = Date.now() - telegramOfflineSince;
        telegramOfflineSince = null;
        telegramOfflineAttempts = 0;
        pollDelayMs = config.pollIntervalMs;
        logger.info('Telegram connection restored.', { downtime_ms: downtimeMs });
        await flushOutbox().catch((error) =>
          logger.warn('Could not flush queued replies.', { error: error.message }),
        );
        if (running && downtimeMs >= 5000) {
          await send(
            `🟢 Telegram connection restored after ${formatUptime(downtimeMs)}. Replies sent during the outage may not have been delivered.`,
            { role: 'system', meta: { level: 'warn' } },
          ).catch((error) =>
            logger.warn('Could not send the reconnection notice.', { error: error.message }),
          );
        }
      }
    } catch (error) {
      const retryAfter = telegramRetryAfterSeconds(error);
      const reason = telegramConnectionReason(error);
      if (retryAfter) {
        throttled = true;
        pollDelayMs = Math.min(retryAfter * 1000, 60_000);
        logger.warn(
          `Telegram is rate-limiting requests; waiting ${retryAfter}s before polling again.`,
        );
      } else if (reason) {
        const now = Date.now();
        if (telegramOfflineSince === null) {
          telegramOfflineSince = now;
          telegramOfflineLoggedAt = now;
          telegramOfflineAttempts = 1;
          logger.warn(`Telegram is unreachable: ${reason}. Retrying in the background.`, {
            error: error.message,
          });
        } else {
          telegramOfflineAttempts += 1;
          if (now - telegramOfflineLoggedAt >= 60_000) {
            telegramOfflineLoggedAt = now;
            logger.warn(
              `Telegram is still unreachable after ${formatUptime(now - telegramOfflineSince)}: ${reason}.`,
              { error: error.message },
            );
          }
        }
        pollDelayMs = Math.min(
          5000,
          config.pollIntervalMs * 2 ** Math.min(telegramOfflineAttempts, 4),
        );
      } else {
        logger.warn('Polling failed.', { error: error.message });
        pollDelayMs = config.pollIntervalMs;
      }
    }

    if (telegramOfflineSince === null && !throttled) {
      await pump().catch((error) => logger.warn('Queue pump failed.', { error: error.message }));
    }
    await lifecycle
      .heartbeat()
      .catch((error) => logger.debug('Could not write a lifecycle heartbeat.', { error: error.message }));
    if (running) await sleep(pollDelayMs);
  }
}

main().catch(async (error) => {
  process.stderr.write(`bridge failed: ${error.message}\n`);
  process.exitCode = 1;
});

