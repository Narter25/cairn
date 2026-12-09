// A very small Telegram Bot API client: one POST per call, JSON in and out, no dependencies.
// Only what the payment bot needs is used (docs/BILLING.md).
import { cfg, redact } from '../config.js';

export class TelegramError extends Error {
  constructor(method, status, description, body = {}) {
    super(redact(`Telegram ${method}: ${description || status || 'failed'}`));    // the bot token is part of the URL: never let it into a message
    this.name = 'TelegramError';
    this.method = method;
    this.status = status;
    this.description = description || '';
    this.retryAfter = body?.parameters?.retry_after || 0;
  }
}

/** Payments are on only when the token, the bot name and the webhook secret are all set. */
export const botConfigured = () => Boolean(cfg.telegram.token && cfg.telegram.username && cfg.telegram.webhookSecret);

const apiBase = () => (cfg.testing.telegramBase || 'https://api.telegram.org').replace(/\/+$/, '');

/** tg('sendMessage', { chat_id, text }) → the `result` of the reply. Throws TelegramError. */
export async function tg(method, params = {}, { timeoutMs = 10_000 } = {}) {
  if (!cfg.telegram.token) throw new TelegramError(method, 0, 'the bot token is not set');
  let res;
  try {
    res = await fetch(`${apiBase()}/bot${cfg.telegram.token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    throw new TelegramError(method, 0, `network error (${e.cause?.code || e.name || 'unknown'})`);
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !body?.ok) throw new TelegramError(method, res.status, body?.description || res.statusText, body || {});
  return body.result;
}

/** Fire and forget: a message to a person must never make a payment fail. */
export async function tgQuiet(method, params, opts) {
  try { return await tg(method, params, opts); } catch (e) { console.warn(`[bot] ${e.message}`); return null; }
}

/** HTML-escape text that goes into a message sent with parse_mode HTML. */
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
