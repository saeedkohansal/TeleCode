import fs from 'node:fs/promises';
import path from 'node:path';
import { TelegramApiError } from './errors.js';
import { telegramConnectionReason } from './connectivity.js';
import { telegramEntities } from './format.js';

function describeFetchError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return 'request timed out';
  }
  const cause = error?.cause?.code || error?.cause?.message;
  const message = error?.message || 'network request failed';
  return cause && !message.includes(cause) ? `${message} (${cause})` : message;
}

/** True when Telegram rejected our HTML entities, so a plain retry is safe. */
function isParseError(error) {
  return (
    error instanceof TelegramApiError &&
    (error.code === 400 || error.httpStatus === 400) &&
    /entit|parse|unsupported start tag|can't find end tag/i.test(error.description ?? '')
  );
}

async function responseJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { ok: false, description: text.slice(0, 500) || 'Non-JSON Telegram response' };
  }
}

export class TelegramClient {
  constructor({ token, apiBase, timeoutMs = 20_000 }) {
    if (!token) throw new Error('TelegramClient requires a bot token.');
    this.token = token;
    this.apiBase = apiBase.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async call(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    const url = `${this.apiBase}/bot${this.token}/${method}`;
    let response;

    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new TelegramApiError(method, {
        code: 'NETWORK',
        description: describeFetchError(error),
      });
    }

    let data;
    try {
      data = await responseJson(response);
    } catch (error) {
      throw new TelegramApiError(method, {
        code: 'NETWORK',
        description: describeFetchError(error),
      });
    }
    if (!response.ok || data.ok !== true) {
      throw new TelegramApiError(method, {
        code: data.error_code ?? response.status,
        description: data.description ?? response.statusText,
        parameters: data.parameters,
        httpStatus: response.status,
      });
    }

    return data.result;
  }

  async getMe() {
    return this.call('getMe');
  }

  async getWebhookInfo() {
    return this.call('getWebhookInfo');
  }

  async deleteWebhook({ dropPendingUpdates = false } = {}) {
    return this.call('deleteWebhook', { drop_pending_updates: dropPendingUpdates });
  }

  async getUpdates({ offset, limit = 100, timeout = 0, allowedUpdates } = {}) {
    const params = { limit, timeout };
    if (Number.isInteger(offset)) params.offset = offset;
    if (allowedUpdates) params.allowed_updates = allowedUpdates;
    return this.call('getUpdates', params, { timeoutMs: 25_000 });
  }

  async sendMessage({
    chatId,
    text,
    replyMarkup = null,
    boldHeading = true,
    parseMode = null,
    fallbackText = null,
  }) {
    const params = {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
    };
    if (parseMode) {
      params.parse_mode = parseMode;
    } else {
      const entities = telegramEntities(text, { boldHeading });
      if (entities) params.entities = entities;
    }
    if (replyMarkup !== null && replyMarkup !== undefined) {
      params.reply_markup = replyMarkup;
    }
    try {
      return await this.call('sendMessage', params);
    } catch (error) {
      // A model answer must never be lost because its markup was unusual.
      if (parseMode && isParseError(error)) {
        const plain = {
          chat_id: chatId,
          text: String(fallbackText ?? text),
          link_preview_options: { is_disabled: true },
        };
        if (replyMarkup !== null && replyMarkup !== undefined) {
          plain.reply_markup = replyMarkup;
        }
        return this.call('sendMessage', plain);
      }
      throw error;
    }
  }

  async editMessageText({
    chatId,
    messageId,
    text,
    replyMarkup = null,
    boldHeading = true,
    parseMode = null,
    fallbackText = null,
  }) {
    try {
      const params = {
        chat_id: chatId,
        message_id: messageId,
        text,
        link_preview_options: { is_disabled: true },
      };
      if (parseMode) {
        params.parse_mode = parseMode;
      } else {
        const entities = telegramEntities(text, { boldHeading });
        if (entities) params.entities = entities;
      }
      if (replyMarkup !== null && replyMarkup !== undefined) {
        params.reply_markup = replyMarkup;
      }
      try {
        return await this.call('editMessageText', params);
      } catch (error) {
        if (parseMode && isParseError(error)) {
          const plain = {
            chat_id: chatId,
            message_id: messageId,
            text: String(fallbackText ?? text),
            link_preview_options: { is_disabled: true },
          };
          if (replyMarkup !== null && replyMarkup !== undefined) {
            plain.reply_markup = replyMarkup;
          }
          return await this.call('editMessageText', plain);
        }
        throw error;
      }
    } catch (error) {
      // Telegram rejects identical edits and edits of old messages. Progress
      // updates are cosmetic, so never fail a task because of them.
      if (error instanceof TelegramApiError && /message is not modified/i.test(error.description ?? '')) {
        return null;
      }
      throw error;
    }
  }

  async getFile(fileId) {
    return this.call('getFile', { file_id: fileId });
  }

  /**
   * Register the command list Telegram shows when the user types "/".
   * A chat scope keeps the menu limited to the authorized chat.
   */
  async setMyCommands(commands, { chatId = null } = {}) {
    const params = { commands };
    if (chatId !== null && chatId !== undefined) {
      params.scope = { type: 'chat', chat_id: chatId };
    }
    return this.call('setMyCommands', params);
  }

