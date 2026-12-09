// Paid plans. Who may use Topaz and Sapphire, how a Telegram Stars payment turns into access, and the ledger that keeps it honest.
//
//  * An ORDER is made by the signed-in person in the app ("Waypoint, yearly"). Its random id travels to the bot in the deep link
//    and comes back in the invoice payload, so a payment can only ever land on the account that asked for it.
//  * A CHARGE is one payment, identified by Telegram's own charge id. The ledger remembers every charge id: the same payment
//    arriving twice (a retried webhook, a "check payment" tap, the catch-up at start-up) is credited exactly once.
//  * ACCESS is one expiry time per model family (topaz, sapphire). A new purchase is added after the time already paid for,
//    so renewing early never loses a day.
//
// With the bot not configured nothing here is active and every model stays free (see enabled()).
import path from 'node:path';
import { cfg, plansConfig } from '../config.js';
import { openDoc, rid } from './store.js';
import * as auth from './auth.js';
import * as limits from './limits.js';
import { HttpError, bad } from './http.js';
import { botConfigured, tg, tgQuiet } from './telegram.js';

const DAY = 86_400_000;
const doc = openDoc(path.join(cfg.dataDir, 'billing.json'), { orders: {}, charges: {}, subs: {}, tg: {} });
for (const k of ['orders', 'charges', 'subs', 'tg', 'meta']) doc.data[k] ||= {};
const D = doc.data;

export const enabled = () => botConfigured();
export const CURRENCY = 'XTR';
export const plans = (plansConfig.plans || []).filter(p => p?.id && Array.isArray(p.unlocks) && p.prices && Number(p.prices.month) > 0 && Number(p.prices.year) > 0);
export const PERIODS = ['month', 'year'];
const daysOf = (period) => Number(plansConfig.days?.[period]) || (period === 'year' ? 365 : 30);
const graceMs = () => Math.max(0, Number(plansConfig.graceHours) || 0) * 3_600_000;
export const planById = (id) => plans.find(p => p.id === id) || null;
export const paidFamilies = () => [...new Set(plans.flatMap(p => p.unlocks))];
/** The cheapest plan that unlocks a family: what the app suggests when a locked model is picked. */
export const cheapestPlanFor = (family) => plans.filter(p => p.unlocks.includes(family)).sort((a, b) => a.prices.month - b.prices.month)[0] || null;

// ───────────── what a person may use ─────────────
export const accessUntil = (uid, family) => D.subs[uid]?.until?.[family] || 0;

export function hasAccess(user, family) {
  if (!enabled() || !paidFamilies().includes(family)) return true;
  if (user.role === 'owner') return true;                              // the person who runs the server never pays for it
  const s = D.subs[user.id];
  const grace = s?.auto ? graceMs() : 0;                               // a renewal that is a few hours late must not lock a subscriber out
  return (s?.until?.[family] || 0) + grace > Date.now();
}

/** Throws 402 plan_required for a model the account has not paid for. Called before a message is accepted. */
export function assertModelAccess(user, modelId) {
  const m = limits.modelById(limits.resolveModelId(modelId));
  const family = m?.family || m?.id;
  if (!m || hasAccess(user, family)) return;
  const plan = cheapestPlanFor(family);
  throw new HttpError(402, 'plan_required', `${limits.displayName(m)} is part of a paid plan`, { model: m.id, family, plan: plan?.id || null });
}

/** What the browser needs to know about plans and about this account. */
export function publicState(user) {
  if (!enabled()) return { enabled: false };
  const s = D.subs[user.id] || null;
  const active = {};
  const locked = {};
  for (const f of paidFamilies()) {
    active[f] = user.role === 'owner' ? 'owner' : (hasAccess(user, f) ? accessUntil(user.id, f) : 0);
    locked[f] = !hasAccess(user, f);
  }
  return {
    enabled: true, bot: cfg.telegram.username, currency: CURRENCY, owner: user.role === 'owner',
    plans: plans.map(p => ({ id: p.id, name: p.name, unlocks: p.unlocks, tagline: p.tagline, prices: p.prices, days: { month: daysOf('month'), year: daysOf('year') } })),
    families: paidFamilies(), active, locked,
    sub: s ? { plan: s.plan, auto: !!s.auto, until: Math.max(0, ...Object.values(s.until || {})) } : null,
    recurring: cfg.telegram.recurring
  };
}

// ───────────── orders ─────────────
export function startLink(order) { return `https://t.me/${cfg.telegram.username}?start=o_${order.id}`; }
export const getOrder = (id) => D.orders[id] || null;

export function createOrder(user, planId, period) {
  if (!enabled()) throw new HttpError(503, 'billing_off', 'Paid plans are not set up on this server');
  const plan = planById(planId);
  if (!plan || !PERIODS.includes(period)) throw bad('bad_plan', 'Choose a plan and a period');
  const t = Date.now();
  // the same request again within an hour gives the same order: a double tap must not litter the ledger
  const same = Object.values(D.orders).find(o => o.uid === user.id && o.plan === plan.id && o.period === period && o.status === 'new' && t - o.created < 3_600_000 && o.amount === plan.prices[period]);
  if (same) return same;
  const order = {
    id: rid(12), uid: user.id, plan: plan.id, period, amount: plan.prices[period], days: daysOf(period),
    recurring: period === 'month' && cfg.telegram.recurring, created: t, status: 'new', paid: 0
  };
  D.orders[order.id] = order;
  pruneOrders(t);
  doc.save();
  return order;
}

