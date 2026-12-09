// Paid plans: what the app shows and does (/api/billing/*) and the one door Telegram knocks on (/api/telegram/webhook).
import crypto from 'node:crypto';
import { cfg, redact } from '../config.js';
import * as billing from '../lib/billing.js';
import * as bot from '../lib/bot.js';
import { json, readJson, notFound, HttpError, rateLimitOrThrow } from '../lib/http.js';

const same = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const orderView = (o) => ({ id: o.id, plan: o.plan, period: o.period, amount: o.amount, days: o.days, recurring: o.recurring, status: o.status, createdAt: o.created, paidAt: o.paidAt || null });

export function register(R) {
  // the person's own view: plans, prices and what is unlocked
  R.get('/api/billing', (req, res, c) => json(res, 200, billing.publicState(c.user)));

  // "Pay with Telegram Stars": makes an order and returns the link that opens it in the bot
  R.post('/api/billing/orders', async (req, res, c) => {
    rateLimitOrThrow(`order:${c.user.id}`, 20, 3600_000, 'Too many payment attempts. Try again later.');
    const b = await readJson(req, 2_000);
    const order = billing.createOrder(c.user, String(b.plan || ''), String(b.period || ''));
    json(res, 201, { order: orderView(order), url: billing.startLink(order) });
  });

  // the app polls this while the person pays in Telegram
  R.get('/api/billing/orders/:id', (req, res, c) => {
    const o = billing.getOrder(c.params.id);
    if (!o || o.uid !== c.user.id) throw notFound('No such order');
    json(res, 200, { order: orderView(o), billing: billing.publicState(c.user) });
  });

  // "I paid, nothing happened": ask Telegram for the recent payments and credit any the webhook missed
  R.post('/api/billing/check', async (req, res, c) => {
    rateLimitOrThrow(`bcheck:${c.user.id}`, 8, 60_000, 'Slow down a little, then check again.');
    if (!billing.enabled()) throw new HttpError(503, 'billing_off', 'Paid plans are not set up on this server');
    let found = { credited: 0, seen: 0 };
    try {
      found = await billing.reconcile();
      for (const r of found.results || []) bot.announce(r, r.order?.tg, r.chargeId).catch(() => {});     // the receipt message is best effort
    } catch (e) {
      console.warn(`[billing] check failed: ${redact(e.message)}`);
      throw new HttpError(502, 'telegram_unreachable', 'Could not reach Telegram just now. Try again in a minute.');
    }
    json(res, 200, { credited: found.credited, billing: billing.publicState(c.user) });
  });

  // ── Telegram → us ──
  R.post('/api/telegram/webhook', async (req, res) => {
    if (!billing.enabled()) throw notFound('Not found');
    if (!same(req.headers['x-telegram-bot-api-secret-token'] || '', cfg.telegram.webhookSecret)) throw new HttpError(401, 'unauthorized', 'Unauthorized');
    const update = await readJson(req, 262_144);
    let reply = null;
    try {
      reply = await Promise.race([bot.handleUpdate(update), new Promise((_, rej) => setTimeout(() => rej(new Error('the update took too long')), 9_000).unref())]);
    } catch (e) {
      if (e instanceof bot.RetryUpdate) throw new HttpError(500, 'retry', 'Try again');   // a payment that could not be written down: Telegram will send it again
      console.error(`[bot] ${redact(e.stack || e.message)}`);
    }
    // 200 for everything else, so Telegram never repeats an update that cannot be helped by repeating it
    json(res, 200, reply || { ok: true });
  }, { auth: 'none', csrf: false });
}
