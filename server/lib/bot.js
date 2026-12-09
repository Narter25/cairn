// The payment bot. Telegram calls the webhook (routes/billing.js) with one update at a time; handleUpdate() does the work.
//
// Everything a person reads here is English on purpose: the invoice, the receipts and the terms are shown by Telegram itself.
// The one thing that must be fast is the pre-checkout answer (Telegram gives ten seconds). It is therefore returned in the
// webhook response itself: no outgoing call, nothing that can hang.
import { cfg } from '../config.js';
import * as auth from './auth.js';
import * as billing from './billing.js';
import * as runs from './runs.js';
import { tg, tgQuiet, esc } from './telegram.js';

const STAR = '⭐';
const html = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
const say = (chat_id, text, extra = {}) => tgQuiet('sendMessage', { chat_id, text, ...html, ...extra });
const isAdmin = (id) => Boolean(cfg.telegram.adminId) && String(id) === cfg.telegram.adminId;
const tell = (text) => (cfg.telegram.adminId ? say(cfg.telegram.adminId, text) : null);
const maskName = (n) => `${esc(String(n).slice(0, 2))}•••`;
const unlocksText = (plan) => plan.unlocks.map(f => f[0].toUpperCase() + f.slice(1)).join(' and ');
const days = (order) => `${order.days} days`;

/** Something went wrong in a way that should be retried by Telegram (a payment that could not be recorded). */
export class RetryUpdate extends Error {}

// ───────────── texts ─────────────
const HOW_TO_PAY = 'Open <b>Cairn → Settings → Plan</b>, choose a plan and tap <i>Pay with Telegram Stars</i>. You will land back here with your order ready.';
const COMMANDS = '/plans — plans and prices\n/status — your current plan\n/terms — terms of service\n/privacy — privacy\n/paysupport — help with a payment or a refund';
const WELCOME = `<b>Cairn Pay</b>\nPlans for Cairn, paid in Telegram Stars ${STAR}\n\n${HOW_TO_PAY}\n\n${COMMANDS}`;
const TERMS = [
  '<b>Terms of service</b>',
  '1. You buy time-limited access to the Cairn models named in the plan (a digital service). Prices are in Telegram Stars.',
  '2. Access starts when Telegram confirms the payment and is added after any time you already have.',
  '3. Monthly plans renew every 30 days until you cancel them in Telegram (Settings → My Stars → Subscriptions). After cancelling, access stays until the end of the paid period. Yearly plans are one payment for 365 days and do not renew by themselves.',
  '4. The models run on third-party engines and have a message limit per time window. Availability and the quality of answers cannot be guaranteed.',
  '5. Refunds: if the service was not delivered, or you paid by mistake and have not used it, send /paysupport within 7 days with a short description. A refund goes back to your Stars balance.',
  '6. Do not share or resell your access. Access may be ended for abuse; unused paid time is then refunded.',
  '7. Plans and prices may change. A change never touches time that is already paid for.',
  'Payments are processed by Telegram. By paying you confirm that you have read and accept these terms.'
].join('\n\n');
const PRIVACY = '<b>Privacy</b>\nThis bot keeps your Telegram numeric ID, the Cairn account you pay for and the receipt ids of your payments, and nothing else about you. It never sees your Cairn conversations. Payment details are handled by Telegram. Deleting your Cairn account (Settings → Account) removes this link and cancels a running subscription.';
const PAYSUPPORT = `<b>Payment help</b>\nDescribe the problem in one message, for example:\n<code>/paysupport I paid but my plan is not active</code>\nInclude the receipt id from the confirmation message if you have it. Your message goes to the person who runs this service. Telegram support cannot help with purchases made in this bot.`;

function plansText() {
  const lines = billing.plans.map(p => `<b>${esc(p.name)}</b> — ${esc(p.tagline?.en || unlocksText(p))}\n${STAR}${p.prices.month} for 30 days (renews every 30 days until cancelled)\n${STAR}${p.prices.year} for 365 days (one payment)`);
  return `<b>Plans</b>\n\n${lines.join('\n\n')}\n\nTime you already have is kept when you renew or upgrade. ${HOW_TO_PAY}`;
}

function orderText(order) {
  const plan = billing.planById(order.plan);
  const user = auth.getUser(order.uid);
  const how = order.recurring
    ? `${STAR}${order.amount} for ${days(order)}, renewed automatically every 30 days until you cancel in Telegram (Settings → My Stars → Subscriptions).`
    : `${STAR}${order.amount} for ${days(order)}: one payment, no automatic renewal.`;
  return `<b>Cairn · ${esc(plan.name)}</b>\nAccount: ${user ? maskName(user.username) : '—'}\nUnlocks: ${esc(unlocksText(plan))}\n\n${how}\nTime you already have is kept.\n\nBy continuing you accept the /terms.`;
}