  async getMyCommands({ chatId = null } = {}) {
    const params = {};
    if (chatId !== null && chatId !== undefined) {
      params.scope = { type: 'chat', chat_id: chatId };
    }
    return this.call('getMyCommands', params);
  }

  /**
   * Sets the chat menu button. Telegram's commands button has no label field,
   * so it always shows the client-localized "Menu" text; only a web_app
   * button accepts custom text, and it needs an HTTPS URL.
   */
  async setMenuButton(menuButton) {
    return this.call('setChatMenuButton', { menu_button: menuButton });
  }

  /**
   * Download a file returned by getFile to a local path, atomically. The body
   * is streamed to disk so a large or misreported file cannot exhaust memory,
   * and `maxBytes` aborts the transfer as soon as the limit is crossed.
   */
  async downloadFile(filePath, destination, { maxBytes = null } = {}) {
    const url = `${this.apiBase}/file/bot${this.token}/${filePath}`;
    let response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    } catch (error) {
      throw new TelegramApiError('downloadFile', {
        code: 'NETWORK',
        description: describeFetchError(error),
      });
    }
    if (!response.ok) {
      throw new TelegramApiError('downloadFile', {
        code: response.status,
        description: response.statusText || 'download failed',
        httpStatus: response.status,
      });
    }

    const tooLarge = () =>
      new TelegramApiError('downloadFile', {
        code: 'TOO_LARGE',
        description: 'file is larger than the configured upload limit',
      });

    const declared = Number(response.headers.get('content-length'));
    if (maxBytes != null && Number.isFinite(declared) && declared > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // Nothing else to release.
      }
      throw tooLarge();
    }

    await fs.mkdir(path.dirname(destination), { recursive: true });
    const temporary = `${destination}.${process.pid}.tmp`;
    const handle = await fs.open(temporary, 'w');
    let size = 0;
    try {
      if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
          let chunk;
          try {
            chunk = await reader.read();
          } catch (error) {
            throw new TelegramApiError('downloadFile', {
              code: 'NETWORK',
              description: describeFetchError(error),
            });
          }
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (maxBytes != null && size > maxBytes) {
            try {
              await reader.cancel();
            } catch {
              // The stream is already failing; the limit error is what matters.
            }
            throw tooLarge();
          }
          await handle.write(chunk.value);
        }
      } else {
        const buffer = Buffer.from(await response.arrayBuffer());
        size = buffer.length;
        if (maxBytes != null && size > maxBytes) throw tooLarge();
        await handle.write(buffer);
      }
    } catch (error) {
      await handle.close().catch(() => {});
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    await handle.close();

    try {
      await fs.rename(temporary, destination);
    } catch (error) {
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      await fs.rm(destination, { force: true });
      await fs.rename(temporary, destination);
    }
    return { path: destination, size };
  }

  async sendDocument({ chatId, filePath, fileName, caption }) {
    const data = await fs.readFile(filePath);
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('document', new Blob([data]), fileName || path.basename(filePath));
    if (caption) form.set('caption', String(caption).slice(0, 1024));

    let response;
    try {
      response = await fetch(`${this.apiBase}/bot${this.token}/sendDocument`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new TelegramApiError('sendDocument', {
        code: 'NETWORK',
        description: describeFetchError(error),
      });
    }

    let result;
    try {
      result = await responseJson(response);
    } catch (error) {
      throw new TelegramApiError('sendDocument', {
        code: 'NETWORK',
        description: describeFetchError(error),
      });
    }
    if (!response.ok || result.ok !== true) {
      throw new TelegramApiError('sendDocument', {
        code: result.error_code ?? response.status,
        description: result.description ?? response.statusText,
        parameters: result.parameters,
        httpStatus: response.status,
      });
    }
    return result.result;
  }

  async answerCallbackQuery(callbackQueryId, text) {
    return this.call('answerCallbackQuery', { callback_query_id: callbackQueryId, text }).catch(
      () => null,
    );
  }

  /** Pin a message in the chat (used for the always-visible TeleCode status). */
  async pinChatMessage({ chatId, messageId, disableNotification = true }) {
    return this.call('pinChatMessage', {
      chat_id: chatId,
      message_id: messageId,
      disable_notification: disableNotification,
    });
  }

  async unpinChatMessage({ chatId, messageId }) {
    return this.call('unpinChatMessage', { chat_id: chatId, message_id: messageId });
  }
}

/**
 * Telegram allows either a webhook or getUpdates, never both. The bridge only
 * polls locally, so an inherited webhook is removed before the first poll.
 */
export async function ensureWebhookCleared(api, logger) {
  try {
    const info = await api.getWebhookInfo();
    if (!info?.url) return { cleared: false, previous_url: null };
    await api.deleteWebhook();
    logger?.info('Cleared active Telegram webhook for local polling.', {
      previous_url: info.url,
    });
    return { cleared: true, previous_url: info.url };
  } catch (error) {
    const reason = telegramConnectionReason(error);
    logger?.warn(
      reason
        ? 'Telegram is unreachable; skipped webhook cleanup.'
        : 'Could not verify or clear the Telegram webhook.',
      reason ? undefined : { error: error.message },
    );
    return { cleared: false, previous_url: null, error: reason || error.message };
  }
}
