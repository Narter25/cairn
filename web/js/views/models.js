// Model picker: a button inside the composer that opens a popover (bottom sheet on phones) with the four models,
// their remaining messages / reset countdown and the reasoning-effort control.
import { h, icon, svg, segmented, isMobile, sheetGrip, dismissPopover } from '../ui.js';
import { register, t, onLang, getLang, fmtDuration } from '../i18n.js';
import { S, on, updateSettings, quotaView, currentModelId, currentEffort, modelById, modelLocked } from '../state.js';
import { openPlans, planLabelFor } from './billing.js';

register({
  en: {
    'models.heading': 'Models', 'models.balance': 'Remaining',
    'models.title': 'Model and reasoning', 'models.effort': 'Reasoning effort', 'models.tier': 'Tier {n} of 4', 'models.vision': 'Understands images',
    'models.no_key': 'No provider key on the server yet', 'models.left': '{left} of {limit} left', 'models.resets_in': 'Resets in {time}',
    'models.used_up': 'Limit reached', 'models.window': 'Limits apply to your account and refresh every {h} h.',
    'models.effort.auto': 'Auto', 'models.effort.low': 'Low', 'models.effort.medium': 'Medium', 'models.effort.high': 'High', 'models.effort.max': 'Max',
    'models.hint.auto': 'Cairn decides how much to think for each message.', 'models.hint.low': 'Fastest. Light reasoning.',
    'models.hint.medium': 'A balance of speed and depth.', 'models.hint.high': 'Deeper reasoning, slower answers.', 'models.hint.max': 'The longest reasoning, for hard problems.'
  },
  ru: {
    'models.heading': 'Модели', 'models.balance': 'Осталось',
    'models.title': 'Модель и рассуждение', 'models.effort': 'Глубина рассуждений', 'models.tier': 'Уровень {n} из 4', 'models.vision': 'Понимает изображения',
    'models.no_key': 'На сервере ещё нет ключа провайдера', 'models.left': 'осталось {left} из {limit}', 'models.resets_in': 'Обновится через {time}',
    'models.used_up': 'Лимит исчерпан', 'models.window': 'Лимиты действуют на аккаунт и обновляются каждые {h} ч.',
    'models.effort.auto': 'Авто', 'models.effort.low': 'Низкая', 'models.effort.medium': 'Средняя', 'models.effort.high': 'Высокая', 'models.effort.max': 'Максимум',
    'models.hint.auto': 'Cairn сам решает, сколько думать над каждым сообщением.', 'models.hint.low': 'Быстрее всего. Лёгкое рассуждение.',
    'models.hint.medium': 'Баланс скорости и глубины.', 'models.hint.high': 'Глубже рассуждает, отвечает дольше.', 'models.hint.max': 'Самое долгое рассуждение — для сложных задач.'
  }
});

/** Four small diamonds: filled up to the model's tier (1–4). */
export function gems(tier) {
  const el = h('span', { class: 'gems', title: t('models.tier', { n: tier }) });
  for (let i = 1; i <= 4; i++) el.append(svg('svg', { viewBox: '0 0 10 10', width: 9, height: 9, class: i <= tier ? 'on' : 'off', 'aria-hidden': 'true' }, svg('path', { d: 'M5 .7 9.3 5 5 9.3.7 5Z' })));
  return el;
}
const untilReset = (q) => (q.resetsAt ? fmtDuration(Math.max(0, q.resetsAt - Date.now())) : '');

