// Model picker: a button inside the composer that opens a popover (bottom sheet on phones) with the four families,
// their remaining messages / reset countdown and the reasoning-effort control.
import { h, icon, svg, segmented, isMobile, sheetGrip, dismissPopover } from '../ui.js';
import { register, t, onLang, getLang, fmtDuration } from '../i18n.js';
import { S, on, updateSettings, quotaView, currentModelId, currentEffort, modelById, modelLocked } from '../state.js';
import { openPlans, planLabelFor } from './billing.js';

register({
  en: {
    'models.heading': 'Models', 'models.balance': 'Remaining',
    'models.latest': 'Current', 'models.previous': 'Previous', 'models.generation': 'Generation',
    'models.title': 'Model and reasoning', 'models.effort': 'Reasoning effort', 'models.tier': 'Tier {n} of 4', 'models.vision': 'Understands images',
    'models.no_key': 'Not configured on the server', 'models.left': '{left} of {limit} left', 'models.resets_in': 'Resets in {time}',
    'models.used_up': 'Limit reached', 'models.window': 'Versions in each family share one {h}-hour limit.',
    'models.effort.auto': 'Auto', 'models.effort.low': 'Low', 'models.effort.medium': 'Medium', 'models.effort.high': 'High', 'models.effort.max': 'Max',
    'models.hint.auto': 'Cairn decides how much to think for each message.', 'models.hint.low': 'Fastest. Light reasoning.',
    'models.hint.medium': 'A balance of speed and depth.', 'models.hint.high': 'Deeper reasoning, slower answers.', 'models.hint.max': 'The longest reasoning, for hard problems.'
  },
  ru: {
    'models.heading': 'Модели', 'models.balance': 'Осталось',
    'models.latest': 'Текущие', 'models.previous': 'Предыдущие', 'models.generation': 'Поколение',
    'models.title': 'Модель и рассуждение', 'models.effort': 'Глубина рассуждений', 'models.tier': 'Уровень {n} из 4', 'models.vision': 'Понимает изображения',
    'models.no_key': 'Пока не настроена', 'models.left': 'осталось {left} из {limit}', 'models.resets_in': 'Обновится через {time}',
    'models.used_up': 'Лимит исчерпан', 'models.window': 'У всех версий одной модели общий лимит на {h} ч.',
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

let menuId = 0;
/** Browsing a generation never changes the model used to send a message. The two
 * views (composer and settings) share navigation, but keep their own selection. */
export function generationTabs(list, selected, repaint) {
  const versions = [...new Set(S.previousModels.map(m => m.version))]
    .sort((a,b) => b.localeCompare(a, 'en', { numeric: true }));
  if (!versions.length) return { el: list, profiles: () => S.models };
  const prefix = 'model-generations-' + ++menuId;
  const previous = S.previousModels.find(m => m.id === selected);
  let version = previous?.version || versions[0];
  let index = previous ? 1 : 0;
  const currentVersions = [...new Set(S.models.map(m => m.version))];
  const label = t('models.generation');
  const names = [currentVersions.length === 1 ? label + ' ' + currentVersions[0] : t('models.latest'), t('models.previous')];
  const tabs = h('div', { class: 'mg-tabs', role: 'tablist', 'aria-label': label });
  const panels = names.map((name, i) => {
    const id = prefix + '-' + i;
    tabs.append(h('button', { type: 'button', role: 'tab', id, 'aria-controls': id + '-panel',
      dataset: { generation: i ? 'previous' : 'current' }, onclick: () => activate(i) }, name));
    return h('div', { id: id + '-panel', role: 'tabpanel', 'aria-labelledby': id });
  });
  const levels = segmented({ options: versions.map(v => ({ value: v, label: v })),
    label, value: version, onChange: v => { if (v !== version) { version = v; repaint(); } } });
  panels[1].append(h('div', { class: 'mg-versions' }, h('span', null, label), levels));
  const el = h('div', { class: 'mg-browser' }, tabs, panels);
  function show() {
    tabs.style.setProperty('--tab', index);
    panels.forEach((panel, i) => {
      tabs.children[i].setAttribute('aria-selected', String(i === index));
      tabs.children[i].tabIndex = i === index ? 0 : -1;
      panel.hidden = i !== index;
    });
    panels[index].append(list);
  }
  function activate(i) {
    if (i === index) return;
    index = i; show(); repaint();
  }
  tabs.addEventListener('keydown', e => {
    const i = { ArrowRight: 1-index, ArrowLeft: 1-index, Home: 0, End: 1 }[e.key];
    if (!Number.isInteger(i)) return;
    e.preventDefault(); activate(i); tabs.children[i].focus({ preventScroll: true });
  });
  show();
  return { el, profiles: () => index ? S.previousModels.filter(m => m.version === version) : S.models };
}

export function createModelPicker({ getChat, onChange } = {}) {
  const chip = h('button', { type: 'button', class: 'mp-chip', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => (pop ? closePop() : openPop()) });
  const el = h('div', { class: 'model-picker' }, chip);
  const caption = h('span', { class: 'mp-caption' });
  chip.append(icon('layers', { size: 19, cls: 'mp-compact' }), caption, icon('chevron-down', { size: 16 }));
  let chipKey = '';
  let pop = null;

  const current = () => {
    const chat = getChat?.() || null;
    const id = currentModelId(chat);
    return { id, model: modelById(id), effort: currentEffort(id, chat) };
  };

  function paintChip() {
    const { model, effort } = current();
    if (!model) { chip.hidden = true; return; }
    chip.hidden = false;
    const q = quotaView(model.id);
    const locked = modelLocked(model);
    chip.classList.toggle('blocked', q.blocked || locked);
    chip.title = t('models.title');
    chip.setAttribute('aria-label', `${chip.title} · ${model.label} · ${t(`models.effort.${effort}`)}`);
    const key = [chip.getAttribute('aria-label'), locked, q.blocked].join('|');
    if (key === chipKey) return;
    const previous = caption.firstElementChild;
    const next = h('span', { class: 'mp-caption-text' },
      h('span', { class: 'mp-name' }, model.label),
      effort !== 'auto' && h('span', { class: 'mp-effort' }, t(`models.effort.${effort}`)),
      locked && h('span', { class: 'mp-warn', title: t('models.locked', { plan: planLabelFor(model.family) }) }, icon('lock', { size: 14 })),
      !locked && q.blocked && h('span', { class: 'mp-warn', title: t('models.used_up') }, icon('alert', { size: 14 })));
    caption.replaceChildren(next);
    if (previous && chip.isConnected) {
      previous.classList.add('outgoing');
      previous.setAttribute('aria-hidden', 'true');
      next.classList.add('incoming');
      caption.append(previous);
      previous.addEventListener('animationend', () => previous.remove(), { once: true });
    }
    chipKey = key;
  }

  function choose(patch) {
    const cur = current();
    const model = patch.model || cur.id;
    const m = modelById(model);
    if (!m) return;
    let effort = patch.effort || cur.effort;
    if (!m.efforts?.includes(effort)) effort = m.defaultEffort || 'auto';
    if (cur.id === model && cur.effort === effort) return;
    onChange?.({ model, effort });
    updateSettings({ model, effort });
  }

  /** A locked model: show the plans, and select the model once the plan is active. */
  function unlock(m) {
    closePop();
    openPlans({ family: m.family, model: m.label, onUnlocked: () => choose({ model: m.id }) });
  }


  // Keep the row nodes and the active control in place across selection changes.
  function moveHighlight() {
    if (!pop) return;
    const row = pop.list.querySelector('.active');
    pop.list.classList.toggle('has-selection', !!row);
    if (!row) return;
    pop.list.style.setProperty('--row-y', `${row.offsetTop}px`);
    pop.list.style.setProperty('--row-height', `${row.offsetHeight}px`);
  }

  function paintSelection() {
    if (!pop) return;
    const { id, effort, model } = current();
    for (const row of pop.list.children) {
      const active = row.dataset.model === id;
      row.classList.toggle('active', active);
      row.setAttribute('aria-checked', String(active));
    }
    moveHighlight();
    const levels = model?.efforts || [];
    const key = levels.join('/') + getLang();
    if (pop.levels !== key) {
      pop.control = segmented({ options: levels.map(e => ({ value: e, label: t(`models.effort.${e}`) })), value: effort, label: t('models.effort'), onChange: v => choose({ effort: v }) });
      pop.options.replaceChildren(h('div', { class: 'mp-label' }, t('models.effort')), pop.control, pop.hint);
      pop.options.hidden = !levels.length;
      pop.levels = key;
    }
    pop.control.set(effort);
    pop.options.firstElementChild.textContent = t('models.effort') +
      (model && !pop.list.classList.contains('has-selection') ? ' · ' + model.label : '');
    const hint = t(`models.hint.${effort}`);
    if (pop.hint.textContent !== hint) pop.hint.replaceChildren(h('span', null, hint));
  }

  function paintRows() {
    if (!pop) return;
    const focused = pop.list.contains(document.activeElement) && document.activeElement.dataset.model;
    const rows = pop.tabs.profiles().map((m, i) => {
      const q = quotaView(m.id);
      const locked = modelLocked(m);
      const frac = q.limit ? q.remaining / q.limit : 0;
      return h('button', {
        type: 'button', dataset: { model: m.id }, style: { '--order': i }, class: ['mp-row', q.blocked && !locked && 'blocked', locked && 'locked'], role: 'radio', disabled: !m.configured,
        onclick: () => (locked ? unlock(m) : choose({ model: m.id }))
      },
        h('span', { class: 'mp-main' },
          h('span', { class: 'mp-top' }, gems(m.tier), h('b', null, m.label), locked && h('span', { class: 'mp-lock', title: t('models.locked', { plan: planLabelFor(m.family) }) }, icon('lock', { size: 13 })), m.vision && h('span', { class: 'mp-eye', title: t('models.vision') }, icon('eye', { size: 14 })),
            icon('check', { size: 16, cls: 'mp-check' })),
          h('span', { class: 'mp-tagline' }, m.tagline?.[getLang()] || m.tagline?.en || '')),
        h('span', { class: 'mp-side' },
          !m.configured ? h('span', { class: 'mp-note' }, t('models.no_key'))
            : locked ? h('span', { class: 'mp-note plan' }, t('models.locked', { plan: planLabelFor(m.family) }))
            : [h('span', { class: ['mp-note', q.blocked && 'bad'], title: t('models.left', { left: q.remaining, limit: q.limit }) },
                q.blocked ? t('models.resets_in', { time: untilReset(q) }) : `${q.remaining} / ${q.limit}`),
              h('span', { class: ['progress', frac <= 0.2 && 'warn', q.blocked && 'danger'], style: { '--p': `${Math.round(frac * 100)}%` } }, h('i'))]));
    });
    pop.list.replaceChildren(...rows);
    paintSelection();
    place();
    if (focused) rows.find(row => row.dataset.model === focused)?.focus({ preventScroll: true });
  }

  function paintPop(latest = false) {
    if (!pop) return;
    pop.list.setAttribute('aria-label', t('models.title'));
    pop.sheet.setAttribute('aria-label', t('models.title'));
    const heading = h('div', { class: 'mp-heading' }, h('h2', null, t('models.heading')), h('span', null, t('models.balance')));
    pop.tabs = generationTabs(pop.list, latest ? null : current().id, paintRows);
    pop.sheet.replaceChildren(pop.grip, heading, pop.tabs.el, pop.options, h('p', { class: 'mp-foot' }, t('models.window', { h: S.windowHours })));
    paintRows();
  }

  function place() {
    if (!pop) return;
    const s = pop.sheet.style;
    if (isMobile()) { s.top = s.bottom = s.left = s.maxHeight = s.transformOrigin = ''; return; }
    s.top = s.bottom = s.maxHeight = '';
    const r = chip.getBoundingClientRect();
    const w = pop.sheet.offsetWidth; const hgt = pop.sheet.offsetHeight;
    s.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    const above = r.top > hgt + 16 || r.top > innerHeight - r.bottom;
    const space = (above ? r.top : innerHeight - r.bottom) - 16;
    // On the start screen the composer sits near the middle. Let the full
    // catalogue open beside it instead of clipping the lower rows at the chip.
    if (S.previousModels.length && hgt > space) {
      const right = innerWidth - r.right >= w + 20;
      const left = r.left >= w + 20;
      if (right || left) s.left = `${right ? r.right + 12 : r.left - w - 12}px`;
      s.top = `${Math.max(8, Math.min((r.top + r.bottom - hgt) / 2, innerHeight - hgt - 8))}px`;
      s.transformOrigin = right ? 'left center' : left ? 'right center' : 'center';
      return;
    }
    if (hgt > space) s.maxHeight = `${Math.max(0, space)}px`;
    if (above) { s.bottom = `${innerHeight - r.top + 8}px`; s.transformOrigin = 'bottom left'; }
    else { s.top = `${r.bottom + 8}px`; s.transformOrigin = 'top left'; }
  }

  function openPop({ latest = false } = {}) {
    if (pop || !S.models.length) return;
    const layer = h('div', { class: 'mp-layer', onpointerdown: (e) => { if (e.target === layer) { e.preventDefault(); closePop(); } } });
    const sheet = h('div', { class: 'mp-pop opening', role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-label': t('models.title') });
    sheet.addEventListener('animationend', e => {
      if (e.target === sheet) sheet.classList.remove('opening');
    });
    layer.append(sheet);
    document.body.append(layer);
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closePop(); }
      if (e.key !== 'Tab') return;
      const buttons = [...sheet.querySelectorAll('button:enabled')].filter(b => b.tabIndex >= 0 && b.offsetParent);
      const first = buttons[0], last = buttons.at(-1);
      if (!first) { e.preventDefault(); return; }
      if (document.activeElement === (e.shiftKey ? first : last) || !sheet.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    // A mobile keyboard may be closing while this sheet opens.
    addEventListener('resize', place);
    const list = h('div', { class: 'mp-list', role: 'radiogroup' });
    const observer = new ResizeObserver(moveHighlight);
    pop = { layer, sheet, onKey, list, observer, grip: sheetGrip(closePop), options: h('div', { class: 'mp-options' }), hint: h('p', { class: 'mp-hint' }) };
    observer.observe(list);
    chip.setAttribute('aria-expanded', 'true');
    paintPop(latest);
    (sheet.querySelector('.mp-row.active:enabled') || sheet.querySelector('[aria-selected="true"]') || sheet.querySelector('button:enabled') || sheet).focus({ preventScroll: true });
  }
  function closePop() {
    if (!pop) return;
    dismissPopover(pop.layer, chip);
    document.removeEventListener('keydown', pop.onKey, true);
    removeEventListener('resize', place);
    pop.observer.disconnect();
    pop = null;
  }

  const refresh = () => { paintChip(); paintSelection(); };
  const rebuild = () => { paintChip(); paintPop(); };
  const refreshRows = () => { paintChip(); paintRows(); };
  const offs = [on('quota', refreshRows), on('models', rebuild), on('billing', refreshRows), on('settings', refresh), on('tick', refreshRows), onLang(rebuild)];
  paintChip();
  return { el, refresh, open: openPop, close: closePop, destroy() { closePop(); offs.forEach(f => f()); el.remove(); } };
}
