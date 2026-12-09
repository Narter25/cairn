// Paid plans in the app. The plans sheet (choose → pay in Telegram → wait for the confirmation) and the small helpers
// the model picker and the settings use. All payment logic lives on the server; this file only shows it.
import { h, icon, registerIcons, openModal, button, segmented, toast } from '../ui.js';
import { register, t, getLang, fmtDate, fmtNumber } from '../i18n.js';
import { api } from '../api.js';
import { S, setBilling, planForFamily, reportError } from '../state.js';
import { inApp } from '../notify.js';

registerIcons({
  star: '<path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
});

register({
  en: {
    'billing.title': 'Plans', 'billing.intro': 'Topaz and Sapphire are part of paid plans. You pay in Telegram Stars and the plan switches on by itself.',
    'billing.locked_for': '{model} is part of a paid plan.', 'billing.monthly': 'Monthly', 'billing.yearly': 'Yearly', 'billing.save': '−{pct}%',
    'billing.per_month': 'for 30 days', 'billing.per_year': 'for 365 days', 'billing.unlocks': 'Unlocks',
    'billing.renews': 'Renews by itself every 30 days. Cancel any time in Telegram: Settings → My Stars → Subscriptions.',
    'billing.once': 'One payment, no automatic renewal. Buy again any time to add another year.',
    'billing.pay': 'Pay with Telegram Stars', 'billing.best': 'Most capable', 'billing.current': 'Your plan',
    'billing.active_plan': '{plan} is active until {date}.', 'billing.none': 'No active plan.',
    'billing.keeps': 'Time you already have is kept when you renew or upgrade.',
    'billing.manage': 'A monthly subscription is managed in Telegram: Settings → My Stars → Subscriptions.',
    'billing.help': 'Payment problem? Send /paysupport to the payment bot.',
    'billing.owner': 'You run this server, so every model is open to you.', 'billing.off': 'Paid plans are not set up on this server.',
    'billing.waiting_title': 'Finish the payment in Telegram',
    'billing.waiting_text': 'Telegram opens a chat with the Cairn payment bot (in English). Check the order, agree to the terms and pay. This window updates by itself.',
    'billing.open_tg': 'Open Telegram', 'billing.check': 'I have paid: check', 'billing.checking': 'Checking…',
    'billing.not_yet': 'No payment found yet. If you have just paid, wait a few seconds and check again.',
    'billing.paid_title': 'Plan activated', 'billing.paid_text': '{plan} is active until {date}.', 'billing.unlocked': 'Unlocked: {models}.',
    'billing.done': 'Done', 'billing.back': 'Back to plans', 'billing.use_model': 'Use {model}', 'billing.waiting': 'Waiting for the payment…',
    'billing.slow': 'Still nothing? The payment may take a minute. You can close this window: the plan switches on by itself.',
    'models.locked': 'Needs {plan}', 'models.unlock': 'See plans',
    'err.plan_required': 'This model is part of a paid plan.', 'err.billing_off': 'Paid plans are not set up on this server.',
    'err.bad_plan': 'Choose a plan and a period.', 'err.telegram_unreachable': 'Could not reach Telegram just now. Try again in a minute.'
  },
  ru: {
    'billing.title': 'Тарифы', 'billing.intro': 'Topaz и Sapphire входят в платные тарифы. Оплата в Telegram Stars, тариф включается сам.',
    'billing.locked_for': '{model} входит в платный тариф.', 'billing.monthly': 'Месяц', 'billing.yearly': 'Год', 'billing.save': '−{pct}%',
    'billing.per_month': 'на 30 дней', 'billing.per_year': 'на 365 дней', 'billing.unlocks': 'Открывает',
    'billing.renews': 'Продлевается само каждые 30 дней. Отменить можно в любой момент в Telegram: Настройки → Мои звёзды → Подписки.',
    'billing.once': 'Один платёж, без автопродления. Чтобы добавить ещё год, оплатите снова.',
    'billing.pay': 'Оплатить звёздами Telegram', 'billing.best': 'Самый мощный', 'billing.current': 'Ваш тариф',
    'billing.active_plan': '{plan} действует до {date}', 'billing.none': 'Активного тарифа нет.',
    'billing.keeps': 'Оставшееся время не теряется при продлении или переходе на другой тариф.',
    'billing.manage': 'Месячной подпиской управляют в Telegram: Настройки → Мои звёзды → Подписки.',
    'billing.help': 'Проблема с оплатой? Отправьте /paysupport платёжному боту.',
    'billing.owner': 'Вы владелец сервера, поэтому все модели вам доступны.', 'billing.off': 'Платные тарифы на этом сервере не настроены.',
    'billing.waiting_title': 'Завершите оплату в Telegram',
    'billing.waiting_text': 'Telegram откроет чат с платёжным ботом Cairn (на английском). Проверьте заказ, согласитесь с условиями и оплатите. Это окно обновится само.',
    'billing.open_tg': 'Открыть Telegram', 'billing.check': 'Я оплатил: проверить', 'billing.checking': 'Проверяем…',
    'billing.not_yet': 'Платёж пока не найден. Если вы только что оплатили, подождите несколько секунд и проверьте снова.',
    'billing.paid_title': 'Тариф включён', 'billing.paid_text': '{plan} действует до {date}', 'billing.unlocked': 'Открыто: {models}.',
    'billing.done': 'Готово', 'billing.back': 'К тарифам', 'billing.use_model': 'Использовать {model}', 'billing.waiting': 'Ждём оплату…',
    'billing.slow': 'Всё ещё ничего? Платёж может идти минуту. Окно можно закрыть: тариф включится сам.',
    'models.locked': 'Нужен {plan}', 'models.unlock': 'Тарифы',
    'err.plan_required': 'Эта модель входит в платный тариф.', 'err.billing_off': 'Платные тарифы на этом сервере не настроены.',
    'err.bad_plan': 'Выберите тариф и срок.', 'err.telegram_unreachable': 'Не удалось связаться с Telegram. Повторите через минуту.'
  }
});

