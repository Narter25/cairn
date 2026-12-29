// Paid plans for Telegram Stars, end to end: the paywall, the order → bot → payment path, and the ledger that makes crediting exact.
// Telegram is replaced by a small stand-in that records every call the bot makes.   node --test test/billing.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import path from 'node:path';
import { startServer, Client, freePort, ask } from './helpers.js';

const PW = 'correct-horse-9';
const SECRET = 'whsecret_test_0123456789abcdef';
const ADMIN = 4242;
const BOB_TG = 777;
const DAY = 86_400_000;

// ── a pretend Telegram Bot API ──
const tgLog = [];
const tgState = { transactions: [] };
let tgServer;
async function startTelegram(port) {
  tgServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const method = req.url.split('/')[2];
      const params = body ? JSON.parse(body) : {};
      tgLog.push({ method, params });
      const result = method === 'createInvoiceLink' ? 'https://t.me/$mock-invoice'
        : method === 'getStarTransactions' ? { transactions: tgState.transactions }
          : ['sendMessage', 'sendInvoice'].includes(method) ? { message_id: tgLog.length } : true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result }));
    });
  }).listen(port, '127.0.0.1');
  await new Promise((r) => tgServer.once('listening', r));
}
const calls = (method) => tgLog.filter(c => c.method === method).map(c => c.params);
const messagesTo = (chat) => calls('sendMessage').filter(p => String(p.chat_id) === String(chat)).map(p => p.text);

// ── helpers ──
let srv; let owner; let bob;
const readCode = (to) => {
  const dir = path.join(srv.dir, 'outbox');
  const mails = fs.readdirSync(dir).sort().map(f => openVault(srv.dir).readSync(path.join(dir, f)).toString('utf8')).filter(raw => new RegExp(`To: .*${to}`, 'i').test(raw));
  const part = /Content-Type: text\/plain[^\r\n]*\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/.exec(mails.at(-1) || '')?.[1] || '';
  return /\b(\d{6})\b/.exec(Buffer.from(part.replace(/\s+/g, ''), 'base64').toString('utf8'))?.[1];
};
async function signUp(username) {
  const cl = new Client(srv.base);
  const email = `${username}@example.com`;
  assert.equal((await cl.post('/api/auth/register', { username, password: PW, email, birth: '1990-05-17' })).status, 201);
  assert.equal((await cl.post('/api/auth/verify', { code: readCode(email) })).status, 200);
  return cl;
}
/** What Telegram does: POST an update to the webhook with the secret (and without the app's CSRF header). */
async function webhook(update, secret = SECRET) {
  const res = await fetch(`${srv.base}/api/telegram/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret == null ? {} : { 'X-Telegram-Bot-Api-Secret-Token': secret }) }, body: JSON.stringify(update) });
  let data = null; try { data = await res.json(); } catch { /* none */ }
  return { status: res.status, data };
}
let n = 0;
const msg = (from, text) => ({ update_id: ++n, message: { message_id: n, from: { id: from, first_name: 'Bob', username: 'bobtg' }, chat: { id: from, type: 'private' }, text } });
const payment = (chargeId, payload, amount = 25, extra = {}) => ({ update_id: ++n, message: { message_id: n, from: { id: BOB_TG, first_name: 'Bob' }, chat: { id: BOB_TG, type: 'private' }, successful_payment: { currency: 'XTR', total_amount: amount, invoice_payload: payload, telegram_payment_charge_id: chargeId, provider_payment_charge_id: '', ...extra } } });
async function order(client, plan, period) {
  const r = await client.post('/api/billing/orders', { plan, period });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data;
}
const state = async (client) => (await client.get('/api/billing')).data;

before(async () => {
  const tgPort = await freePort();
  await startTelegram(tgPort);
  srv = await startServer({
    env: {
      TELEGRAM_BOT_TOKEN: '123456789:TESTtokenAAAAAAAAAAAAAAAAAAAAAAAAAAA', TELEGRAM_BOT_USERNAME: 'cairn_test_bot', TELEGRAM_WEBHOOK_SECRET: SECRET,
      TELEGRAM_ADMIN_ID: String(ADMIN), CAIRN_TEST_TELEGRAM_BASE: `http://127.0.0.1:${tgPort}`
    }
  });
  owner = await signUp('boss');          // the first account runs the server and never pays
  bob = await signUp('bob');
});
after(async () => { tgServer.close(); await srv.stop(); });