function statusText(user) {
  const t = Date.now();
  const s = billing.subOf(user.id);
  const live = billing.paidFamilies().filter(f => billing.accessUntil(user.id, f) > t);
  if (!s || !live.length) return `<b>Your plan</b>\nAccount: ${maskName(user.username)}\nNo active plan. ${HOW_TO_PAY}`;
  const lines = live.map(f => `${f[0].toUpperCase() + f.slice(1)} until <b>${billing.fmtDate(billing.accessUntil(user.id, f))}</b> (UTC)`);
  const auto = s.auto ? '\nA monthly subscription renews automatically; cancel it in Telegram (Settings → My Stars → Subscriptions).' : '';
  return `<b>Your plan</b>\nAccount: ${maskName(user.username)}\n${lines.join('\n')}${auto}`;
}

// ───────────── per-person flood guard ─────────────
const seen = new Map();
function flooded(id) {
  const t = Date.now();
  const a = (seen.get(id) || []).filter(x => t - x < 60_000);
  a.push(t);
  seen.set(id, a);
  if (seen.size > 5000) for (const [k, v] of seen) if (!v.length || t - v.at(-1) > 60_000) seen.delete(k);
  return a.length > 25;
}

// ───────────── the update router ─────────────
/** Returns what to put in the webhook response (a Bot API call to perform, or nothing). Throws RetryUpdate for payments that must be re-delivered. */
export async function handleUpdate(u) {
  if (u?.pre_checkout_query) return preCheckout(u.pre_checkout_query);
  if (u?.callback_query) { await onCallback(u.callback_query); return null; }
  const msg = u?.message;
  if (!msg) return null;
  if (msg.successful_payment) { await onPayment(msg); return null; }
  if (msg.refunded_payment) { await onRefund(msg); return null; }
  if (msg.chat?.type !== 'private' || !msg.from || msg.from.is_bot) return null;
  if (flooded(msg.from.id)) return null;
  if (typeof msg.text === 'string') await onText(msg);
  return null;
}

/** Answered inside the webhook response. A payment is only allowed for an order that exists, is open and has the price it was made with. */
function preCheckout(q) {
  const order = billing.getOrder(String(q.invoice_payload || ''));
  const problem = q.currency !== billing.CURRENCY ? 'Only Telegram Stars are accepted.' : billing.orderProblem(order, q.total_amount);
  return problem
    ? { method: 'answerPreCheckoutQuery', pre_checkout_query_id: q.id, ok: false, error_message: problem.slice(0, 200) }
    : { method: 'answerPreCheckoutQuery', pre_checkout_query_id: q.id, ok: true };
}

async function onPayment(msg) {
  const p = msg.successful_payment;
  let r;
  try {
    r = await billing.credit({
      chargeId: p.telegram_payment_charge_id, orderId: String(p.invoice_payload || ''), amount: p.total_amount, currency: p.currency,
      tgUserId: msg.from?.id, recurring: !!p.is_recurring, first: !!p.is_first_recurring, expiration: p.subscription_expiration_date
    });
  } catch (e) {
    console.error(`[bot] could not record payment ${p.telegram_payment_charge_id}: ${e.message}`);
    throw new RetryUpdate(e.message);                                  // Telegram will deliver it again; recording is idempotent
  }
  await announce(r, msg.chat.id, p.telegram_payment_charge_id);
}

/** Tell the payer (and the owner when something needs a human). Also used for payments found by the catch-up. */
export async function announce(r, chatId, chargeId) {
  if (r.status === 'duplicate') return;
  if (r.status === 'unmatched') {
    if (chatId) await say(chatId, `We received your payment but could not match it to an order (${esc(r.reason)}). Nothing is lost: send <code>/paysupport</code> with this receipt id and it will be fixed or refunded.\nReceipt: <code>${esc(chargeId)}</code>`);
    await tell(`⚠️ Unmatched payment <code>${esc(chargeId)}</code>: ${esc(r.reason)}.\nRefund it with <code>/refund ${esc(chargeId)}</code>.`);
    return;
  }
  runs.emitUser(r.user.id, 'billing', billing.publicState(r.user));
  const when = billing.fmtDate(r.until);
  const lead = r.renewal ? `${STAR} Your subscription was renewed.` : '✅ Payment received. Thank you!';
  if (chatId) await say(chatId, `${lead}\n<b>${esc(r.plan.name)}</b> is active until <b>${when}</b> (UTC). ${esc(unlocksText(r.plan))} unlocks in Cairn by itself: open the app, nothing else to do.\nReceipt: <code>${esc(chargeId)}</code>`);
  await tell(`💰 ${STAR}${r.order.amount} · ${esc(r.plan.name)} (${r.order.period}) · ${maskName(r.user.username)}${r.renewal ? ' · renewal' : ''}`);
}