const loc = (o) => (o ? o[getLang()] || o.en || '' : '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const planOf = (id) => (S.billing?.plans || []).find(p => p.id === id) || null;
const familyLabel = (family) => (S.models.find(m => m.family === family)?.name) || cap(family);
const modelsText = (plan) => plan.unlocks.map(familyLabel).join(', ');
const stars = (n) => h('span', { class: 'bl-price' }, icon('star', { size: 18, cls: 'bl-star' }), h('b', null, fmtNumber(n)));

/** "Needs Waypoint": what the model picker shows on a locked model. */
export const planLabelFor = (family) => planForFamily(family)?.name || '';

/** How much a yearly payment saves against paying 30-day months for the same 365 days. */
function savingPct(plan) {
  const month = plan.prices.month * (365 / plan.days.month);
  return Math.max(0, Math.round((1 - plan.prices.year / month) * 100));
}

/**
 * openPlans({ family, model, onUnlocked }) → { close() }
 * `family`/`model` say which model sent the person here (it is named at the top); onUnlocked runs when the plan is active.
 */
export function openPlans({ family = null, model = null, onUnlocked = null } = {}) {
  if (!S.billing?.enabled) { toast(t('billing.off')); return null; }
  let period = 'month';
  let screen = 'plans';                       // 'plans' | 'waiting' | 'paid'
  let order = null; let timer = 0; let waitStart = 0; let closed = false; let checking = false;
  const body = h('div', { class: 'bl' });
  const m = openModal({ title: t('billing.title'), size: 'plans', content: body, onClose: () => { closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); } });
  const suggest = family ? planForFamily(family)?.id : null;

  function paintPlans() {
    screen = 'plans';
    const b = S.billing;
    const sub = b.sub && b.sub.until > Date.now() ? b.sub : null;
    const pct = savingPct(b.plans[0]);
    const intro = b.owner ? t('billing.owner') : (model ? t('billing.locked_for', { model }) : t('billing.intro'));
    const cards = b.owner ? [] : b.plans.map((p) => {
      const isBest = p.unlocks.length === Math.max(...b.plans.map(x => x.unlocks.length));
      const price = p.prices[period];
      return h('article', { class: ['bl-plan', isBest && 'best', p.id === suggest && 'suggest'] },
        h('div', { class: 'bl-top' }, h('div', { class: 'bl-name' }, h('b', null, p.name), isBest && h('span', { class: 'badge' }, t('billing.best'))), h('div', { class: 'bl-cost' }, stars(price), h('small', null, t(`billing.per_${period}`)))),
        h('p', { class: 'bl-tag' }, loc(p.tagline)),
        h('div', { class: 'bl-unlocks' }, h('span', null, t('billing.unlocks')), ...p.unlocks.map(f => h('span', { class: 'bl-chip' }, icon('check', { size: 13 }), familyLabel(f)))),
        h('p', { class: 'bl-note' }, period === 'month' && b.recurring ? t('billing.renews') : t('billing.once')),
        button(t('billing.pay'), { variant: 'primary block', icon: 'star', onclick: (e) => start(p, e.currentTarget) }));
    });
    body.replaceChildren(...[
      h('p', { class: 'bl-intro' }, intro),
      sub && h('p', { class: 'bl-status' }, icon('check', { size: 16 }), t('billing.active_plan', { plan: planOf(sub.plan)?.name || '', date: fmtDate(sub.until) })),
      !b.owner && h('div', { class: 'bl-seg' }, segmented({ options: [{ value: 'month', label: t('billing.monthly') }, { value: 'year', label: pct > 0 ? `${t('billing.yearly')}  ${t('billing.save', { pct })}` : t('billing.yearly') }], value: period, label: t('billing.title'), onChange: (v) => { period = v; paintPlans(); } })),
      ...cards,
      !b.owner && h('p', { class: 'bl-foot' }, t('billing.keeps')),
      !b.owner && h('p', { class: 'bl-foot' }, t('billing.manage')),
      !b.owner && h('p', { class: 'bl-foot' }, t('billing.help'))
    ].filter(Boolean));
  }

  async function start(plan, btn) {
    btn.disabled = true;
    try {
      const r = await api.post('/api/billing/orders', { plan: plan.id, period });
      order = r.order;
      paintWaiting(r.url);
      openTelegram(r.url);
      waitStart = Date.now();
      document.addEventListener('visibilitychange', onVisible);
      poll(1500);
    } catch (e) { reportError(e); btn.disabled = false; }
  }

  /** The Android app hands t.me links to Telegram itself; a browser may refuse a pop-up, so the button below always works. */
  function openTelegram(url) {
    try { if (inApp) location.assign(url); else window.open(url, '_blank', 'noopener'); } catch { /* the button does it */ }
  }

  function paintWaiting(url) {
    screen = 'waiting';
    const p = planOf(order.plan);
    body.replaceChildren(
      h('div', { class: 'bl-wait' }, h('span', { class: 'spinner' }), h('h3', null, t('billing.waiting_title'))),
      h('p', { class: 'bl-intro' }, t('billing.waiting_text')),
      h('div', { class: 'bl-order' }, h('b', null, p?.name || ''), stars(order.amount), h('small', null, t(`billing.per_${order.period}`))),
      h('a', { class: 'btn primary block', href: url, target: '_blank', rel: 'noopener' }, icon('external', { size: 18 }), h('span', null, t('billing.open_tg'))),
      button(t('billing.check'), { variant: 'block', icon: 'refresh', onclick: (e) => check(e.currentTarget) }),
      h('p', { class: 'bl-foot bl-msg', 'aria-live': 'polite' }, ''),
      button(t('billing.back'), { variant: 'ghost block', onclick: () => { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); paintPlans(); } })
    );
  }

  function message(text) { const el = body.querySelector('.bl-msg'); if (el) el.textContent = text || ''; }

  async function poll(ms) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (closed || screen !== 'waiting') return;
      try {
        const r = await api.get(`/api/billing/orders/${order.id}`);
        if (r.billing) setBilling(r.billing);
        if (r.order.status === 'paid') return paid();
      } catch { /* a bad moment on the network: the next round tries again */ }
      if (Date.now() - waitStart > 90_000) message(t('billing.slow'));
      if (Date.now() - waitStart < 20 * 60_000) poll(3000);
    }, ms);
  }
  const onVisible = () => { if (document.visibilityState === 'visible' && screen === 'waiting') poll(200); };   // back from Telegram: look at once

  async function check(btn) {
    if (checking) return;
    checking = true; btn.disabled = true; message(t('billing.checking'));
    try {
      const r = await api.post('/api/billing/check');
      if (r.billing) setBilling(r.billing);
      const o = await api.get(`/api/billing/orders/${order.id}`);
      if (o.order.status === 'paid') return paid();
      message(t('billing.not_yet'));
    } catch (e) { message(''); reportError(e); } finally { checking = false; btn.disabled = false; }
  }

  function paid() {
    if (closed) return;
    screen = 'paid'; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible);
    const p = planOf(order.plan);
    const until = Math.max(0, ...Object.values(S.billing.active || {}).map(v => (typeof v === 'number' ? v : 0)));
    const useIt = Boolean(model && onUnlocked && family && p?.unlocks.includes(family));      // only offer the model if the plan just bought really opens it
    body.replaceChildren(
      h('div', { class: 'bl-done' }, h('span', { class: 'bl-tick' }, icon('check', { size: 30 })), h('h3', null, t('billing.paid_title')),
        h('p', null, t('billing.paid_text', { plan: p?.name || '', date: fmtDate(until) })), p && h('p', { class: 'bl-note' }, t('billing.unlocked', { models: modelsText(p) }))),
      useIt ? button(t('billing.use_model', { model }), { variant: 'primary block', onclick: () => { m.close(); onUnlocked(); } }) : null,
      button(t('billing.done'), { variant: useIt ? 'block' : 'primary block', onclick: () => m.close() }));
    toast(t('billing.paid_title'), { type: 'success' });
  }

  paintPlans();
  return { close: () => m.close() };
}
