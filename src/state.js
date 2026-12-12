import fs from 'node:fs/promises';
import path from 'node:path';
import { StateError } from './errors.js';

const TASK_ID_PATTERN = /^tsk_[a-zA-Z0-9-]{8,80}$/;

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function atomicWriteJson(filePath, value) {
  const directory = path.dirname(filePath);
  await fs.mkdir(directory, { recursive: true });

  const temporary = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );

  let handle;
  try {
    handle = await fs.open(temporary, 'w');
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle?.close().catch(() => {});
  }

  try {
    await fs.rename(temporary, filePath);
  } catch (error) {
    // Windows can reject rename over an existing file. Retry after removing
    // only the destination; the temp file remains intact until the rename.
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    await fs.rm(filePath, { force: true });
    await fs.rename(temporary, filePath);
  }
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new StateError(`Cannot read state file ${filePath}: ${error.message}`, {
      cause: error,
    });
  }
}

export class StateStore {
  constructor({ stateDir }) {
    this.stateDir = stateDir;
    this.offsetFile = path.join(stateDir, 'telegram-offset.json');
    this.queueFile = path.join(stateDir, 'queue.json');
    this.sessionFile = path.join(stateDir, 'session.json');
    this.lockFile = path.join(stateDir, 'bridge.lock');
    this.pidFile = path.join(stateDir, 'bridge.pid');
    this.outboxFile = path.join(stateDir, 'outbox.json');
    this.currentTaskFile = path.join(stateDir, 'current-task.json');
    this.workspaceFile = path.join(stateDir, 'workspace.json');
    this.pinnedStatusFile = path.join(stateDir, 'pinned-status.json');
    this.settingsFile = path.join(stateDir, 'settings.json');
  }

  async init() {
    await fs.mkdir(this.stateDir, { recursive: true });
  }