describe('the paywall', () => {
  it('shows the plans and what is locked', async () => {
    const s = await state(bob);
    assert.equal(s.enabled, true);
    assert.deepEqual(s.plans.map(p => [p.id, p.prices.month, p.prices.year]), [['waypoint', 25, 250], ['summit', 75, 750]]);
    assert.deepEqual(s.families, ['topaz', 'sapphire']);
    assert.deepEqual((await bob.get('/api/me')).data.features.paidFamilies,s.families);
    assert.deepEqual((await new Client(srv.base).get('/api/session')).data.features.paidFamilies,s.families);
    assert.deepEqual(s.active, { topaz: 0, sapphire: 0 });
    const list = (await bob.get('/api/models')).data.models;
    const lock = Object.fromEntries(list.map(m => [m.family, m.access]));
    assert.deepEqual(lock.opal, { locked: false, plan: null });
    assert.deepEqual(lock.quartz, { locked: false, plan: null });
    assert.deepEqual(lock.topaz, { locked: true, plan: 'waypoint' });
    assert.deepEqual(lock.sapphire, { locked: true, plan: 'summit' });
    assert.ok((await owner.get('/api/models')).data.models.every(m => !m.access.locked), 'the owner is never locked out');
    assert.equal((await owner.get('/api/health/full')).data.billing.enabled, true);
  });

  it('refuses a paid model without a plan, before any quota is used, and still serves the free ones', async () => {
    const chat = (await bob.post('/api/chats', {})).data.chat.id;
    const r = await bob.post(`/api/chats/${chat}/messages`, { text: 'hello', model: 'topaz-1.7' });
    assert.equal(r.status, 402);
    assert.equal(r.data.error.code, 'plan_required');
    assert.equal(r.data.error.plan, 'waypoint');
    assert.equal(r.data.error.family, 'topaz');
    assert.equal((await bob.get('/api/models')).data.quota['topaz-1.7'].used, 0);
    const ok = await ask(bob, chat, 'hello again', { model: 'quartz-1.7' });
    assert.equal(ok.status, 201);
    assert.equal(ok.done?.message?.model, 'quartz-1.7');
  });
  it('applies the same family access rules to every previous generation', async () => {
    const { previousModels } = (await bob.get('/api/models')).data;
    const chat = (await bob.post('/api/chats', {})).data.chat.id;
    for (const m of previousModels) {
      assert.equal(m.access.locked, ['topaz','sapphire'].includes(m.family));
      if (!m.access.locked) continue;
      const r=await bob.post(`/api/chats/${chat}/messages`,{model:m.id,text:'hello'});
      assert.equal(r.status,402);
      assert.equal(r.data.error.model,m.id);
    }
    const {quota}=(await bob.get('/api/models')).data;
    for (const m of previousModels) {
      assert.equal(quota[m.id].used,quota[m.family+'-1.7'].used);
      if (m.access.locked) assert.equal(quota[m.id].used,0);
    }
  });
});

describe('the bot profile', () => {
  it('answers every command it announces in its menu', async () => {
    const profile = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/telegram/profile.json'), 'utf8'));
    for (const { command } of profile.commands) {
      const before = messagesTo(BOB_TG).length;
      await webhook(msg(BOB_TG, `/${command}`));
      const reply = messagesTo(BOB_TG).slice(before).join('\n');
      assert.ok(reply && !/Unknown command/.test(reply), `/${command} is answered`);
    }
    assert.match(messagesTo(BOB_TG).at(-1), /\/paysupport/);
    assert.ok(messagesTo(BOB_TG).some(t => t.includes('Settings → Plan')), 'the how-to-pay text names the real tab');
  });
});

describe('the webhook door', () => {
  it('only opens for Telegram: the secret is required and the CSRF header is not', async () => {
    assert.equal((await webhook(msg(BOB_TG, '/help'), null)).status, 401);
    assert.equal((await webhook(msg(BOB_TG, '/help'), 'wrong-secret-value-of-same-len!!')).status, 401);
    assert.equal((await webhook(msg(BOB_TG, '/help'))).status, 200);
    assert.ok(messagesTo(BOB_TG).some(t => /Cairn Pay/.test(t)), 'the welcome text was sent');
  });
});