/** Unpaid orders are forgotten after a week; paid ones stay (they carry recurring renewals). */
function pruneOrders(t) {
  for (const [id, o] of Object.entries(D.orders)) if (o.status === 'new' && t - o.created > 7 * DAY) delete D.orders[id];
}

/** Why an order cannot be paid right now, or null when it can. */
export function orderProblem(order, amount) {
  if (!order) return 'This payment link is not valid. Open Cairn and start the payment again.';
  if (!auth.getUser(order.uid)) return 'This Cairn account no longer exists.';
  if (order.status === 'new' && Date.now() - order.created > DAY) return 'This payment link has expired. Open Cairn and start the payment again.';
  if (order.status === 'paid' && !order.recurring) return 'This order has already been paid. To add more time, start a new payment in Cairn.';
  if (amount != null && Number(amount) !== order.amount) return 'The price changed. Open Cairn and start the payment again.';
  return null;
}

// ───────────── crediting a payment ─────────────
export const chargeOf = (id) => D.charges[id] || null;
export const subOf = (uid) => D.subs[uid] || null;
export const accountOfTelegram = (tgId) => auth.getUser(D.tg[String(tgId)]);

/**
 * Turn one payment into access. Safe to call any number of times for the same charge.
 * Returns { status: 'credited' | 'duplicate' | 'unmatched', reason?, order?, plan?, until?, user? }.
 * An 'unmatched' payment (unknown order, wrong amount, deleted account) is written to the ledger as such and never retried:
 * the owner is told, and /refund in the bot gives the money back.
 */
export async function credit({ chargeId, orderId, amount, currency, tgUserId, recurring = false, first = false, expiration = 0 }) {
  if (!chargeId) throw new Error('a payment without a charge id cannot be recorded');
  if (D.charges[chargeId]) return { status: 'duplicate', charge: D.charges[chargeId] };
  const t = Date.now();
  const order = D.orders[orderId] || null;
  const user = order ? auth.getUser(order.uid) : null;
  const plan = order ? planById(order.plan) : null;
  let reason = '';
  if (!order) reason = 'unknown order';
  else if (!user) reason = 'the account was deleted';
  else if (!plan) reason = 'the plan no longer exists';
  else if (currency !== CURRENCY || Number(amount) !== order.amount) reason = `amount ${amount} ${currency} does not match the order (${order.amount} ${CURRENCY})`;
  if (reason) {
    D.charges[chargeId] = { id: chargeId, order: orderId || null, uid: order?.uid || null, tg: tgUserId || null, amount: Number(amount) || 0, at: t, credited: false, reason };
    doc.save(0); await doc.flush();
    return { status: 'unmatched', chargeId, reason, order };
  }

  const days = order.days;
  const s = (D.subs[user.id] ||= { until: {}, plan: plan.id, auto: false, tg: null, updated: t });
  for (const family of plan.unlocks) {
    const base = Math.max(t, s.until[family] || 0);                    // after the time already paid for, never over it
    let next = base + days * DAY;
    if (recurring && expiration) next = Math.max(next, Number(expiration) * 1000);   // Telegram's own date for a subscription, when it is later
    s.until[family] = next;
  }
  s.plan = plan.id;
  if (recurring) s.auto = true;                                          // a yearly top-up does not switch an existing monthly subscription off
  s.tg = tgUserId || s.tg;
  s.updated = t;
  if (tgUserId) D.tg[String(tgUserId)] = user.id;
  order.status = 'paid'; order.paid = (order.paid || 0) + 1; order.paidAt = t; order.tg = tgUserId || order.tg || null;
  D.charges[chargeId] = { id: chargeId, order: order.id, uid: user.id, tg: tgUserId || null, amount: order.amount, at: t, days, plan: plan.id, period: order.period, recurring: !!recurring, first: !!first, credited: true };
  doc.save(0);
  await doc.flush();                                                    // the answer to Telegram ("received") is only given once this is on disk
  const until = Math.max(...plan.unlocks.map(f => s.until[f]));
  return { status: 'credited', chargeId, order, plan, user, until, renewal: !!recurring && !first };
}

/** Take a credited payment back (a refund): the days it gave are removed from the families it unlocked. */
export async function revoke(chargeId) {
  const c = D.charges[chargeId];
  if (!c) return { status: 'unknown' };
  if (c.refunded) return { status: 'duplicate' };
  c.refunded = Date.now();
  const s = c.uid ? D.subs[c.uid] : null;
  const plan = planById(c.plan);
  if (c.credited && s && plan) {
    const t = Date.now();
    for (const f of plan.unlocks) {
      const left = (s.until[f] || 0) - c.days * DAY;
      s.until[f] = left > t ? left : 0;                                  // nothing left of it (or less than nothing): the access simply ends
    }
    if (c.recurring) s.auto = false;
    s.updated = Date.now();
  }
  doc.save(0); await doc.flush();
  return { status: 'revoked', charge: c, user: c.uid ? auth.getUser(c.uid) : null };
}

