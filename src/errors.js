export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export class TelegramApiError extends Error {
  constructor(method, { code, description, parameters, httpStatus } = {}) {
    super(`${method} failed (${code ?? 'unknown'}): ${description ?? 'unknown Telegram API error'}`);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.description = description;
    this.parameters = parameters ?? {};
    this.httpStatus = httpStatus;
  }
}

export class StateError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'StateError';
  }
}

export function isWebhookConflict(error) {
  return (
    error instanceof TelegramApiError &&
    (error.code === 409 || /webhook/i.test(error.description ?? ''))
  );
}