describe('buying Waypoint monthly (a Telegram Stars subscription)', () => {
  let o; let chargeA;
  it('makes an order and a deep link, and the same request twice gives one order', async () => {
    const a = await order(bob, 'waypoint', 'month');
    const b = await order(bob, 'waypoint', 'month');
    o = a.order;
    assert.equal(a.order.id, b.order.id);
    assert.equal(a.order.amount, 25);
    assert.equal(a.order.recurring, true);
    assert.equal(a.url, `https://t.me/cairn_test_bot?start=o_${o.id}`);
    assert.equal((await bob.post('/api/billing/orders', { plan: 'nope', period: 'month' })).data.error.code, 'bad_plan');
    assert.equal((await bob.post('/api/billing/orders', { plan: 'waypoint', period: 'week' })).data.error.code, 'bad_plan');
    assert.equal((await owner.get(`/api/billing/orders/${o.id}`)).status, 404, 'an order belongs to the account that made it');
  });

  it('the bot greets the order with a masked account and asks for agreement to the terms', async () => {
    await webhook(msg(BOB_TG, `/start o_${o.id}`));
    const sent = calls('sendMessage').filter(p => String(p.chat_id) === String(BOB_TG)).at(-1);
    assert.match(sent.text, /Waypoint/);
    assert.match(sent.text, /bo•••/);
    assert.doesNotMatch(sent.text, /bob@example/);
    assert.equal(sent.reply_markup.inline_keyboard[0][0].callback_data, `agree:${o.id}`);
  });

  it('after "I agree" the bot makes a 30-day subscription invoice for exactly 25 Stars', async () => {
    const r = await webhook({ update_id: ++n, callback_query: { id: 'cb1', from: { id: BOB_TG }, data: `agree:${o.id}`, message: { chat: { id: BOB_TG, type: 'private' }, message_id: 1 } } });
    assert.equal(r.status, 200);
    const inv = calls('createInvoiceLink').at(-1);
    assert.equal(inv.currency, 'XTR');
    assert.equal(inv.subscription_period, 2_592_000);
    assert.equal(inv.payload, o.id);
    assert.deepEqual(inv.prices.map(p => p.amount), [25]);
    assert.ok(inv.title.length <= 32 && inv.description.length <= 255);
    const btn = calls('sendMessage').at(-1).reply_markup.inline_keyboard[0][0];
    assert.equal(btn.url, 'https://t.me/$mock-invoice');
  });

  it('pre-checkout is answered inside the webhook reply: yes for the right order and price, no for anything else', async () => {
    const pre = (payload, amount = 25, currency = 'XTR') => webhook({ update_id: ++n, pre_checkout_query: { id: `pq${n}`, from: { id: BOB_TG }, currency, total_amount: amount, invoice_payload: payload } });
    const yes = await pre(o.id);
    assert.equal(yes.data.method, 'answerPreCheckoutQuery');
    assert.equal(yes.data.ok, true);
    assert.equal((await pre(o.id, 24)).data.ok, false, 'a different price');
    assert.equal((await pre(o.id, 25, 'USD')).data.ok, false, 'a different currency');
    const gone = await pre('no-such-order');
    assert.equal(gone.data.ok, false);
    assert.match(gone.data.error_message, /not valid/);
  });

  it('a payment unlocks Topaz for 30 days, tells the payer, tells the owner, and the app sees it', async () => {
    chargeA = 'chg-A-0001';
    const before = Date.now();
    assert.equal((await webhook(payment(chargeA, o.id, 25, { is_recurring: true, is_first_recurring: true, subscription_expiration_date: Math.floor((before + 30 * DAY) / 1000) }))).status, 200);
    const s = await state(bob);
    assert.ok(s.active.topaz > before + 29 * DAY && s.active.topaz < before + 31 * DAY, 'thirty days of Topaz');
    assert.equal(s.active.sapphire, 0, 'Waypoint does not open Sapphire');
    assert.equal(s.sub.plan, 'waypoint');
    assert.equal(s.sub.auto, true);
    assert.equal((await bob.get(`/api/billing/orders/${o.id}`)).data.order.status, 'paid');
    assert.ok(messagesTo(BOB_TG).at(-1).includes('Payment received'));
    assert.ok(messagesTo(BOB_TG).at(-1).includes(chargeA), 'the receipt id is given to the payer');
    assert.ok(messagesTo(ADMIN).some(t => t.includes('💰')));
    const m = (await bob.get('/api/models')).data.models.find(x => x.id === 'topaz-1.8');
    assert.equal(m.access.locked, false);
    const chat = (await bob.post('/api/chats', {})).data.chat.id;
    assert.equal((await ask(bob, chat, 'now with a plan', { model: 'topaz-1.7' })).status, 201);
    assert.equal((await bob.post(`/api/chats/${chat}/messages`, { text: 'sapphire?', model: 'sapphire-1.7' })).status, 402);
  });

  it('the same payment delivered again changes nothing (idempotent)', async () => {
    const was = (await state(bob)).active.topaz;
    const sentBefore = messagesTo(BOB_TG).length;
    for (let i = 0; i < 3; i++) assert.equal((await webhook(payment(chargeA, o.id, 25, { is_recurring: true, is_first_recurring: true }))).status, 200);
    assert.equal((await state(bob)).active.topaz, was);
    assert.equal(messagesTo(BOB_TG).length, sentBefore, 'no second receipt');
  });

  it('the next monthly charge from Telegram extends the access by 30 days', async () => {
    const was = (await state(bob)).active.topaz;
    await webhook(payment('chg-A-0002', o.id, 25, { is_recurring: true, is_first_recurring: false }));
    const now = (await state(bob)).active.topaz;
    assert.equal(now - was, 30 * DAY);
    assert.match(messagesTo(BOB_TG).at(-1), /renewed/);
  });

  it('a payment that matches no order is recorded, not credited, and the owner hears about it', async () => {
    const was = (await state(bob)).active.topaz;
    await webhook(payment('chg-X-9999', 'ghost-order', 25));
    await webhook(payment('chg-X-9998', o.id, 24, { is_recurring: false }));   // the right order, the wrong amount
    assert.equal((await state(bob)).active.topaz, was);
    assert.ok(messagesTo(ADMIN).some(t => t.includes('Unmatched') && t.includes('chg-X-9999')));
    assert.ok(messagesTo(BOB_TG).at(-1).includes('/paysupport'));
    await webhook(payment('chg-X-9999', 'ghost-order', 25));                    // and it is not retried forever
    assert.equal(messagesTo(ADMIN).filter(t => t.includes('chg-X-9999')).length, 1);
  });
});

