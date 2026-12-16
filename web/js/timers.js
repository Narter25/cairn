// Device-local commands, mounted only for the current signed-in account. Store deadlines, never chat text.
import { h, icon, iconButton, button, openModal, toast, store } from './ui.js';
import { t, register, onLang, getLang } from './i18n.js';
import { S, navigate, updateSettings, emit } from './state.js';
import { parseCommand, countdown, durationMs, atTime, supportsDeviceActions } from './commands.js';
import { timerAlert, primeChime } from './notify.js';

register({
  en: {
    'device.timerError': 'Enter a duration between 1 second and 24 hours.',
    'timer.backgroundOn': 'New chats show the landscape until your first message.', 'timer.backgroundOff': 'Chat background hidden',
    'device.hint': 'For alerts outside Cairn, try “Set a system timer for 10 minutes” or “Wake me up at 7:30 am”.',
    'device.alarms': 'Open alarms', 'device.alarmError': 'Enter the alarm time, for example 07:30.',
    'device.unsupported': 'This action needs Cairn for Android 1.2 or later. No changes were made.',
    'device.opened': 'Request sent to Android. Check the settings in the app that opens.',
    'device.cancelled': 'Cancelled', 'device.failed': 'Android could not open this action.',
    'timer.title': 'Timers', 'timer.placeholder': '10 min or 18:30', 'timer.start': 'Start',
    'timer.hint': 'Try “set a timer for 10 minutes” in chat. Timers run on this device. Closing or suspending Cairn can delay alerts.',
    'timer.error': 'Enter 1 second to 24 hours, or a local time like 18:30.',
    'timer.started': 'Timer set for {time} on this device. Keep Cairn open for alerts.',
    'timer.pause': 'Pause', 'timer.resume': 'Resume', 'timer.cancel': 'Cancel timer',
    'timer.paused': 'Paused', 'timer.done': 'Time’s up', 'timer.active': 'Timer ends at {time}',
    'timer.empty': 'No active timer', 'timer.choose': 'Select a timer', 'timer.limit': 'Remove a timer before adding another.',
    'timer.changed': 'Timer updated', 'timer.stopped': 'Timer cancelled', 'timer.theme': 'Theme updated',
    'timer.memory': 'Storage unavailable. Timers will be lost on reload.', 'timer.minute': '{n} min'
  },
  ru: {
    'device.timerError': 'Укажите длительность от 1 секунды до 24 часов.',
    'timer.backgroundOn': 'В новых чатах пейзаж виден до первого сообщения.', 'timer.backgroundOff': 'Фон чатов выключен',
    'device.hint': 'Для сигнала при закрытом Cairn скажите «Поставь системный таймер на 10 минут» или «Разбуди меня в 7:30».',
    'device.alarms': 'Открыть будильники', 'device.alarmError': 'Укажите время будильника, например 07:30.',
    'device.unsupported': 'Для этой команды нужен Cairn для Android версии 1.2 или новее. Ничего не изменилось.',
    'device.opened': 'Запрос передан Android. Проверьте параметры в открывшемся приложении.',
    'device.cancelled': 'Действие отменено', 'device.failed': 'Android не удалось открыть нужное приложение.',
    'timer.title': 'Таймеры', 'timer.placeholder': '10 мин или 18:30', 'timer.start': 'Запустить',
    'timer.hint': 'Напишите в чате «Поставь таймер на 10 минут». Таймеры работают на этом устройстве. Если закрыть или приостановить Cairn, сигнал может опоздать.',
    'timer.error': 'Введите время от 1 секунды до 24 часов или местное время, например 18:30.',
    'timer.started': 'Таймер на этом устройстве сработает в {time}. Оставьте Cairn открытым для сигнала.',
    'timer.pause': 'Приостановить', 'timer.resume': 'Продолжить', 'timer.cancel': 'Отменить таймер',
    'timer.paused': 'На паузе', 'timer.done': 'Время вышло', 'timer.active': 'Окончание в {time}',
    'timer.empty': 'Нет активного таймера', 'timer.choose': 'Выберите таймер', 'timer.limit': 'Удалите один из таймеров, чтобы добавить новый.',
    'timer.changed': 'Таймер обновлён', 'timer.stopped': 'Таймер отменён', 'timer.theme': 'Тема изменена',
    'timer.memory': 'Хранилище недоступно. После перезагрузки таймеры пропадут.', 'timer.minute': '{n} мин'
  }
});