/** The owner gives time by hand (support, a gift, a payment that went wrong). */
export async function grant(user, planId, days) {
  const plan = planById(planId);
  if (!plan || !(days > 0) || days > 3660) throw bad('bad_grant', 'Plan and days are needed (1 to 3660)');
  const t = Date.now();
  const s = (D.subs[user.id] ||= { until: {}, plan: plan.id, auto: false, tg: null, updated: t });
  for (const f of plan.unlocks) s.until[f] = Math.max(t, s.until[f] || 0) + days * DAY;
  s.plan = plan.id; s.updated = t;
  doc.save(0); await doc.flush();
  return { until: Math.max(...plan.unlocks.map(f => s.until[f])), plan };
}

// ───────────── catching up with Telegram ─────────────
let reconciling = null;
/** Catch-up at start-up. A sleeping host wakes the process often, so Telegram is asked at most once in a while. */
export async function reconcileIfStale(minAgeMs = 10 * 60_000) {
  if (!enabled() || Date.now() - (D.meta?.lastReconcile || 0) < minAgeMs) return { credited: 0, seen: 0, skipped: true };
  const r = await reconcile();
  (D.meta ||= {}).lastReconcile = Date.now();
  doc.save();
  return r;
}
/**
 * Read the bot's recent Stars transactions and credit any payment the webhook missed (the server was asleep or down, a request
 * was lost). Idempotent: payments already in the ledger are skipped. Returns { credited, seen }.
 */
export function reconcile() {
  if (!enabled()) return Promise.resolve({ credited: 0, seen: 0 });
  if (reconciling) return reconciling;                                  // taps on "check payment" share one call to Telegram
  reconciling = (async () => {
    const res = await tg('getStarTransactions', { offset: 0, limit: 100 });
    const list = Array.isArray(res?.transactions) ? res.transactions : [];
    const refunded = new Set(list.filter(x => x?.receiver?.type === 'user').map(x => x.id));       // a refund repeats the id of the payment it undoes
    const out = [];
    let credited = 0;
    for (const x of list) {
      const src = x?.source;
      if (!x?.id || src?.type !== 'user' || !src.invoice_payload) continue;
      if (src.transaction_type && src.transaction_type !== 'invoice_payment') continue;
      if (refunded.has(x.id) || D.charges[x.id]) continue;
      const order = D.orders[src.invoice_payload];
      if (!order) continue;                                               // not ours (or an order from before this ledger existed)
      const r = await credit({ chargeId: x.id, orderId: order.id, amount: x.amount, currency: CURRENCY, tgUserId: src.user?.id, recurring: Number(src.subscription_period) > 0, first: false });
      if (r.status === 'credited') { credited++; out.push(r); }
    }
    return { credited, seen: list.length, results: out };
  })().finally(() => { reconciling = null; });
  return reconciling;
}

// ───────────── account removal and a quick look for the owner ─────────────
/** An account is deleted: its plan goes with it, a Telegram subscription still running is cancelled so nobody is charged for nothing. */
export async function dropUser(uid) {
  const s = D.subs[uid];
  const recurring = Object.values(D.charges).filter(c => c.uid === uid && c.recurring && !c.refunded);
  if (s?.tg && recurring.length) {
    const first = recurring.find(c => c.first) || recurring[0];
    await tgQuiet('editUserStarSubscription', { user_id: Number(s.tg), telegram_payment_charge_id: first.id, is_canceled: true });
  }
  delete D.subs[uid];
  for (const [id, o] of Object.entries(D.orders)) if (o.uid === uid) delete D.orders[id];
  for (const c of Object.values(D.charges)) if (c.uid === uid) c.uid = null;     // keep the receipts, drop the link to a person
  for (const [k, v] of Object.entries(D.tg)) if (v === uid) delete D.tg[k];
  doc.save(0);
  await doc.flush();
}

export function describe(user) {
  const s = D.subs[user.id];
  const charges = Object.values(D.charges).filter(c => c.uid === user.id).sort((a, b) => b.at - a.at).slice(0, 5);
  return { sub: s || null, charges };
}

export function stats() {
  const t = Date.now();
  const subs = Object.entries(D.subs);
  const live = subs.filter(([uid, s]) => Object.values(s.until || {}).some(u => u > t));
  const paid = Object.values(D.charges).filter(c => c.credited && !c.refunded);
  return { subscribers: live.length, charges: paid.length, stars: paid.reduce((n, c) => n + c.amount, 0), recurring: live.filter(([, s]) => s.auto).length };
}

export const fmtDate = (ms) => new Date(ms).toISOString().slice(0, 10);
export const flushBilling = () => doc.flush();
