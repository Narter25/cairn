// Interface language (English by default, Russian on switch) + formatting helpers.
// Every module registers its own strings with register({ en: {...}, ru: {...} }) using keys prefixed by
// its area ("chat.", "settings."...), so parallel work never edits the same dictionary.
const dict = { en: {}, ru: {} };
let lang = 'en';
const listeners = new Set();

export function register(strings) {
  for (const l of ['en', 'ru']) Object.assign(dict[l], strings[l] || {});
}

export const getLang = () => lang;
export function setLang(l) {
  const next = l === 'ru' ? 'ru' : 'en';
  if (next === lang && document.documentElement.lang === next) return;
  lang = next;
  document.documentElement.lang = next;
  for (const fn of [...listeners]) { try { fn(next); } catch (e) { console.error(e); } }
}
/** Subscribe to language changes; returns an unsubscribe function. */
export function onLang(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** t('key', {name: 'x'}) replaces {name}. Unknown keys fall back to English, then to the key itself. */
export function t(key, params) {
  let s = dict[lang][key] ?? dict.en[key] ?? key;
  if (params) s = s.replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? ''));
  return s;
}
/** Plural-aware: tn('chat.messages', 3) looks up chat.messages.one / .few / .many / .other. */
export function tn(key, n, params = {}) {
  const cat = new Intl.PluralRules(lang).select(n);
  const s = dict[lang][`${key}.${cat}`] ?? dict[lang][`${key}.other`] ?? dict.en[`${key}.${cat}`] ?? dict.en[`${key}.other`] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k === 'n' ? String(n) : (params[k] ?? '')));
}