// The shell intercepts this reserved prompt before rendering its native confirmation dialog.
// No user text or model output crosses this boundary. An opened intent is not proof of an alarm.
function requestDevice(action) {
  if (!supportsDeviceActions(navigator.userAgent)) return t('device.unsupported');
  try {
    const response = window.prompt(`cairn-device:${action}`, '');
    if (response === 'opened') return t('device.opened');
    if (response === 'cancelled' || response === null) return t('device.cancelled');
  } catch { /* action unavailable */ }
  return t('device.failed');
}

let current;
export function runCommand(text, { live = false } = {}) {
  const cmd = parseCommand(text);
  if (!cmd || !current) return null;
  if (cmd.type === 'device') return requestDevice(cmd.action);
  if (cmd.type === 'invalidAlarm') return t('device.alarmError');
  if (cmd.type === 'invalidDeviceTimer') return t('device.timerError');
  if (cmd.type === 'background') {
    updateSettings({ chatBackground: cmd.value });
    return t(cmd.value ? 'timer.backgroundOn' : 'timer.backgroundOff');
  }
  if (cmd.type === 'theme') { updateSettings({ theme: cmd.value }); return t('timer.theme'); }
  if (cmd.type === 'artifacts' || cmd.type === 'settings') {
    if (live) return null;
    if (cmd.type === 'settings') emit('settings:open');
    else navigate('/artifacts');
    return '';
  }
  return current.handle(cmd, live);
}

const localTime = due => new Date(due).toLocaleTimeString(getLang(), {
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  ...(new Date(due).toDateString() === new Date().toDateString() ? {} : { day: 'numeric', month: 'short' })
});
const remaining = a => a.paused ?? Math.max(0, a.due - Date.now());