describe('buying Summit for a year (one payment) on top of what is already there', () => {
  it('adds a year after the time already paid for, and opens Sapphire', async () => {
    const was = (await state(bob)).active.topaz;
    const { order: y } = await order(bob, 'summit', 'year');
    assert.equal(y.amount, 750);
    assert.equal(y.recurring, false, 'a year is a single payment');
    await webhook(msg(BOB_TG, `/start o_${y.id}`));
    await webhook({ update_id: ++n, callback_query: { id: 'cb2', from: { id: BOB_TG }, data: `agree:${y.id}`, message: { chat: { id: BOB_TG, type: 'private' }, message_id: 2 } } });
    const inv = calls('sendInvoice').at(-1);
    assert.equal(inv.currency, 'XTR');
    assert.deepEqual(inv.prices.map(p => p.amount), [750]);
    assert.equal(inv.subscription_period, undefined);
    await webhook(payment('chg-Y-0001', y.id, 750));
    const s = await state(bob);
    assert.equal(s.active.topaz - was, 365 * DAY, 'the year is added after the existing time, nothing is lost');
    assert.ok(s.active.sapphire > Date.now() + 364 * DAY);
    assert.equal(s.sub.plan, 'summit');
    assert.equal(s.sub.auto, true, 'the monthly subscription is still on: a yearly top-up does not switch it off');
    const chat = (await bob.post('/api/chats', {})).data.chat.id;
    assert.equal((await ask(bob, chat, 'flagship please', { model: 'sapphire-1.7' })).status, 201);
    // paying the same one-time order twice is refused at pre-checkout
    const again = await webhook({ update_id: ++n, pre_checkout_query: { id: 'pqY', from: { id: BOB_TG }, currency: 'XTR', total_amount: 750, invoice_payload: y.id } });
    assert.equal(again.data.ok, false);
    assert.match(again.data.error_message, /already been paid/);
  });
});