async function onRefund(msg) {
  const id = msg.refunded_payment.telegram_payment_charge_id;
  const r = await billing.revoke(id);
  if (r.status !== 'revoked') return;
  if (r.user) runs.emitUser(r.user.id, 'billing', billing.publicState(r.user));
  await say(msg.chat.id, `↩️ Your payment was refunded ${STAR}${msg.refunded_payment.total_amount}. The plan time it gave has been removed.`);
  await tell(`↩️ Refund recorded for <code>${esc(id)}</code>.`);
}

async function onCallback(q) {
  const data = String(q.data || '');
  const chat = q.message?.chat?.id;
  await tgQuiet('answerCallbackQuery', { callback_query_id: q.id });
  if (!chat || q.message?.chat?.type !== 'private' || flooded(q.from.id)) return;
  if (data === 'terms') return void (await say(chat, TERMS));
  const m = /^agree:([\w-]{6,40})$/.exec(data);
  if (m) await invoice(chat, q.from, billing.getOrder(m[1]));
}

async function invoice(chat, from, order) {
  const problem = billing.orderProblem(order);
  if (problem) return void (await say(chat, esc(problem)));
  order.tg = from.id;
  const plan = billing.planById(order.plan);
  const label = `${plan.name} · ${days(order)}`;
  const description = `${unlocksText(plan)} in Cairn for ${days(order)}.${order.recurring ? ' Renews every 30 days until you cancel it in Telegram.' : ''} Time you already have is kept.`;
  const base = { title: `Cairn ${label}`.slice(0, 32), description: description.slice(0, 255), payload: order.id, currency: billing.CURRENCY, prices: [{ label: label.slice(0, 32), amount: order.amount }] };
  try {
    if (order.recurring) {
      const url = await tg('createInvoiceLink', { ...base, subscription_period: 2_592_000 });
      await tg('sendMessage', { chat_id: chat, text: `Tap the button to subscribe. You can cancel any time in Telegram: Settings → My Stars → Subscriptions.`, ...html, reply_markup: { inline_keyboard: [[{ text: `${STAR} Subscribe — ${order.amount} Stars / 30 days`, url }]] } });
    } else {
      await tg('sendInvoice', { chat_id: chat, ...base, start_parameter: `o_${order.id}` });
    }
  } catch (e) {
    console.error(`[bot] invoice failed for order ${order.id}: ${e.message}`);
    await say(chat, 'The payment could not be started just now. Please try again in a minute.');
  }
}

// ───────────── text commands ─────────────
async function onText(msg) {
  const chat = msg.chat.id;
  const m = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(msg.text.trim());
  if (!m) return void (await say(chat, `Use the app to pick a plan, or one of these commands:\n\n${COMMANDS}`));
  const cmd = m[1].toLowerCase();
  const arg = (m[2] || '').trim();
  switch (cmd) {
    case 'start': return start(msg, arg);
    case 'help': return void (await say(chat, WELCOME));
    case 'plans': return void (await say(chat, plansText()));
    case 'terms': return void (await say(chat, TERMS));
    case 'privacy': return void (await say(chat, PRIVACY));
    case 'status': {
      const user = billing.accountOfTelegram(msg.from.id);
      return void (await say(chat, user ? statusText(user) : `No Cairn account is linked to this Telegram account yet.\n${HOW_TO_PAY}`));
    }
    case 'paysupport': case 'support': return support(msg, arg);
    case 'admin': case 'grant': case 'refund': case 'lookup': case 'stats':
      return isAdmin(msg.from.id) ? admin(msg, cmd, arg) : void (await say(chat, `Unknown command.\n\n${COMMANDS}`));
    default: return void (await say(chat, `Unknown command.\n\n${COMMANDS}`));
  }
}

async function start(msg, arg) {
  const chat = msg.chat.id;
  const m = /^o_([\w-]{6,40})$/.exec(arg);
  if (!m) return void (await say(chat, WELCOME));
  const order = billing.getOrder(m[1]);
  const problem = billing.orderProblem(order);
  if (problem) return void (await say(chat, esc(problem)));
  order.tg = msg.from.id;
  await say(chat, orderText(order), { reply_markup: { inline_keyboard: [[{ text: '✅ I agree — continue to payment', callback_data: `agree:${order.id}` }], [{ text: 'Read the terms', callback_data: 'terms' }]] } });
}