export function mountTimers() {
  const key = `cairn.timers.${S.user.id}`;
  const read = () => {
    const rows = store.get(key);
    return Array.isArray(rows) ? rows.filter(a => a && Number.isFinite(a.due) && (a.paused == null || Number.isFinite(a.paused))).slice(0, 8) : [];
  };
  let items = read(); let panel; let list; let timeout;
  const label = h('span');
  const el = h('button', { type: 'button', class: 'timer-toggle', 'aria-haspopup': 'dialog', onclick: open }, icon('clock', { size: 19 }), label);
  const clocks = new Map();

  function save() {
    store.set(key, items);
    if (!Array.isArray(store.get(key))) toast(t('timer.memory'), { type: 'error' });
  }
  function change(a, type) {
    if (type === 'cancel') items = items.filter(v => v !== a);
    else if (type === 'pause' && remaining(a) > 0) a.paused = remaining(a);
    else if (type === 'resume' && a.paused) { a.due = Date.now() + a.paused; delete a.paused; primeChime(); }
    save(); refresh();
  }
  function refresh() {
    el.title = t('timer.title');
    clocks.clear();
    if (list) list.replaceChildren(...items.map(a => {
      const ms = remaining(a);
      const time = h('b', null, countdown(ms));
      clocks.set(a, time);
      const action = a.paused ? 'resume' : 'pause';
      return h('div', { class: 'timer-row' },
        h('div', { class: 'grow' }, time, h('small', null, !ms ? t('timer.done') : a.paused ? t('timer.paused') : t('timer.active', { time: localTime(a.due) }))),
        ms > 0 && iconButton(a.paused ? 'play' : 'pause', { title: t(`timer.${action}`), onclick: () => change(a, action) }),
        iconButton(ms ? 'x' : 'check', { title: ms ? t('timer.cancel') : t('common.done'), onclick: () => change(a, 'cancel') }));
    }));
    tick();
  }
  function tick() {
    clearTimeout(timeout);
    const due = items.filter(a => !a.paused && !a.done && a.due <= Date.now());
    if (due.length) {
      // A foreground tab may already have announced this deadline while this tab slept.
      const saved = read();
      const ring = due.some(a => !saved.some(b => b.due === a.due && b.done));
      due.forEach(a => { a.done = true; });
      save();
      if (ring) timerAlert(t('timer.done'));
      refresh(); return;
    }
    const running = items.filter(a => !a.paused && !a.done);
    const next = Math.min(...running.map(remaining));
    const finished = !running.length && items.some(a => a.done);
    el.classList.toggle('has-time', !!items.length);
    el.classList.toggle('finished', finished);
    label.textContent = finished ? t('timer.done') : running.length ? countdown(next) : items.length ? t('timer.paused') : t('timer.title');
    el.setAttribute('aria-label', items.length ? `${t('timer.title')}, ${label.textContent}` : t('timer.title'));
    for (const [a, clock] of clocks) clock.textContent = countdown(remaining(a));
    if (running.length) timeout = setTimeout(tick, Math.min(1000, next + 5));
  }
  function start(due) {
    if (items.length >= 8) return t('timer.limit');
    primeChime();
    items.push({ due });
    save(); refresh();
    return t('timer.started', { time: localTime(due) });
  }
  function open() {
    if (panel) return;
    list = h('div', { class: 'timer-list' });
    const input = h('input', { class: 'input', placeholder: t('timer.placeholder'), 'aria-label': t('timer.placeholder'), maxlength: 60, autocomplete: 'off' });
    const error = h('span', { class: 'timer-error', role: 'alert' });
    const form = h('form', { class: 'timer-form', onsubmit(e) {
      e.preventDefault();
      const value = input.value.toLowerCase().trim();
      const now = Date.now();
      const ms = durationMs(value);
      const due = ms ? now + ms : atTime(value, now);
      if (!due || items.length >= 8) { error.textContent = t(!due ? 'timer.error' : 'timer.limit'); return; }
      start(due); input.value = ''; error.textContent = '';
    } }, input, button(t('timer.start'), { type: 'submit', variant: 'primary' }));
    const quick = h('div', { class: 'timer-quick' }, [5, 10, 25].map(n => button(t('timer.minute', { n }), {
      onclick: () => { input.value = t('timer.minute', { n }); input.focus(); }
    })));
    panel = openModal({ title: t('timer.title'), size: 'narrow', content: [list, form, error, quick, h('p', { class: 'timer-hint' }, t('timer.hint')),
      supportsDeviceActions(navigator.userAgent) && h('div', { class: 'timer-system' },
        h('p', { class: 'timer-hint' }, t('device.hint')),
        button(t('device.alarms'), { onclick: () => toast(requestDevice('alarms')) }))],
      onClose() { panel = list = null; clocks.clear(); } });
    refresh();
  }
  function handle(cmd, live) {
    if (cmd.type === 'start') return start(cmd.due);
    if (cmd.type === 'invalid') return t('timer.error');
    if (cmd.type === 'list') {
      if (!live) { open(); return ''; }
      return items.map(a => a.done ? t('timer.done') : countdown(remaining(a))).join(', ') || t('timer.empty');
    }
    const eligible = items.filter(a => cmd.type === 'cancel' || (!a.done && !!a.paused === (cmd.type === 'resume')));
    if (!eligible.length) return t('timer.empty');
    if (eligible.length > 1) { if (!live) open(); return t('timer.choose'); }
    change(eligible[0], cmd.type);
    return t(cmd.type === 'cancel' ? 'timer.stopped' : 'timer.changed');
  }
  function sync(e) {
    if (e.key !== key && e.key !== null) return;
    items = read(); refresh();
  }
  const off = onLang(refresh);
  window.addEventListener('storage', sync);
  document.addEventListener('visibilitychange', tick);
  current = { handle };
  refresh();
  return { el, open, destroy() {
    current = null; panel?.close(); off(); clearTimeout(timeout);
    window.removeEventListener('storage', sync);
    document.removeEventListener('visibilitychange', tick);
  } };
}
