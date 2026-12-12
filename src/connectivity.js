import { TelegramApiError } from './errors.js';

const NETWORK_REASONS = [
  [/ENOTFOUND|EAI_AGAIN|getaddrinfo/i, 'no internet connection or DNS lookup failed'],
  [/ECONNREFUSED/i, 'the connection was refused'],
  [/ECONNRESET|EPIPE|socket hang up/i, 'the connection was interrupted'],
  [/ENETUNREACH|EHOSTUNREACH|ENETDOWN/i, 'the network is unreachable'],
  [/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|timed ?out|timeout|aborted/i, 'the request timed out'],
  [/CERT_|UNABLE_TO_VERIFY|certificate/i, 'the secure connection failed'],
];

/**
 * Seconds Telegram asked us to wait after a 429, or null for other errors.
 */
export function telegramRetryAfterSeconds(error) {
  if (!(error instanceof TelegramApiError) || error.code !== 429) return null;
  const seconds = Number(error.parameters?.retry_after);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 30;
}

/**
 * Returns a short, human-readable reason for a Telegram connectivity failure,
 * or null when the error is not a connection problem.
 */
export function telegramConnectionReason(error) {
  if (!(error instanceof TelegramApiError)) return null;

  if (error.code === 'NETWORK') {
    const description = String(error.description ?? '');
    const match = NETWORK_REASONS.find(([pattern]) => pattern.test(description));
    return match ? match[1] : 'the Telegram API could not be reached';
  }

  if (Number.isInteger(error.httpStatus) && error.httpStatus >= 500) {
    return `temporarily unavailable (HTTP ${error.httpStatus})`;
  }

  return null;
}

/**
 * A complete setup-page message for connection and temporary API failures.
 * Returns null for permanent errors such as an invalid bot token.
 */
export function telegramAvailabilityMessage(error) {
  if (!(error instanceof TelegramApiError)) return null;

  if (Number.isInteger(error.httpStatus) && error.httpStatus >= 500) {
    return `Telegram is temporarily unavailable (HTTP ${error.httpStatus}). Try again in a moment.`;
  }

  const reason = telegramConnectionReason(error);
  if (reason) {
    return `Could not reach Telegram: ${reason}. Check your internet connection and try again.`;
  }

  if (error.code === 429) {
    const seconds = Number(error.parameters?.retry_after);
    return Number.isFinite(seconds) && seconds > 0
      ? `Telegram is rate-limiting requests. Wait ${Math.ceil(seconds)} seconds and try again.`
      : 'Telegram is rate-limiting requests. Try again shortly.';
  }

  return null;
}

/**
 * Turns an OpenCode spawn/exit failure into an actionable chat message.
 * Returns null for ordinary task failures, which use the existing handler.
 */
export function openCodeFailureText(result = {}) {
  if (result.error?.code === 'ENOENT') {
    return 'Could not start OpenCode: the command was not found. Install OpenCode or fix TELEGRAM_OPENCODE_CMD in .env.';
  }

  if (result.error) {
    const detail = result.error.message || String(result.error);
    return `Could not start OpenCode: ${detail}`;
  }

  const detail = String(result.stderr ?? '');
  if (
    /cannot find the path specified|cannot find the file specified|is not recognized as an internal or external command|command not found|spawn .* ENOENT/i.test(
      detail,
    )
  ) {
    return 'Could not start OpenCode: the command was not found. Install OpenCode or fix TELEGRAM_OPENCODE_CMD in .env.';
  }

  if (
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|failed to connect|unable to connect|connection refused|connection (?:lost|closed|reset|timed out)|server (?:is )?(?:not running|unavailable|offline)/i.test(
      detail,
    )
  ) {
    return 'OpenCode could not connect to its local server or model provider. Check your internet connection and that OpenCode is working, then try again.';
  }

  return null;
}

/** Human-readable wait for a provider-supplied retry delay. */
function describeWait(ms) {
  const minutes = Math.max(1, Math.ceil(Number(ms) / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

/** True when OpenCode rejected the request because the model does not exist. */
export function isModelUnavailableError(providerError) {
  if (!providerError) return false;
  const type = String(providerError.type ?? '');
  const message = String(providerError.message ?? '');
  return (
    type === 'provider.no-route' ||
    /model (?:is )?unavailable|unknown model|no such model|model .*not found|invalid model|model .*does not exist/i.test(
      message,
    )
  );
}

/**
 * Turns a structured OpenCode provider error into chat text. Provider errors
 * arrive as NDJSON events, not stderr, so this is the only place that can make
 * them actionable.
 */
export function openCodeProviderErrorText(providerError) {
  if (!providerError) return null;
  const message = String(providerError.message ?? '').trim() || 'OpenCode reported an error.';
  const type = String(providerError.type ?? '').trim();

  let text;
  if (isModelUnavailableError(providerError)) {
    text =
      'The selected model is not available in this OpenCode installation. Use /models to choose an available model, then send the message again.';
  } else if (
    providerError.status === 429 ||
    /usage limit|rate limit|quota|too many requests/i.test(message)
  ) {
    text = message;
  } else {
    text = `OpenCode error${type ? ` (${type})` : ''}: ${message}`;
  }

  if (Number(providerError.retryAfterMs) > 0) {
    text += `\n\nTry again in about ${describeWait(providerError.retryAfterMs)}.`;
  }
  return text;
}