async function support(msg, text) {
  const chat = msg.chat.id;
  if (!text) return void (await say(chat, PAYSUPPORT));
  if (!cfg.telegram.adminId) return void (await say(chat, 'Support is not set up on this server yet. Please contact the person who gave you access to Cairn.'));
  const user = billing.accountOfTelegram(msg.from.id);
  const who = `${esc([msg.from.first_name, msg.from.last_name].filter(Boolean).join(' ') || 'Someone')}${msg.from.username ? ` (@${esc(msg.from.username)})` : ''} · id <code>${msg.from.id}</code> · account ${user ? esc(user.username) : 'not linked'}`;
  await tell(`🆘 <b>Payment support</b>\n${who}\n\n${esc(text.slice(0, 1500))}`);
  await say(chat, 'Thank you. Your message was sent; the answer will come here, in this chat.');
}

// ───────────── the owner's commands ─────────────
const findUser = (s) => auth.findByIdentifier(String(s || '').trim());
async function admin(msg, cmd, arg) {
  const chat = msg.chat.id;
  const parts = arg.split(/\s+/).filter(Boolean);
  if (cmd === 'admin') return void (await say(chat, '<b>Owner commands</b>\n/lookup <code>username|email</code> — plan and last payments\n/grant <code>username|email plan days</code> — give time by hand\n/refund <code>charge_id</code> — refund a payment and take its time back\n/stats — numbers'));
  if (cmd === 'stats') {
    const s = billing.stats();
    return void (await say(chat, `<b>Stats</b>\nSubscribers now: ${s.subscribers} (${s.recurring} on a monthly subscription)\nPayments: ${s.charges} · ${STAR}${s.stars} received`));
  }
  if (cmd === 'lookup') {
    const user = findUser(parts[0]);
    if (!user) return void (await say(chat, 'No such account.'));
    const d = billing.describe(user);
    const until = billing.paidFamilies().map(f => `${f}: ${billing.accessUntil(user.id, f) > Date.now() ? billing.fmtDate(billing.accessUntil(user.id, f)) : '—'}`).join(' · ');
    const rows = d.charges.map(c => `<code>${esc(c.id)}</code> ${billing.fmtDate(c.at)} ${STAR}${c.amount}${c.credited ? '' : ' (unmatched)'}${c.refunded ? ' (refunded)' : ''}`);
    return void (await say(chat, `<b>${esc(user.username)}</b> · ${esc(user.role)}\n${until}${d.sub?.auto ? '\nMonthly subscription is on.' : ''}\n${rows.join('\n') || 'No payments.'}`));
  }
  if (cmd === 'grant') {
    const user = findUser(parts[0]);
    const n = Number(parts[2]);
    if (!user || !billing.planById(parts[1]) || !(n > 0)) return void (await say(chat, 'Usage: <code>/grant username waypoint|summit days</code>'));
    const r = await billing.grant(user, parts[1], Math.floor(n));
    runs.emitUser(user.id, 'billing', billing.publicState(user));
    return void (await say(chat, `Done. ${esc(user.username)} has ${esc(r.plan.name)} until <b>${billing.fmtDate(r.until)}</b>.`));
  }
  if (cmd === 'refund') {
    const id = parts[0];
    const c = id ? billing.chargeOf(id) : null;
    if (!c) return void (await say(chat, 'Usage: <code>/refund charge_id</code> (the receipt id). That charge is not in the ledger.'));
    if (c.refunded) return void (await say(chat, 'That payment was already refunded.'));
    if (!c.tg) return void (await say(chat, 'The ledger has no Telegram user for this payment, so Telegram cannot refund it from here.'));
    try { await tg('refundStarPayment', { user_id: Number(c.tg), telegram_payment_charge_id: id }); } catch (e) { return void (await say(chat, `Telegram refused the refund: ${esc(e.description || e.message)}`)); }
    const r = await billing.revoke(id);
    if (c.recurring) await tgQuiet('editUserStarSubscription', { user_id: Number(c.tg), telegram_payment_charge_id: id, is_canceled: true });
    if (r.user) runs.emitUser(r.user.id, 'billing', billing.publicState(r.user));
    await say(c.tg, `↩️ Your payment ${STAR}${c.amount} was refunded.${c.recurring ? ' The monthly subscription was cancelled.' : ''}`);
    return void (await say(chat, `Refunded ${STAR}${c.amount}. The plan time it gave was removed${c.recurring ? ' and the subscription cancelled' : ''}.`));
  }
}
