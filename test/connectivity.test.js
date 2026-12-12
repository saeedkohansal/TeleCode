import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramApiError } from '../src/errors.js';
import {
  isModelUnavailableError,
  openCodeFailureText,
  openCodeProviderErrorText,
  telegramAvailabilityMessage,
  telegramConnectionReason,
  telegramRetryAfterSeconds,
} from '../src/connectivity.js';

function networkError(description) {
  return new TelegramApiError('getUpdates', { code: 'NETWORK', description });
}

test('DNS failures are reported as a missing internet connection', () => {
  const error = networkError('fetch failed (ENOTFOUND)');
  assert.equal(telegramConnectionReason(error), 'no internet connection or DNS lookup failed');
  assert.match(telegramAvailabilityMessage(error), /Check your internet connection/);
});

test('refused and timed-out connections get specific reasons', () => {
  assert.equal(telegramConnectionReason(networkError('fetch failed (ECONNREFUSED)')), 'the connection was refused');
  assert.equal(telegramConnectionReason(networkError('request timed out')), 'the request timed out');
});

test('Telegram 5xx responses are temporary connection failures', () => {
  const error = new TelegramApiError('getMe', {
    code: 502,
    description: 'Bad Gateway',
    httpStatus: 502,
  });
  assert.match(telegramConnectionReason(error), /temporarily unavailable \(HTTP 502\)/);
  assert.match(telegramAvailabilityMessage(error), /Try again in a moment/);
});

test('rate limits and invalid tokens are not reported as connection failures', () => {
  const limited = new TelegramApiError('getMe', {
    code: 429,
    description: 'Too Many Requests',
    parameters: { retry_after: 12 },
    httpStatus: 429,
  });
  assert.equal(telegramConnectionReason(limited), null);
  assert.match(telegramAvailabilityMessage(limited), /Wait 12 seconds/);

  const unauthorized = new TelegramApiError('getMe', {
    code: 401,
    description: 'Unauthorized',
    httpStatus: 401,
  });
  assert.equal(telegramConnectionReason(unauthorized), null);
  assert.equal(telegramAvailabilityMessage(unauthorized), null);
});

test('rate limits expose the requested retry delay', () => {
  const limited = new TelegramApiError('getUpdates', {
    code: 429,
    description: 'Too Many Requests',
    parameters: { retry_after: 12.2 },
    httpStatus: 429,
  });
  assert.equal(telegramRetryAfterSeconds(limited), 13);
  assert.equal(
    telegramRetryAfterSeconds(
      new TelegramApiError('getUpdates', { code: 429, description: 'Too Many Requests' }),
    ),
    30,
  );
  assert.equal(telegramRetryAfterSeconds(networkError('fetch failed')), null);
  assert.equal(telegramRetryAfterSeconds(new Error('429')), null);
});

test('non-Telegram errors are left to their normal handlers', () => {
  assert.equal(telegramConnectionReason(new Error('fetch failed')), null);
  assert.equal(telegramAvailabilityMessage(new Error('boom')), null);
});

test('a missing OpenCode command gets an actionable message', () => {
  const text = openCodeFailureText({ error: Object.assign(new Error('spawn failed'), { code: 'ENOENT' }) });
  assert.match(text, /command was not found/);
  assert.match(text, /TELEGRAM_OPENCODE_CMD/);

  const windows = openCodeFailureText({
    stderr: 'The system cannot find the path specified.',
    exitCode: 1,
  });
  assert.match(windows, /command was not found/);
});

test('OpenCode connection failures get an actionable message', () => {
  const text = openCodeFailureText({ stderr: 'Error: connect ECONNREFUSED 127.0.0.1:4096' });
  assert.match(text, /could not connect to its local server or model provider/i);
});

test('ordinary OpenCode task failures keep the generic handler', () => {
  assert.equal(openCodeFailureText({ stderr: 'Syntax error in file.js' }), null);
  assert.equal(openCodeFailureText({ text: 'The docs mention connection refused.' }), null);
});

test('a missing model produces an actionable provider message', () => {
  const error = {
    type: 'provider.no-route',
    message: 'Model unavailable: opencode/missing',
    status: null,
    retryAfterMs: null,
  };
  assert.equal(isModelUnavailableError(error), true);
  assert.match(openCodeProviderErrorText(error), /use \/models/i);
});

test('provider rate limits keep the provider text and retry delay', () => {
  const error = {
    type: 'provider.free-limit',
    message: 'Free usage limit reached. Connect a provider to keep going.',
    status: 429,
    retryAfterMs: 41_759_000,
  };
  assert.equal(isModelUnavailableError(error), false);
  const text = openCodeProviderErrorText(error);
  assert.match(text, /Free usage limit reached/);
  assert.match(text, /about 12 hours/);
});

test('unknown provider errors are still shown with their type', () => {
  const text = openCodeProviderErrorText({
    type: 'provider.auth',
    message: 'Invalid API key',
    status: null,
    retryAfterMs: null,
  });
  assert.match(text, /provider\.auth/);
  assert.match(text, /Invalid API key/);
});