  /**
   * Only one bridge may consume getUpdates at a time. A stale lock from a
   * crashed process is reclaimed automatically.
   */
  async acquireLock() {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fs.writeFile(
          this.lockFile,
          JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
          { encoding: 'utf8', flag: 'wx' },
        );
        return true;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let owner = null;
        try {
          owner = JSON.parse(await fs.readFile(this.lockFile, 'utf8'));
        } catch {
          // Unreadable lock: treat as stale.
        }
        if (owner && owner.pid !== process.pid && processIsAlive(owner.pid)) {
          throw new StateError(
            `Another bridge is already running (pid ${owner.pid}). ` +
              'Stop it with "npm run stop" before starting a second one.',
          );
        }
        await fs.rm(this.lockFile, { force: true });
      }
    }
    throw new StateError(`Could not acquire the bridge lock at ${this.lockFile}.`);
  }

  async releaseLock() {
    try {
      const owner = JSON.parse(await fs.readFile(this.lockFile, 'utf8'));
      if (owner?.pid === process.pid) await fs.rm(this.lockFile, { force: true });
    } catch {
      // Nothing to release.
    }
  }

  async writePid() {
    await atomicWriteJson(this.pidFile, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
    });
  }

  async clearPid() {
    await fs.rm(this.pidFile, { force: true }).catch(() => {});
  }

  async readOffset() {
    const value = await readJson(this.offsetFile, null);
    if (value === null) return null;
    if (!Number.isInteger(value.lastUpdateId)) {
      throw new StateError(`Invalid offset state in ${this.offsetFile}`);
    }
    return value.lastUpdateId;
  }

  async writeOffset(lastUpdateId) {
    if (!Number.isInteger(lastUpdateId)) {
      throw new StateError('lastUpdateId must be an integer.');
    }
    await atomicWriteJson(this.offsetFile, {
      lastUpdateId,
      updatedAt: new Date().toISOString(),
    });
  }

  async listQueue() {
    const value = await readJson(this.queueFile, []);
    return Array.isArray(value) ? value : [];
  }

  async saveQueue(queue) {
    await atomicWriteJson(this.queueFile, queue);
  }

  async addTask(task) {
    if (!task?.id || !TASK_ID_PATTERN.test(task.id)) {
      throw new StateError('Cannot save a task without a valid task id.');
    }
    const queue = await this.listQueue();
    if (
      task.messageId !== null &&
      task.messageId !== undefined &&
      queue.some(
        (existing) => existing.messageId === task.messageId && existing.chatId === task.chatId,
      )
    ) {
      return null;
    }
    queue.push(task);
    await this.saveQueue(queue);
    return task;
  }

  async takeNextTask() {
    const queue = await this.listQueue();
    if (!queue.length) return null;
    const [next, ...rest] = queue;
    await this.saveQueue(rest);
    return next;
  }

  async queueCount() {
    return (await this.listQueue()).length;
  }

  async clearQueue() {
    await this.saveQueue([]);
  }

  /** Remove one queued task by its zero-based position. Returns it or null. */
  async removeTaskAt(index) {
    const queue = await this.listQueue();
    if (!Number.isInteger(index) || index < 0 || index >= queue.length) return null;
    const [removed] = queue.splice(index, 1);
    await this.saveQueue(queue);
    return removed;
  }

  /**
   * Preferences chosen from Telegram (auto-approve, agent). They live in state
   * rather than `.env` so the bridge never rewrites the user's credentials.
   */
  async readSettings() {
    const value = await readJson(this.settingsFile, {});
    const settings = {};
    if (typeof value?.autoApprove === 'boolean') settings.autoApprove = value.autoApprove;
    if (typeof value?.agent === 'string' && value.agent.trim()) {
      settings.agent = value.agent.trim();
    }
    return settings;
  }

  async saveSettings(patch) {
    const current = await readJson(this.settingsFile, {});
    const next = { ...(current && typeof current === 'object' ? current : {}), ...patch };
    await atomicWriteJson(this.settingsFile, {
      ...next,
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * Replies that could not be sent while Telegram was unreachable. They are
   * persisted so a restart or a long outage does not lose a finished answer.
   */
  async listOutbox() {
    const value = await readJson(this.outboxFile, []);
    return Array.isArray(value) ? value : [];
  }

  async saveOutbox(items) {
    await atomicWriteJson(this.outboxFile, items);
  }

  async addOutbox(item) {
    if (!item?.id || typeof item.text !== 'string' || !item.text.trim()) {
      throw new StateError('Cannot save an empty outbox item.');
    }
    const items = await this.listOutbox();
    if (items.some((existing) => existing.id === item.id)) return item;
    items.push(item);
    // A long outage should not grow the file without bound. Keep the newest
    // replies; dropping the oldest is the least surprising failure mode.
    await this.saveOutbox(items.slice(-200));
    return item;
  }

  async removeOutbox(id) {
    const items = await this.listOutbox();
    const next = items.filter((item) => item.id !== id);
    if (next.length !== items.length) await this.saveOutbox(next);
  }

  async clearOutbox() {
    await this.saveOutbox([]);
  }

  /**
   * The task currently executing. A hard crash leaves this file behind so the
   * next start can put the prompt back in the queue instead of losing it.
   */
  async readCurrentTask() {
    const value = await readJson(this.currentTaskFile, null);
    return value && typeof value === 'object' && typeof value.id === 'string' ? value : null;
  }

  async saveCurrentTask(task) {
    if (!task?.id || !TASK_ID_PATTERN.test(task.id)) {
      throw new StateError('Cannot save a task without a valid task id.');
    }
    await atomicWriteJson(this.currentTaskFile, task);
  }

  async clearCurrentTask() {
    await fs.rm(this.currentTaskFile, { force: true });
  }

  async readSession() {
    const value = await readJson(this.sessionFile, {});
    return {
      sessionID: typeof value.sessionID === 'string' ? value.sessionID : null,
      model: typeof value.model === 'string' ? value.model : null,
      variant: typeof value.variant === 'string' ? value.variant : null,
      updatedAt: value.updatedAt ?? null,
    };
  }

  async saveSession(patch) {
    const current = await this.readSession();
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    await atomicWriteJson(this.sessionFile, next);
    return next;
  }

  async clearSession() {
    const current = await this.readSession();
    return this.saveSession({
      sessionID: null,
      model: current.model,
      variant: current.variant,
    });
  }

  /**
   * Workspace override chosen from Telegram. Kept in state instead of `.env`
   * so the bridge never rewrites the user's credentials file.
   */
  async readWorkspace() {
    const value = await readJson(this.workspaceFile, null);
    return typeof value?.workspace === 'string' && value.workspace.trim()
      ? value.workspace.trim()
      : null;
  }

  async saveWorkspace(workspace) {
    if (typeof workspace !== 'string' || !workspace.trim()) {
      throw new StateError('Cannot save an empty workspace.');
    }
    await atomicWriteJson(this.workspaceFile, {
      workspace: path.resolve(workspace.trim()),
      updatedAt: new Date().toISOString(),
    });
  }

  async clearWorkspace() {
    await fs.rm(this.workspaceFile, { force: true }).catch(() => {});
  }

  /** Id of the pinned status message, so a restart edits it instead of adding one. */
  async readPinnedStatus() {
    const value = await readJson(this.pinnedStatusFile, null);
    return Number.isInteger(value?.messageId) ? value.messageId : null;
  }

  async savePinnedStatus(messageId) {
    if (!Number.isInteger(messageId)) {
      throw new StateError('The pinned status message id must be an integer.');
    }
    await atomicWriteJson(this.pinnedStatusFile, {
      messageId,
      updatedAt: new Date().toISOString(),
    });
  }
}