// ───────────── formatting ─────────────
const loc = () => (lang === 'ru' ? 'ru-RU' : 'en-US');
export const fmtNumber = (n) => new Intl.NumberFormat(loc()).format(n);
export const fmtDate = (ts, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => new Intl.DateTimeFormat(loc(), opts).format(ts);
export const fmtClock = (ts) => new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit' }).format(ts);
export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  const u = lang === 'ru' ? ['Б', 'КБ', 'МБ', 'ГБ'] : ['B', 'KB', 'MB', 'GB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
/** 45 s · 3 min · 2 h 10 min  (time left until something, or how long something took) */
export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t('time.s', { n: s });
  const m = Math.round(s / 60);
  if (m < 60) return t('time.min', { n: m });
  const h = Math.floor(m / 60); const r = m % 60;
  return r ? t('time.hmin', { h, m: r }) : t('time.h', { n: h });
}
/** "Today" / "Yesterday" / "12 Nov" bucket labels for the chat list. */
export function dayBucket(ts, now = Date.now()) {
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const day = 864e5;
  if (ts >= d0.getTime()) return 'today';
  if (ts >= d0.getTime() - day) return 'yesterday';
  if (ts >= d0.getTime() - 7 * day) return 'week';
  if (ts >= d0.getTime() - 30 * day) return 'month';
  return 'older';
}

// ───────────── shared strings (areas register their own) ─────────────
register({
  en: {
    'common.cancel': 'Cancel', 'common.save': 'Save', 'common.delete': 'Delete', 'common.close': 'Close', 'common.copy': 'Copy', 'common.copied': 'Copied',
    'common.rename': 'Rename', 'common.pin': 'Pin', 'common.unpin': 'Unpin', 'common.share': 'Share', 'common.send': 'Send', 'common.stop': 'Stop',
    'common.back': 'Back', 'common.continue': 'Continue', 'common.retry': 'Try again', 'common.loading': 'Loading…', 'common.ok': 'OK', 'common.yes': 'Yes',
    'common.no': 'No', 'common.search': 'Search', 'common.settings': 'Settings', 'common.logout': 'Sign out', 'common.download': 'Download', 'common.edit': 'Edit',
    'common.open': 'Open', 'common.add': 'Add', 'common.remove': 'Remove', 'common.done': 'Done', 'common.next': 'Next', 'common.more': 'More', 'common.on': 'On', 'common.off': 'Off',
    'common.auto': 'Auto', 'common.error': 'Something went wrong', 'common.new_chat': 'New chat', 'common.untitled': 'New chat', 'common.you': 'You',
    'time.s': '{n} s', 'time.min': '{n} min', 'time.h': '{n} h', 'time.hmin': '{h} h {m} min',
    'bucket.today': 'Today', 'bucket.yesterday': 'Yesterday', 'bucket.week': 'Previous 7 days', 'bucket.month': 'Previous 30 days', 'bucket.older': 'Older', 'bucket.pinned': 'Pinned',
    'err.network': 'No connection to the server. Check your network and try again.',
    'err.unauthorized': 'Please sign in again.',
    'err.forbidden': 'You are not allowed to do that.',
    'err.not_found': 'Not found.',
    'err.rate_limited': 'Too many requests. Please wait a moment.',
    'err.too_large': 'That is too large.',
    'err.storage_full': 'Your file storage is full. Delete some chats or files first.',
    'err.server_full': 'The server is out of space right now. Please try again later.',
    'err.internal': 'The server had a problem. Try again in a moment.',
    'err.generic': 'Something went wrong',
    'err.bad_credentials': 'Wrong username or password.',
    'err.locked': 'Too many attempts. Try again later.',
    'err.weak_password': 'Use at least 8 characters and avoid obvious passwords.',
    'err.bad_username': 'Username: 3–24 characters, letters, digits, dot, dash or underscore.',
    'err.username_taken': 'This username is taken.',
    'err.email_taken': 'This e-mail is already registered.',
    'err.bad_email': 'Enter a valid e-mail address.',
    'err.bad_birth': 'Enter a valid date of birth.',
    'err.too_young': 'You are too young to create an account.',
    'err.bad_code': 'The code is wrong or has expired.',
    'err.too_soon': 'Please wait a little before asking for another code.',
    'err.email_unverified': 'Confirm your e-mail address to continue.',
    'err.mail_failed': 'We could not send the e-mail. Check the address and try again in a minute; if it keeps failing, tell the administrator.',
    'err.mail_off': 'E-mail is not set up on this server, so no code can be sent. Ask the administrator to confirm your address.',
    'err.mail_limit': 'Too many e-mails were sent just now. Try again in a little while.',
    'err.registration_closed': 'Registration is closed on this server.',
    'err.limit': 'You have used all messages for this model for now.',
    'err.busy': 'The assistant is still answering in this chat.',
    'err.engines_busy': 'This model is busy right now. Try again in a minute or pick another model.',
    'err.not_configured': 'This model is not configured on the server yet.',
    'err.provider_error': 'Could not get a reply. Please retry.',
    'err.asr_failed': 'Could not transcribe the audio. Please try again.',
    'err.interrupted': 'The reply was interrupted before it finished.',
    'err.tts_unavailable': 'Speech is not configured on the server.',
    'err.asr_unavailable': 'Speech recognition is not configured on the server.',
    'err.empty': 'Write a message or attach a file.',
    'err.bad_attachment': 'An attached file is no longer available. Attach it again.'
  },
  ru: {
    'common.cancel': 'Отмена', 'common.save': 'Сохранить', 'common.delete': 'Удалить', 'common.close': 'Закрыть', 'common.copy': 'Копировать', 'common.copied': 'Скопировано',
    'common.rename': 'Переименовать', 'common.pin': 'Закрепить', 'common.unpin': 'Открепить', 'common.share': 'Поделиться', 'common.send': 'Отправить', 'common.stop': 'Остановить',
    'common.back': 'Назад', 'common.continue': 'Продолжить', 'common.retry': 'Повторить', 'common.loading': 'Загрузка…', 'common.ok': 'Ок', 'common.yes': 'Да',
    'common.no': 'Нет', 'common.search': 'Поиск', 'common.settings': 'Настройки', 'common.logout': 'Выйти', 'common.download': 'Скачать', 'common.edit': 'Изменить',
    'common.open': 'Открыть', 'common.add': 'Добавить', 'common.remove': 'Убрать', 'common.done': 'Готово', 'common.next': 'Далее', 'common.more': 'Ещё', 'common.on': 'Вкл', 'common.off': 'Выкл',
    'common.auto': 'Авто', 'common.error': 'Что-то пошло не так', 'common.new_chat': 'Новый чат', 'common.untitled': 'Новый чат', 'common.you': 'Вы',
    'time.s': '{n} с', 'time.min': '{n} мин', 'time.h': '{n} ч', 'time.hmin': '{h} ч {m} мин',
    'bucket.today': 'Сегодня', 'bucket.yesterday': 'Вчера', 'bucket.week': 'Предыдущие 7 дней', 'bucket.month': 'Предыдущие 30 дней', 'bucket.older': 'Ранее', 'bucket.pinned': 'Закреплённые',
    'err.network': 'Нет связи с сервером. Проверьте сеть и повторите.',
    'err.unauthorized': 'Войдите снова.',
    'err.forbidden': 'Это действие недоступно.',
    'err.not_found': 'Не найдено.',
    'err.rate_limited': 'Слишком много запросов. Подождите немного.',
    'err.too_large': 'Слишком большой размер.',
    'err.storage_full': 'Хранилище файлов заполнено. Удалите часть чатов или файлов.',
    'err.server_full': 'На сервере сейчас нет места. Попробуйте позже.',
    'err.internal': 'На сервере произошла ошибка. Повторите чуть позже.',
    'err.generic': 'Что-то пошло не так',
    'err.bad_credentials': 'Неверное имя пользователя или пароль.',
    'err.locked': 'Слишком много попыток. Попробуйте позже.',
    'err.weak_password': 'Минимум 8 символов, без очевидных паролей.',
    'err.bad_username': 'Имя: 3–24 символа — буквы, цифры, точка, дефис или подчёркивание.',
    'err.username_taken': 'Это имя уже занято.',
    'err.email_taken': 'Этот e-mail уже зарегистрирован.',
    'err.bad_email': 'Введите корректный e-mail.',
    'err.bad_birth': 'Укажите корректную дату рождения.',
    'err.too_young': 'Для создания аккаунта вы слишком молоды.',
    'err.bad_code': 'Код неверен или истёк.',
    'err.too_soon': 'Подождите немного перед повторным запросом кода.',
    'err.email_unverified': 'Подтвердите e-mail, чтобы продолжить.',
    'err.mail_failed': 'Не удалось отправить письмо. Проверьте адрес и повторите через минуту; если не получается, сообщите администратору.',
    'err.mail_off': 'Почта на этом сервере не настроена, поэтому код отправить нельзя. Попросите администратора подтвердить ваш адрес.',
    'err.mail_limit': 'Сейчас отправлено слишком много писем. Попробуйте чуть позже.',
    'err.registration_closed': 'Регистрация на этом сервере закрыта.',
    'err.limit': 'Сообщения для этой модели пока закончились.',
    'err.busy': 'Ассистент ещё отвечает в этом чате.',
    'err.engines_busy': 'Эта модель сейчас занята. Повторите через минуту или выберите другую модель.',
    'err.not_configured': 'Эта модель ещё не настроена на сервере.',
    'err.provider_error': 'Не удалось получить ответ. Повторите запрос.',
    'err.asr_failed': 'Не удалось распознать речь. Попробуйте ещё раз.',
    'err.interrupted': 'Ответ прервался, не дойдя до конца.',
    'err.tts_unavailable': 'Озвучивание не настроено на сервере.',
    'err.asr_unavailable': 'Распознавание речи не настроено на сервере.',
    'err.empty': 'Напишите сообщение или прикрепите файл.',
    'err.bad_attachment': 'Прикреплённый файл больше недоступен. Прикрепите его снова.'
  }
});

/** Human message for an API error: localized by code when we know it, otherwise the server's text. */
export function errorText(e) {
  const code = e?.code || e?.data?.code;
  if (code && dict[lang][`err.${code}`] !== undefined) return t(`err.${code}`);
  if (code && dict.en[`err.${code}`] !== undefined) return t(`err.${code}`);
  return e?.message || t('common.error');
}