describe('refunds and the owner commands', () => {
  it('a refund reported by Telegram takes exactly its days back', async () => {
    const was = (await state(bob)).active.sapphire;
    await webhook({ update_id: ++n, message: { message_id: n, from: { id: BOB_TG }, chat: { id: BOB_TG, type: 'private' }, refunded_payment: { currency: 'XTR', total_amount: 750, invoice_payload: 'x', telegram_payment_charge_id: 'chg-Y-0001' } } });
    const s = await state(bob);
    assert.ok(was - s.active.sapphire >= 364 * DAY, 'the Sapphire year is gone');
    assert.equal(s.active.sapphire < Date.now(), true);
    assert.match(messagesTo(BOB_TG).at(-1), /refunded/);
    await webhook({ update_id: ++n, message: { message_id: n, from: { id: BOB_TG }, chat: { id: BOB_TG, type: 'private' }, refunded_payment: { currency: 'XTR', total_amount: 750, invoice_payload: 'x', telegram_payment_charge_id: 'chg-Y-0001' } } });
    assert.equal((await state(bob)).active.sapphire < Date.now(), true, 'and a repeated notice does not take more');
  });

  it('owner commands work for the owner only', async () => {
    await webhook(msg(BOB_TG, '/grant bob summit 10'));
    assert.match(messagesTo(BOB_TG).at(-1), /Unknown command/);
    await webhook(msg(ADMIN, '/grant bob summit 10'));
    assert.match(messagesTo(ADMIN).at(-1), /Done\. bob has Summit/);
    assert.ok((await state(bob)).active.sapphire > Date.now() + 9 * DAY);
    await webhook(msg(ADMIN, '/lookup bob'));
    assert.match(messagesTo(ADMIN).at(-1), /chg-A-0001/);
    await webhook(msg(ADMIN, '/stats'));
    assert.match(messagesTo(ADMIN).at(-1), /Subscribers now/);
  });

  it('/refund returns the Stars through Telegram, takes the days back and cancels the subscription', async () => {
    const was = (await state(bob)).active.topaz;
    await webhook(msg(ADMIN, '/refund chg-A-0002'));
    const ref = calls('refundStarPayment').at(-1);
    assert.deepEqual(ref, { user_id: BOB_TG, telegram_payment_charge_id: 'chg-A-0002' });
    const cancel = calls('editUserStarSubscription').at(-1);
    assert.deepEqual(cancel, { user_id: BOB_TG, telegram_payment_charge_id: 'chg-A-0002', is_canceled: true });
    assert.equal(was - (await state(bob)).active.topaz, 30 * DAY);
    await webhook(msg(ADMIN, '/refund chg-A-0002'));
    assert.match(messagesTo(ADMIN).at(-1), /already refunded/);
  });

  it('/paysupport carries a message to the owner', async () => {
    await webhook(msg(BOB_TG, '/paysupport I paid but nothing changed'));
    const note = messagesTo(ADMIN).at(-1);
    assert.match(note, /Payment support/);
    assert.match(note, /I paid but nothing changed/);
    assert.match(note, /account bob/);
    await webhook(msg(BOB_TG, '/terms'));
    assert.match(messagesTo(BOB_TG).at(-1), /Terms of service/);
  });
});

describe('catching up with Telegram', () => {
  it('"check payment" credits a payment whose webhook never arrived, once, and ignores refunded ones', async () => {
    const { order: o2 } = await order(bob, 'waypoint', 'year');
    const { order: o3 } = await order(bob, 'summit', 'month');
    const was = (await state(bob)).active.topaz;
    tgState.transactions = [
      { id: 'chg-R-0001', amount: 250, date: 1, source: { type: 'user', transaction_type: 'invoice_payment', user: { id: BOB_TG }, invoice_payload: o2.id } },
      { id: 'chg-R-0002', amount: 75, date: 1, source: { type: 'user', transaction_type: 'invoice_payment', user: { id: BOB_TG }, invoice_payload: o3.id, subscription_period: 2592000 } },
      { id: 'chg-R-0002', amount: 75, date: 2, receiver: { type: 'user', user: { id: BOB_TG } } },            // …which was refunded
      { id: 'chg-F-0001', amount: 100, date: 1, source: { type: 'fragment' } }
    ];
    const r = await bob.post('/api/billing/check');
    assert.equal(r.status, 200);
    assert.equal(r.data.credited, 1);
    assert.equal(r.data.billing.active.topaz - was, 365 * DAY);
    const again = await bob.post('/api/billing/check');
    assert.equal(again.data.credited, 0, 'the second look finds nothing new');
    assert.equal((await state(bob)).active.topaz - was, 365 * DAY);
    assert.ok(messagesTo(BOB_TG).some(t => t.includes('chg-R-0001')), 'the payer gets the receipt for it');
  });
});

describe('deleting an account', () => {
  it('cancels the running Telegram subscription so nobody is charged for nothing', async () => {
    const before = calls('editUserStarSubscription').length;
    const r = await bob.del('/api/me', { password: PW });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const cancels = calls('editUserStarSubscription').slice(before);
    assert.ok(cancels.some(c => c.is_canceled === true && c.user_id === BOB_TG));
    const file = JSON.parse(openVault(srv.dir).readSync(path.join(srv.dir, 'billing.json')).toString('utf8'));
    assert.deepEqual(Object.values(file.subs), []);
    assert.ok(Object.values(file.charges).every(c => c.uid == null), 'receipts stay, the link to a person does not');
  });
});