export function createModelPicker({ getChat, onChange } = {}) {
  const chip = h('button', { type: 'button', class: 'mp-chip', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (pop ? closePop() : openPop()) });
  const el = h('div', { class: 'model-picker' }, chip);
  let pop = null;

  const current = () => {
    const chat = getChat?.() || null;
    const id = currentModelId(chat);
    return { id, model: modelById(id), effort: currentEffort(id, chat) };
  };

  function paintChip() {
    const { model, effort } = current();
    if (!model) { chip.replaceChildren(); chip.hidden = true; return; }
    chip.hidden = false;
    const q = quotaView(model.id);
    const locked = modelLocked(model);
    chip.classList.toggle('blocked', q.blocked || locked);
    chip.title = t('models.title');
    chip.setAttribute('aria-label', `${chip.title} · ${model.label} · ${t(`models.effort.${effort}`)}`);
    chip.replaceChildren(...[h('span', { class: 'mp-name' }, model.label),
      effort !== 'auto' && h('span', { class: 'mp-effort' }, t(`models.effort.${effort}`)),
      locked && h('span', { class: 'mp-warn', title: t('models.locked', { plan: planLabelFor(model.family) }) }, icon('lock', { size: 14 })),
      !locked && q.blocked && h('span', { class: 'mp-warn', title: t('models.used_up') }, icon('alert', { size: 14 })), icon('chevron-down', { size: 16 })].filter(Boolean));
  }

  function choose(patch) {
    const cur = current();
    const model = patch.model || cur.id;
    const m = modelById(model);
    if (!m) return;
    let effort = patch.effort || cur.effort;
    if (!m.efforts?.includes(effort)) effort = m.defaultEffort || 'auto';
    onChange?.({ model, effort });
    updateSettings({ model, effort });
    paintChip(); paintPop();
  }

  /** A locked model: show the plans, and select the model once the plan is active. */
  function unlock(m) {
    closePop();
    openPlans({ family: m.family, model: m.label, onUnlocked: () => choose({ model: m.id }) });
  }

  function paintPop() {
    if (!pop) return;
    const focused = pop.sheet.contains(document.activeElement) ? document.activeElement.dataset.value || '' : null;
    const cur = current();
    const rows = S.models.map((m) => {
      const q = quotaView(m.id);
      const active = m.id === cur.id;
      const locked = modelLocked(m);
      const frac = q.limit ? q.remaining / q.limit : 0;
      return h('button', {
        type: 'button', class: ['mp-row', active && 'active', q.blocked && !locked && 'blocked', locked && 'locked'], role: 'radio', 'aria-checked': String(active), disabled: !m.configured,
        onclick: () => (locked ? unlock(m) : choose({ model: m.id }))
      },
        h('span', { class: 'mp-main' },
          h('span', { class: 'mp-top' }, gems(m.tier), h('b', null, m.label), locked && h('span', { class: 'mp-lock', title: t('models.locked', { plan: planLabelFor(m.family) }) }, icon('lock', { size: 13 })), m.vision && h('span', { class: 'mp-eye', title: t('models.vision') }, icon('eye', { size: 14 })),
            active && icon('check', { size: 16, cls: 'mp-check' })),
          h('span', { class: 'mp-tagline' }, m.tagline?.[getLang()] || m.tagline?.en || '')),
        h('span', { class: 'mp-side' },
          !m.configured ? h('span', { class: 'mp-note' }, t('models.no_key'))
            : locked ? h('span', { class: 'mp-note plan' }, t('models.locked', { plan: planLabelFor(m.family) }))
            : [h('span', { class: ['mp-note', q.blocked && 'bad'], title: t('models.left', { left: q.remaining, limit: q.limit }) },
                q.blocked ? t('models.resets_in', { time: untilReset(q) }) : `${q.remaining} / ${q.limit}`),
              h('span', { class: ['progress', frac <= 0.2 && 'warn', q.blocked && 'danger'], style: { '--p': `${Math.round(frac * 100)}%` } }, h('i'))]));
    });
    const m = cur.model;
    const effort = m?.efforts?.length ? [
      h('div', { class: 'mp-label' }, t('models.effort')),
      segmented({ options: m.efforts.map(e => ({ value: e, label: t(`models.effort.${e}`) })), value: cur.effort, label: t('models.effort'), onChange: (v) => choose({ effort: v }) }),
      h('p', { class: 'mp-hint' }, t(`models.hint.${cur.effort}`))
    ] : null;
    const heading = h('div', { class: 'mp-heading' }, h('h2', null, t('models.heading')), h('span', null, t('models.balance')));
    pop.sheet.replaceChildren(pop.grip, heading, h('div', { class: 'mp-list', role: 'radiogroup', 'aria-label': t('models.title') }, rows), ...(effort || []), h('p', { class: 'mp-foot' }, t('models.window', { h: S.windowHours })));
    place();
    if (focused != null) {
      const match = [...pop.sheet.querySelectorAll('button')].find(b => b.dataset.value === focused);
      (match || pop.sheet.querySelector('.mp-row.active'))?.focus({ preventScroll: true });
    }
  }

  function place() {
    if (!pop || isMobile()) return;
    const s = pop.sheet.style;
    s.top = s.bottom = s.maxHeight = '';
    const r = chip.getBoundingClientRect();
    const w = pop.sheet.offsetWidth; const hgt = pop.sheet.offsetHeight;
    s.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    const above = r.top > hgt + 16 || r.top > innerHeight - r.bottom;
    const space = (above ? r.top : innerHeight - r.bottom) - 16;
    if (hgt > space) s.maxHeight = `${Math.max(0, space)}px`;
    if (above) { s.bottom = `${innerHeight - r.top + 8}px`; s.transformOrigin = 'bottom left'; }
    else { s.top = `${r.bottom + 8}px`; s.transformOrigin = 'top left'; }
  }

  function openPop() {
    if (pop || !S.models.length) return;
    const layer = h('div', { class: 'mp-layer', onpointerdown: (e) => { if (e.target === layer) { e.preventDefault(); closePop(); } } });
    const sheet = h('div', { class: 'mp-pop', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('models.title') });
    layer.append(sheet);
    document.body.append(layer);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closePop(); }
      if (e.key !== 'Tab') return;
      const buttons = [...sheet.querySelectorAll('button:not([disabled])')];
      const first = buttons[0], last = buttons.at(-1);
      if (!first) { e.preventDefault(); return; }
      if (document.activeElement === (e.shiftKey ? first : last) || !sheet.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', closePop);
    pop = { layer, sheet, onKey, grip: sheetGrip(closePop) };
    chip.setAttribute('aria-expanded', 'true');
    paintPop();
    (sheet.querySelector('.mp-row.active:enabled') || sheet.querySelector('button:enabled') || sheet).focus({ preventScroll: true });
  }
  function closePop() {
    if (!pop) return;
    dismissPopover(pop.layer, chip);
    document.removeEventListener('keydown', pop.onKey, true);
    removeEventListener('resize', closePop);
    pop = null;
  }

  const refresh = () => { paintChip(); paintPop(); };
  const offs = [on('quota', refresh), on('models', refresh), on('billing', refresh), on('settings', refresh), on('tick', refresh), onLang(refresh)];
  paintChip();
  return { el, refresh, open: openPop, close: closePop, destroy() { closePop(); offs.forEach(f => f()); el.remove(); } };
}
