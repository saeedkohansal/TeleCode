import fs from 'node:fs/promises';
import path from 'node:path';
import { fetchSessionMessages } from './sessions.js';

const MAX_SEEN = 500;

export function assistantText(message) {
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .filter(
      (part) =>
        part && part.type === 'text' && typeof part.text === 'string' && part.text.trim(),
    )
    .map((part) => part.text.trim())
    .join('\n\n')
    .trim();
}

export function userDisplay(message) {
  const text = String(message?.text ?? '').trim();
  const files = Array.isArray(message?.files) ? message.files : [];
  const names = files
    .map((file) => file?.name || file?.filename || file?.path || '')
    .filter(Boolean);
  return [text, ...names.map((name) => `📎 ${name}`)].filter(Boolean).join('\n');
}

function createdOf(message) {
  return Number(message?.time?.created) || 0;
}

/**
 * Mirrors activity from the linked OpenCode session into the bridge.
 *
 * The bridge pauses this watcher while it runs its own Telegram task, then
 * calls catchUp() so its own prompt/answer is not forwarded twice. After that,
 * anything typed in the OpenCode TUI is delivered to Telegram and the web panel.
 */
export class SessionSync {
  constructor({
    command,
    workspace,
    filePath,
    logger,
    getSessionId,
    isPaused,
    onUser,
    onAssistant,
    fetchMessages = fetchSessionMessages,
  }) {
    this.command = command;
    this.workspace = workspace;
    this.filePath = filePath;
    this.logger = logger;
    this.getSessionId = getSessionId;
    this.isPaused = isPaused;
    this.onUser = onUser;
    this.onAssistant = onAssistant;
    this.fetchMessages = fetchMessages;

    this.sessionID = null;
    this.lastCreated = 0;
    this.seen = new Map();
  }

  async init() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const value = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      this.sessionID = typeof value.sessionID === 'string' ? value.sessionID : null;
      this.lastCreated = Number(value.lastCreated) || 0;
      this.seen = new Map(
        Array.isArray(value.seen)
          ? value.seen
              .filter((item) => Array.isArray(item) && typeof item[0] === 'string')
              .map((item) => [item[0], Number(item[1]) || 0])
          : [],
      );
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.logger?.warn('Could not read the session sync state.', { error: error.message });
      }
    }
  }

  async save() {
    const value = {
      sessionID: this.sessionID,
      lastCreated: this.lastCreated,
      seen: [...this.seen.entries()].slice(-MAX_SEEN),
    };
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    try {
      await fs.rename(temporary, this.filePath);
    } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      await fs.rm(this.filePath, { force: true });
      await fs.rename(temporary, this.filePath);
    }
  }

  messages(sessionId, limit = 100) {
    return this.fetchMessages({
      command: this.command,
      workspace: this.workspace,
      sessionId,
      limit,
    });
  }

  /** Move the marker to the newest message without forwarding any history. */
  async resetBaseline(sessionId) {
    this.sessionID = sessionId;
    this.lastCreated = 0;
    this.seen = new Map();

    try {
      const messages = await this.messages(sessionId, 20);
      const max = messages.reduce((value, message) => Math.max(value, createdOf(message)), 0);
      this.lastCreated = max;
      for (const message of messages) {
        if (createdOf(message) === max && message.id) this.seen.set(message.id, max);
      }
    } catch (error) {
      this.logger?.debug('Could not read the session baseline.', { error: error.message });
    }

    await this.save().catch((error) =>
      this.logger?.warn('Could not save the session sync state.', { error: error.message }),
    );
  }

  /**
   * Called after a bridge task so the prompt and answer the bridge just sent
   * are treated as already delivered.
   */
  async catchUp() {
    const sessionId = this.getSessionId();
    if (!sessionId) return;
    await this.resetBaseline(sessionId);
  }

  async tick() {
    if (this.isPaused?.()) return;

    const sessionId = this.getSessionId();
    if (!sessionId) return;

    if (sessionId !== this.sessionID || this.lastCreated === 0) {
      // Newly linked session or no valid baseline: do not replay its history.
      await this.resetBaseline(sessionId);
      return;
    }

    const messages = await this.messages(sessionId, 100);
    // A bridge task may have started while this fetch was in flight.
    if (this.isPaused?.()) return;
    const fresh = messages
      .filter((message) => {
        const created = createdOf(message);
        if (created > this.lastCreated) return true;
        if (created === this.lastCreated && message.id && !this.seen.has(message.id)) {
          return true;
        }
        return false;
      })
      .sort((a, b) => createdOf(a) - createdOf(b));

    let changed = false;
    try {
      for (const message of fresh) {
        const created = createdOf(message);

        // Wait for the assistant message to finish streaming.
        if (message.type === 'assistant' && !message.time?.completed) break;

        if (message.type === 'user') {
          const display = userDisplay(message);
          if (display) await this.onUser(message, display);
        } else if (message.type === 'assistant') {
          const text = assistantText(message);
          if (text) await this.onAssistant(message, text);
        }

        if (message.id) this.seen.set(message.id, created);
        this.lastCreated = Math.max(this.lastCreated, created);
        changed = true;
      }
    } catch (error) {
      // Persist the messages that were already forwarded, otherwise the next
      // tick replays them and the chat gets duplicates.
      if (changed) {
        await this.save().catch((saveError) =>
          this.logger?.warn('Could not save the session sync state.', {
            error: saveError.message,
          }),
        );
      }
      throw error;
    }

    if (!changed) return;

    for (const [id, created] of this.seen) {
      if (created < this.lastCreated) this.seen.delete(id);
    }
    while (this.seen.size > MAX_SEEN) {
      this.seen.delete(this.seen.keys().next().value);
    }

    await this.save().catch((error) =>
      this.logger?.debug('Could not save the session sync state.', { error: error.message }),
    );
  }
}
