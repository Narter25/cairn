// Settings: profile · appearance · chat · voice · notifications · security · about.
// Every change is applied at once (optimistic) and saved in the background through updateSettings().
import { h, icon, iconButton, button, segmented, switchEl, avatarEl, field, toast, openModal, confirmDialog } from '../ui.js';
import { t, register, onLang, errorText, fmtDate, getLang } from '../i18n.js';
import { api } from '../api.js';
import { S, on, emit, settings, updateSettings, mergeUser, signOut, quotaView, currentModelId, currentEffort, modelById, modelLocked } from '../state.js';
import { logo } from '../logo.js';
import { speak, stopSpeaking, speakingId } from '../voice.js';
import { refreshPushState, enablePush, disablePush, sendTestPush, pushState, inApp } from '../notify.js';
import { openVerifyEmail } from './auth.js';
import { gems, generationTabs } from './models.js';
import { openPlans, planOf, planLabelFor } from './billing.js';

register({
  en: {
    'set.tab.profile': 'Profile', 'set.tab.plan': 'Plan', 'set.plan_none': 'No active plan', 'set.plan_choose': 'Choose a plan', 'set.plan_renew': 'Renew or upgrade', 'set.plan_until': 'Until {date}', 'set.plan_locked': 'Locked', 'set.plan_d': 'Topaz and Sapphire are paid. Pay in Telegram Stars; the plan switches on by itself.', 'set.tab.appearance': 'Appearance', 'set.tab.chat': 'Chat', 'set.tab.voice': 'Voice', 'set.tab.notifications': 'Notifications', 'set.tab.security': 'Security', 'set.tab.about': 'About',
    'set.saved': 'Saved', 'set.photo': 'Photo', 'set.photo_change': 'Change photo', 'set.photo_remove': 'Remove', 'set.photo_hint': 'A square crop from the middle of the picture is used.',
    'set.account': 'Account', 'set.username': 'Username', 'set.email': 'E-mail', 'set.birth': 'Date of birth', 'set.current_password': 'Current password', 'set.email_pw_hint': 'Enter your password to change the e-mail address.',
    'set.email_confirmed': 'Confirmed', 'set.email_unconfirmed': 'Not confirmed', 'set.email_pending': 'Waiting for confirmation: {email}', 'set.confirm': 'Confirm', 'set.email_sent': 'We sent a code to the new address.',
    'set.member_since': 'Member since {date}', 'set.owner': 'Owner', 'set.sign_out': 'Sign out',
    'set.language': 'Language', 'set.language_d': 'The interface language. Replies follow the language you write in.', 'set.theme': 'Theme', 'set.theme_d': 'Auto follows your device.',
    'set.background': 'Chat background', 'set.background_d': 'Show the landscape until you send the first message.',
    'set.theme.auto': 'Auto', 'set.theme.light': 'Light', 'set.theme.dark': 'Dark', 'set.glass': 'Liquid Glass', 'set.glass_d': 'Translucent buttons and panels with a soft highlight.',
    'set.perf': 'Performance', 'set.perf_d': 'Reduced effects keep animations smooth on slower devices. Auto adapts to the frame rate.', 'set.perf.auto': 'Auto', 'set.perf.on': 'Reduced', 'set.perf.off': 'Full',
    'set.font': 'Typeface of replies', 'set.font_d': 'How the assistant’s answers are set. Code and tables always use their own faces.', 'set.font.serif': 'Serif', 'set.font.sans': 'Sans', 'set.font_sample': 'A cairn is a stack of stones that marks the way. Build it one stone at a time.',
    'set.default_model': 'Model for new chats', 'set.default_model_d': 'Each chat remembers its own model. You can change it any time above the message box.', 'set.status_on': 'On', 'set.status_na': 'Unavailable',
    'set.enter': 'Enter key', 'set.enter_d': 'Auto: Enter sends on computers; on touch screens it starts a new line.', 'set.enter.auto': 'Auto', 'set.enter.on': 'Enter sends', 'set.enter.off': 'Ctrl+Enter sends',
    'set.search': 'Search the web automatically', 'set.search_d': 'When a question needs fresh facts, the assistant looks them up and shows its sources.',
    'set.voice_pick': 'Voice for read-aloud and conversations', 'set.voice_none': 'Studio voices are not available on this server, so the browser’s own voice is used.',
    'set.voice_none_owner': 'Studio voices are off. Add FISH_API_KEY to the server settings to enable them. Until then the browser’s own voice is used.', 'set.female': 'Female', 'set.male': 'Male',
    'set.preview': 'Listen', 'set.preview_stop': 'Stop', 'set.speed': 'Speaking speed', 'set.speed_d': 'Applies to read-aloud and voice conversations.', 'set.auto_send': 'Send voice messages at once', 'set.auto_send_d': 'Off: the recognised text is put in the box so you can edit it first.',
    'set.voice_loading': 'Loading voices…', 'set.voice_failed': 'Could not load the voice list.',
    'set.push': 'Push notifications', 'set.push_d': 'Get a notification when a reply is ready while this app is in the background.', 'set.push_on': 'On this device', 'set.push_unsupported': 'This browser does not support push notifications.',
    'set.push_insecure': 'Push notifications need HTTPS (or localhost). Open the app over a secure address.', 'set.push_blocked': 'Notifications are blocked for this site. Allow them in the browser settings, then try again.',
    'set.push_app_d': 'A notification when a reply is ready while the app is in the background. It works as long as Android keeps the app running.', 'set.push_app_old': 'Update the Cairn app (version 1.1 or later) to get notifications.', 'set.test_app': 'Switch to another app now: the test notification arrives in 5 seconds.',
    'set.sound': 'Sound', 'set.sound_d': 'A short chime when a reply finishes in another chat.', 'set.test_push': 'Send a test notification', 'set.test_sent': 'Test notification sent.', 'set.test_none': 'No device is subscribed yet. Turn push on first.',
    'set.signin_mail': 'Sign-in alerts', 'set.signin_mail_d': 'We e-mail you when your account is signed in to from a browser or device it has not seen before.', 'set.signin_mail_off': 'E-mail is not configured on this server, so sign-in alerts are not sent.',
    'set.factor': 'Two-factor authentication', 'set.factor_enable': 'Set up', 'set.factor_disable': 'Turn off',
    'set.factor_on': 'On. New sign-ins require your password and a one-time code.', 'set.factor_off': 'Use a code from an authenticator app as a second step.',
    'set.factor_key': 'Add this setup key to your authenticator app. Choose a time-based code (TOTP).',
    'set.factor_codes': 'Save these one-time recovery codes in a safe place. They are shown only now. Never send these codes or the key in chat.',
    'set.factor_confirm': 'Enter the six digits from your app within 10 minutes', 'set.factor_save': 'Enable protection',
    'set.factor_sessions': 'Other devices will be signed out.', 'set.factor_cancel': 'Cancel', 'set.factor_done': 'Two-factor authentication enabled.', 'set.factor_removed': 'Two-factor authentication disabled.',
    'set.password': 'Change password', 'set.new_password': 'New password', 'set.repeat_password': 'Repeat new password', 'set.password_hint': 'At least 8 characters. Other devices will be signed out.', 'set.password_mismatch': 'The passwords do not match.',
    'set.password_changed': 'Password changed. Other devices were signed out.', 'set.sessions': 'Devices', 'set.sessions_d': 'Where your account is signed in.', 'set.this_device': 'This device', 'set.revoke_others': 'Sign out other devices',
    'set.revoke_confirm': 'Sign out all other devices?', 'set.revoke_text': 'Everyone else using your account will have to sign in again.', 'set.revoked': 'Other devices were signed out.', 'set.now': 'Active now', 'set.unknown_device': 'Unknown device',
    'set.danger': 'Delete account', 'set.danger_d': 'Permanently removes your account, chats, projects and files. This cannot be undone.', 'set.delete_btn': 'Delete account…', 'set.delete_title': 'Delete your account?',
    'set.delete_text': 'All chats, projects and uploaded files will be erased for good. Enter your password to confirm.', 'set.delete_forever': 'Delete forever',
    'set.about_by': 'by {company}', 'set.version': 'Version {v}', 'set.per_window': '{n} messages per {h} h', 'set.models': 'Models', 'set.shortcuts': 'Keyboard', 'set.sc_search': 'Search chats', 'set.sc_new': 'New chat', 'set.sc_send': 'Send', 'set.sc_line': 'New line', 'set.sc_close': 'Close a window', 'set.credits': 'Typefaces: Inter and Lora, under the SIL Open Font License.'
  },
  ru: {
    'set.tab.profile': 'Профиль', 'set.tab.plan': 'Тариф', 'set.plan_none': 'Нет активного тарифа', 'set.plan_choose': 'Выбрать тариф', 'set.plan_renew': 'Продлить или улучшить', 'set.plan_until': 'До {date}', 'set.plan_locked': 'Закрыто', 'set.plan_d': 'Topaz и Sapphire платные. Оплата в Telegram Stars; тариф включается сам.', 'set.tab.appearance': 'Оформление', 'set.tab.chat': 'Чат', 'set.tab.voice': 'Голос', 'set.tab.notifications': 'Уведомления', 'set.tab.security': 'Безопасность', 'set.tab.about': 'О приложении',
    'set.saved': 'Сохранено', 'set.photo': 'Фото', 'set.photo_change': 'Изменить фото', 'set.photo_remove': 'Убрать', 'set.photo_hint': 'Берётся квадрат из середины изображения.',
    'set.account': 'Аккаунт', 'set.username': 'Имя пользователя', 'set.email': 'E-mail', 'set.birth': 'Дата рождения', 'set.current_password': 'Текущий пароль', 'set.email_pw_hint': 'Введите пароль, чтобы сменить адрес e-mail.',
    'set.email_confirmed': 'Подтверждён', 'set.email_unconfirmed': 'Не подтверждён', 'set.email_pending': 'Ждём подтверждения: {email}', 'set.confirm': 'Подтвердить', 'set.email_sent': 'Мы отправили код на новый адрес.',
    'set.member_since': 'С нами с {date}', 'set.owner': 'Владелец', 'set.sign_out': 'Выйти',
    'set.language': 'Язык', 'set.language_d': 'Язык интерфейса. Ответы приходят на том языке, на котором вы пишете.', 'set.theme': 'Тема', 'set.theme_d': 'Авто — как на вашем устройстве.',
    'set.background': 'Фон чатов', 'set.background_d': 'Показывать пейзаж до первого сообщения.',
    'set.theme.auto': 'Авто', 'set.theme.light': 'Светлая', 'set.theme.dark': 'Тёмная', 'set.glass': 'Liquid Glass', 'set.glass_d': 'Полупрозрачные кнопки и панели с мягким бликом.',
    'set.perf': 'Производительность', 'set.perf_d': 'Упрощённые эффекты сохраняют плавность на слабых устройствах. «Авто» подстраивается под частоту кадров.', 'set.perf.auto': 'Авто', 'set.perf.on': 'Упрощённо', 'set.perf.off': 'Полные',
    'set.font': 'Шрифт ответов', 'set.font_d': 'Как набираются ответы ассистента. Код и таблицы всегда используют свои шрифты.', 'set.font.serif': 'С засечками', 'set.font.sans': 'Без засечек', 'set.font_sample': 'Кэрн — это стопка камней, которая отмечает путь. Складывайте её по одному камню.',
    'set.default_model': 'Модель для новых чатов', 'set.default_model_d': 'Каждый чат помнит свою модель. Её можно сменить в любой момент над полем ввода.', 'set.status_on': 'Включены', 'set.status_na': 'Недоступны',
    'set.enter': 'Клавиша Enter', 'set.enter_d': 'Авто: на компьютере Enter отправляет, на сенсорных экранах — переводит строку.', 'set.enter.auto': 'Авто', 'set.enter.on': 'Enter отправляет', 'set.enter.off': 'Ctrl+Enter отправляет',
    'set.search': 'Искать в интернете автоматически', 'set.search_d': 'Если вопросу нужны свежие факты, ассистент найдёт их и покажет источники.',
    'set.voice_pick': 'Голос для озвучки и разговоров', 'set.voice_none': 'Студийные голоса на этом сервере недоступны, поэтому используется голос браузера.',
    'set.voice_none_owner': 'Студийные голоса выключены. Добавьте FISH_API_KEY в настройки сервера, чтобы включить их. Пока используется голос браузера.', 'set.female': 'Женский', 'set.male': 'Мужской',
    'set.preview': 'Прослушать', 'set.preview_stop': 'Стоп', 'set.speed': 'Скорость речи', 'set.speed_d': 'Действует для озвучки и голосовых разговоров.', 'set.auto_send': 'Отправлять голосовые сразу', 'set.auto_send_d': 'Выключено: распознанный текст попадает в поле, и вы можете поправить его перед отправкой.',
    'set.voice_loading': 'Загрузка голосов…', 'set.voice_failed': 'Не удалось загрузить список голосов.',
    'set.push': 'Push-уведомления', 'set.push_d': 'Уведомление, когда ответ готов, а приложение свёрнуто.', 'set.push_on': 'На этом устройстве', 'set.push_unsupported': 'Этот браузер не поддерживает push-уведомления.',
    'set.push_insecure': 'Для push-уведомлений нужен HTTPS (или localhost). Откройте приложение по защищённому адресу.', 'set.push_blocked': 'Уведомления для этого сайта заблокированы. Разрешите их в настройках браузера и повторите.',
    'set.push_app_d': 'Уведомление, когда ответ готов, а приложение свёрнуто. Работает, пока Android держит приложение запущенным.', 'set.push_app_old': 'Обновите приложение Cairn (версия 1.1 или новее), чтобы получать уведомления.', 'set.test_app': 'Теперь переключитесь в другое приложение: тестовое уведомление придёт через 5 секунд.',
    'set.sound': 'Звук', 'set.sound_d': 'Короткий сигнал, когда ответ завершился в другом чате.', 'set.test_push': 'Отправить тестовое уведомление', 'set.test_sent': 'Тестовое уведомление отправлено.', 'set.test_none': 'Ни одно устройство пока не подписано. Сначала включите push.',
    'set.signin_mail': 'Уведомления о входе', 'set.signin_mail_d': 'Мы пишем вам на e-mail, когда в аккаунт входят с браузера или устройства, которых он раньше не видел.', 'set.signin_mail_off': 'Почта на сервере не настроена, поэтому уведомления о входе не отправляются.',
    'set.factor': 'Двухфакторная аутентификация', 'set.factor_enable': 'Настроить', 'set.factor_disable': 'Отключить',
    'set.factor_on': 'Включена. При новом входе понадобятся пароль и одноразовый код.', 'set.factor_off': 'Добавьте к паролю код из приложения-аутентификатора.',
    'set.factor_key': 'Введите этот ключ в приложении-аутентификаторе. Выберите код по времени (TOTP).',
    'set.factor_codes': 'Сохраните одноразовые резервные коды в надёжном месте. Они видны только сейчас. Не отправляйте коды и ключ в чат.',
    'set.factor_confirm': 'Введите шесть цифр из приложения в течение 10 минут', 'set.factor_save': 'Включить защиту',
    'set.factor_sessions': 'На других устройствах сеансы завершатся.', 'set.factor_cancel': 'Отмена', 'set.factor_done': 'Двухфакторная защита включена.', 'set.factor_removed': 'Двухфакторная защита отключена.',
    'set.password': 'Смена пароля', 'set.new_password': 'Новый пароль', 'set.repeat_password': 'Повторите новый пароль', 'set.password_hint': 'Не короче 8 символов. Другие устройства будут отключены.', 'set.password_mismatch': 'Пароли не совпадают.',
    'set.password_changed': 'Пароль изменён. Другие устройства отключены.', 'set.sessions': 'Устройства', 'set.sessions_d': 'Где выполнен вход в ваш аккаунт.', 'set.this_device': 'Это устройство', 'set.revoke_others': 'Выйти на других устройствах',
    'set.revoke_confirm': 'Выйти на всех остальных устройствах?', 'set.revoke_text': 'Всем, кто использует ваш аккаунт на других устройствах, придётся войти заново.', 'set.revoked': 'На других устройствах выполнен выход.', 'set.now': 'Сейчас в сети', 'set.unknown_device': 'Неизвестное устройство',
    'set.danger': 'Удаление аккаунта', 'set.danger_d': 'Навсегда удаляет аккаунт, чаты, проекты и файлы. Это нельзя отменить.', 'set.delete_btn': 'Удалить аккаунт…', 'set.delete_title': 'Удалить аккаунт?',
    'set.delete_text': 'Все чаты, проекты и загруженные файлы будут стёрты навсегда. Введите пароль для подтверждения.', 'set.delete_forever': 'Удалить навсегда',
    'set.about_by': 'от {company}', 'set.version': 'Версия {v}', 'set.per_window': '{n} сообщ. за {h} ч', 'set.models': 'Модели', 'set.shortcuts': 'Клавиатура', 'set.sc_search': 'Поиск по чатам', 'set.sc_new': 'Новый чат', 'set.sc_send': 'Отправить', 'set.sc_line': 'Новая строка', 'set.sc_close': 'Закрыть окно', 'set.credits': 'Шрифты: Inter и Lora по лицензии SIL Open Font License.'
  }
});

// ───────────── small builders ─────────────
const loc = (v) => (v && typeof v === 'object' ? v[getLang()] || v.en || '' : v || '');
const section = (title, ...kids) => h('section', { class: 'sset' }, title ? h('h3', null, title) : null, ...kids.filter(Boolean));
const card = (...rows) => h('div', { class: 'scard' }, ...rows.filter(Boolean));
const row = (label, desc, ctl, { inline = false, cls = '' } = {}) => h('div', { class: `srow${inline ? ' inline' : ''} ${cls}`.trim() },
  h('div', { class: 'srow-t' }, h('b', null, label), desc ? h('small', null, desc) : null), ctl ? h('div', { class: 'srow-c' }, ctl) : null);
const note = (text, tone = '') => h('div', { class: `snote ${tone}`.trim() }, icon(tone === 'warn' ? 'alert' : 'info', { size: 18 }), h('span', null, text));
const save = (patch) => updateSettings(patch);

/** Centre-cropped square JPEG of the picked image. */
async function squareAvatar(file, size = 256) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const s = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size); bmp.close?.();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.9));
}
function deviceOf(ua = '') {
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : '';
  const br = /Edg\//i.test(ua) ? 'Edge' : /OPR\/|Opera/i.test(ua) ? 'Opera' : /Firefox\//i.test(ua) ? 'Firefox' : /Chrome\/|CriOS/i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : /curl|node|python/i.test(ua) ? 'API' : '';
  return { name: [br, os].filter(Boolean).join(' · ') || t('set.unknown_device'), mobile: /Android|iPhone|iPad|Mobile/i.test(ua) };
}
function ago(ts) {
  const d = Date.now() - ts; const rtf = new Intl.RelativeTimeFormat(getLang(), { numeric: 'auto' });
  if (d < 90_000) return t('set.now');
  if (d < 3_600_000) return rtf.format(-Math.round(d / 60_000), 'minute');
  if (d < 86_400_000) return rtf.format(-Math.round(d / 3_600_000), 'hour');
  if (d < 7 * 86_400_000) return rtf.format(-Math.round(d / 86_400_000), 'day');
  return fmtDate(ts);
}
const setBusy = (btn, on_) => { btn.disabled = on_; btn.classList.toggle('busy', on_); };

// ───────────── tabs ─────────────
function profileTab(cx) {
  const u = S.user;
  const avatar = h('div', { class: 'prof-avatar' });
  const paintAvatar = () => avatar.replaceChildren(avatarEl(S.user, 84));
  paintAvatar();
  const picker = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const removeBtn = button(t('set.photo_remove'), { variant: 'ghost sm', onclick: async () => { try { const r = await api.del('/api/me/avatar'); mergeUser(r.user); paintAvatar(); paintPhoto(); } catch (e) { toast(errorText(e), { type: 'error' }); } } });
  const changeBtn = button(t('set.photo_change'), { variant: 'sm', icon: 'camera', onclick: () => picker.click() });
  const paintPhoto = () => { removeBtn.hidden = !S.user.hasAvatar; };
  paintPhoto();
  picker.addEventListener('change', async () => {
    const f = picker.files?.[0]; picker.value = ''; if (!f) return;
    setBusy(changeBtn, true);
    try { const r = await api.raw('POST', '/api/me/avatar', await squareAvatar(f)); mergeUser(r.user); paintAvatar(); paintPhoto(); toast(t('set.saved'), { type: 'success' }); }
    catch (e) { toast(e?.code ? errorText(e) : t('err.generic'), { type: 'error' }); } finally { setBusy(changeBtn, false); }
  });

  const name = h('input', { class: 'input', value: u.username, maxlength: 24, autocomplete: 'username', spellcheck: 'false', 'aria-label': t('set.username') });
  const email = h('input', { class: 'input', type: 'email', value: u.email, autocomplete: 'email', 'aria-label': t('set.email') });
  const birth = h('input', { class: 'input', type: 'date', value: u.birth || '', max: new Date().toISOString().slice(0, 10), 'aria-label': t('set.birth') });
  const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: t('set.current_password'), 'aria-label': t('set.current_password') });
  const reveal = h('div', { class: 'reveal' }, h('div', null, h('div', { class: 'stack', style: { paddingTop: '10px' } }, pw, h('div', { class: 'hint' }, t('set.email_pw_hint')))));
  const err = h('div', { class: 'form-error' });
  const saveBtn = button(t('common.save'), { variant: 'primary', disabled: true, onclick: () => submit() });
  const status = () => {
    if (S.user.pendingEmail) return h('div', { class: 'estat warn' }, icon('clock', { size: 16 }), h('span', null, t('set.email_pending', { email: S.user.pendingEmail })), button(t('set.confirm'), { variant: 'sm', onclick: () => openVerifyEmail() }));
    return S.user.emailVerified ? h('div', { class: 'estat ok' }, icon('check-circle', { size: 16 }), h('span', null, t('set.email_confirmed')))
      : h('div', { class: 'estat warn' }, icon('alert', { size: 16 }), h('span', null, t('set.email_unconfirmed')), button(t('set.confirm'), { variant: 'sm', onclick: () => openVerifyEmail() }));
  };
  const statusHost = h('div', null, status());
  const changed = () => ({ username: name.value.trim() !== S.user.username, email: email.value.trim().toLowerCase() !== S.user.email.toLowerCase(), birth: !!birth.value && birth.value !== S.user.birth });
  const refresh = () => { const c = changed(); saveBtn.disabled = !(c.username || c.email || c.birth); reveal.classList.toggle('open', c.email); for (const el of [name, email, birth, pw]) el.removeAttribute('aria-invalid'); err.textContent = ''; };
  for (const el of [name, email, birth, pw]) el.addEventListener('input', refresh);
  async function submit() {
    const c = changed(); const body = {};
    if (c.username) body.username = name.value.trim();
    if (c.birth) body.birth = birth.value;
    if (c.email) { body.email = email.value.trim(); body.password = pw.value; }
    if (c.email && !pw.value) { pw.setAttribute('aria-invalid', 'true'); err.textContent = t('set.email_pw_hint'); pw.focus(); return; }
    setBusy(saveBtn, true); err.textContent = '';
    try {
      const r = await api.patch('/api/me', body); mergeUser(r.user); paintAvatar();
      pw.value = ''; name.value = r.user.username; email.value = r.user.email; birth.value = r.user.birth || '';
      statusHost.replaceChildren(status()); refresh();
      toast(c.email ? t('set.email_sent') : t('set.saved'), { type: 'success' });
      if (c.email) openVerifyEmail();
    } catch (e) {
      err.textContent = errorText(e);
      const bad = { username_taken: name, bad_username: name, email_taken: email, bad_email: email, bad_credentials: pw, bad_birth: birth, too_young: birth }[e?.code];
      bad?.setAttribute('aria-invalid', 'true'); bad?.focus();
    } finally { setBusy(saveBtn, false); saveBtn.disabled = !(changed().username || changed().email || changed().birth); }
  }
  cx.cleanup(on('user', () => { paintAvatar(); paintPhoto(); statusHost.replaceChildren(status()); }));

  return [
    section(t('set.photo'), card(h('div', { class: 'srow prof-photo' }, avatar, h('div', { class: 'srow-t' }, h('div', { class: 'row wrap' }, changeBtn, removeBtn, picker), h('small', null, t('set.photo_hint')))))),
    section(t('set.account'), card(
      h('div', { class: 'srow stack' }, field(t('set.username'), name)),
      h('div', { class: 'srow stack' }, field(t('set.email'), email), statusHost, reveal),
      h('div', { class: 'srow stack' }, field(t('set.birth'), birth))),
    err, h('div', { class: 'sactions' }, saveBtn)),
    section(null, h('div', { class: 'prof-meta' },
      h('span', null, t('set.member_since', { date: fmtDate(u.createdAt) })), u.role === 'owner' ? h('span', { class: 'badge' }, t('set.owner')) : null, h('span', { class: 'grow' }),
      button(t('set.sign_out'), { variant: 'sm', icon: 'log-out', onclick: () => { cx.close(); signOut(); } })))
  ];
}

function appearanceTab() {
  const s = settings();
  const lang = segmented({ label: t('set.language'), value: s.lang, options: [{ value: 'en', label: 'English' }, { value: 'ru', label: 'Русский' }], onChange: (v) => save({ lang: v }) });
  const theme = segmented({ label: t('set.theme'), value: s.theme, options: ['auto', 'light', 'dark'].map((v) => ({ value: v, label: t(`set.theme.${v}`) })), onChange: (v) => save({ theme: v }) });
  const background = switchEl({ checked: s.chatBackground !== false, label: t('set.background'), onChange: (v) => save({ chatBackground: v }) });
  const glass = switchEl({ checked: s.glass !== false, label: t('set.glass'), onChange: (v) => save({ glass: v }) });
  const perf = segmented({ label: t('set.perf'), value: s.perf, options: ['auto', 'on', 'off'].map((v) => ({ value: v, label: t(`set.perf.${v}`) })), onChange: (v) => save({ perf: v }) });
  const font = segmented({ label: t('set.font'), value: s.replyFont || 'serif', options: ['serif', 'sans'].map((v) => ({ value: v, label: t(`set.font.${v}`) })), onChange: (v) => save({ replyFont: v }) });
  return [
    section(null, card(row(t('set.language'), t('set.language_d'), lang), row(t('set.theme'), t('set.theme_d'), theme))),
    section(null, card(row(t('set.background'), t('set.background_d'), background, { inline: true }),
      row(t('set.glass'), t('set.glass_d'), glass, { inline: true }), row(t('set.perf'), t('set.perf_d'), perf))),
    section(null, card(row(t('set.font'), t('set.font_d'), font), h('div', { class: 'font-sample' }, h('p', { class: 'md' }, t('set.font_sample')))))
  ];
}

function chatTab(cx) {
  const s = settings();
  const enter = segmented({ label: t('set.enter'), value: s.enterSends || 'auto', options: ['auto', 'on', 'off'].map((v) => ({ value: v, label: t(`set.enter.${v}`) })), onChange: (v) => save({ enterSends: v }) });
  enter.classList.add('send-keys');
  const web = switchEl({ checked: s.autoSearch !== false, label: t('set.search'), onChange: (v) => save({ autoSearch: v }) });

  // default model and reasoning effort for the next new chat
  const list = h('div', { class: 'vlist', role: 'radiogroup', 'aria-label': t('set.default_model') });
  const effHost = h('div', { class: 'srow stack eff' });
  const cur = () => { const id = currentModelId(null); return { id, m: modelById(id), effort: currentEffort(id, null) }; };
  const paintEffort = () => {
    const { m, effort } = cur();
    if (!m) { effHost.replaceChildren(); return; }
    const hint = h('small', null, t(`models.hint.${effort}`));
    const seg = segmented({ label: t('models.effort'), value: effort, options: (m.efforts || ['auto']).map((v) => ({ value: v, label: t(`models.effort.${v}`) })), onChange: (v) => { save({ effort: v }); hint.textContent = t(`models.hint.${v}`); } });
    effHost.replaceChildren(h('div', { class: 'srow-t' }, h('b', null, t('models.effort') + ' · ' + m.label), hint), seg);
  };
  const cards = [];
  const paintSel = () => { const { id } = cur(); cards.forEach(({ el, m }) => el.setAttribute('aria-checked', String(m.id === id))); };
  const choose = (m) => {
    if (!m.configured) return;
    if (modelLocked(m)) {
      openPlans({ family: m.family, model: m.label, onUnlocked: () => { if (!modelLocked(m)) choose(m); } });
      return;
    }
    const effort = m.efforts?.includes(cur().effort) ? cur().effort : (m.defaultEffort || 'auto');
    save({ model: m.id, effort }); paintSel(); paintEffort();
  };
  const tabs = generationTabs(list, cur().id, paintCards);
  function paintCards() {
    cards.length = 0;
    list.replaceChildren();
    for (const m of tabs.profiles()) addCard(m);
    paintSel();
  }
  function addCard(m) {
    const q = quotaView(m.id);
    const el = h('div', { class: 'vcard mcard', role: 'radio', tabindex: '0', 'aria-disabled': String(!m.configured), onclick: () => choose(m), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(m); } } },
      h('span', { class: 'vradio' }),
      h('span', { class: 'vmain' }, h('b', null, h('span', { class: 'mgems' }, gems(m.tier || 1)), h('span', null, m.label || m.name)), h('small', null, m.configured ? loc(m.tagline) : t('models.no_key'))),
      m.configured && modelLocked(m) ? h('span', { class: 'model-limit' }, t('models.locked', { plan: planLabelFor(m.family) }))
        : m.configured ? h('span', { class: `model-limit${q.blocked ? ' out' : ''}` }, q.blocked ? t('models.used_up') : t('models.left', { left: q.remaining, limit: q.limit })) : null);
    cards.push({ el, m }); list.append(el);
  }
  paintCards(); paintEffort();
  cx.cleanup(on('models', paintCards));
  const tr=(ru,en)=>getLang()==='ru'?ru:en;
  const toggle=(key,ru,en,desc='',disabled=false)=>{
    const label=tr(ru,en);
    const control=switchEl({checked:!disabled && !!s[key],label,onChange:v=>save({[key]:v})});
    control.disabled=disabled;
    return row(label,desc,control,{inline:true});
  };
  const runtimes = S.features.sandboxLanguages?.map(lang=>lang==='python' ? 'Python' : 'JavaScript');
  const formats = S.features.formats?.map(f=>f.toUpperCase());
  const notes=(key,ru,en,maxlength)=>h('label',{class:'srow stack'},h('b',null,tr(ru,en)),
    h('textarea',{class:'input cairn-notes',rows:3,maxlength,value:s[key] || '',onchange:e=>save({[key]:e.target.value})}));
  const channels = S.features.channels || [];
  const selected = new Set(s.providers || channels.filter(c => !c.optIn).map(c => c.id));
  const permissions = channels.map(({id, number, profiles, optIn}) => {
    const label = tr('Канал ', 'Channel ') + number;
    const detail = optIn ? tr(
      'Только 1.8. Внешний посредник сможет получать запросы, историю и содержимое файлов. Не отправляйте секреты.',
      '1.8 only. An external relay may receive prompts, history and file contents. Keep secrets out of requests.'
    ) : profiles.join(' · ');
    return row(label, detail, switchEl({ checked: selected.has(id), label, onChange: v => {
      if (v) selected.add(id); else selected.delete(id);
      save({ providers: [...selected] });
    } }), { inline: true });
  });
  return [
    section(t('set.default_model'), h('p', { class: 'sdesc' }, t('set.default_model_d')), tabs.el, card(effHost)),
    section(tr('Контекст','Context'),card(notes('instructions','Мои инструкции','Custom instructions',3000),
      notes('memory','Память между чатами','Memory across chats',6000),
      toggle('semantic','Семантический поиск','Semantic search',tr('Нужен локальный сервис векторов.','Requires a local embedding service.')),
      toggle('research','Повторный поиск для сверки','Cross-check sources',tr('Работает при включённом поиске.','Requires web search.')),
      toggle('interimVoice','Черновая расшифровка голоса','Interim voice transcript',tr('До трёх дополнительных отправок записи в сервис распознавания.','Up to three extra uploads to the recognition service.')),
      toggle('autoTest','Запуск отдельных тестов','Run standalone tests',
        runtimes?.length ? runtimes.join(' · ') : tr('На сервере нет настроенного контейнера.','No isolated runtime is configured.'), runtimes?.length===0),
      formats && row(tr('Экспорт документов','Document export'), formats.length ? formats.join(' · ') :
        tr('На сервере нет модулей экспорта.','No document renderers are installed.'), null))),
    section(tr('Обработка данных','Data processing'),h('p',{class:'sdesc'},tr('Выберите каналы, по которым можно передавать сообщения, историю и вложения на обработку. Поиск и голос настраиваются отдельно.','Choose which channels may process messages, history and files. Search and voice have separate settings.')),
      card(toggle('strict','Без резервных маршрутов и снижения лимита','Disable fallback and smaller output limits'),...permissions)),
    section(null, card(row(t('set.enter'), t('set.enter_d'), enter), row(t('set.search'), t('set.search_d'), web, { inline: true })))
  ];
}

function voiceTab(cx) {
  const s = settings();
  const listHost = h('div', { class: 'vlist' }, ...[0, 1].map(() => h('div', { class: 'skeleton vskel' })));
  const speedVal = h('output', { class: 'range-val' }, `${(s.voiceSpeed || 1).toFixed(2).replace(/0$/, '')}×`);
  const range = h('input', { class: 'range', type: 'range', min: '0.6', max: '1.6', step: '0.05', value: String(s.voiceSpeed || 1), 'aria-label': t('set.speed') });
  const fill = () => range.style.setProperty('--fill', `${((range.value - 0.6) / 1.0) * 100}%`); fill();
  range.addEventListener('input', () => { speedVal.textContent = `${(+range.value).toFixed(2).replace(/0$/, '')}×`; fill(); });
  range.addEventListener('change', () => save({ voiceSpeed: +range.value }));
  const auto = switchEl({ checked: s.voiceAutoSend !== false, label: t('set.auto_send'), onChange: (v) => save({ voiceAutoSend: v }) });

  const previews = new Map();                                          // voice id → button
  const paintPreviews = (id) => previews.forEach((b, vid) => { const on_ = id === `preview:${vid}`; b.classList.toggle('active', on_); b.replaceChildren(icon(on_ ? 'stop' : 'play', { size: 16 })); b.title = t(on_ ? 'set.preview_stop' : 'set.preview'); b.setAttribute('aria-label', b.title); });
  cx.cleanup(on('voice:speaking', ({ id } = {}) => paintPreviews(id)));
  cx.cleanup(() => { if (String(speakingId() || '').startsWith('preview:')) stopSpeaking(); });

  let offered = [];                                                    // the voices the server speaks with: exactly two
  const current = () => { const id = settings().voiceId; return offered.some((v) => v.id === id) ? id : offered[0]?.id || null; };   // a choice that is not one of them counts as the first, which is what the server speaks with
  const cards = [];
  const paintSel = () => cards.forEach(({ el, id }) => el.setAttribute('aria-checked', String(current() === id)));
  const pick = (v) => { save({ voiceId: v.id, voiceName: v.name }); paintSel(); };
  const makeCard = (v) => {
    const id = v.id;
    const prev = h('button', { type: 'button', class: 'vprev', onclick: (e) => { e.stopPropagation(); speak({ id: `preview:${id}`, text: t('voice.sample'), voiceId: id, speed: +range.value }); } }, icon('play', { size: 16 }));
    previews.set(id, prev);
    const el = h('div', { class: 'vcard', role: 'radio', tabindex: '0', onclick: () => pick(v), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(v); } } },
      h('span', { class: 'vradio' }), h('span', { class: 'vmain' }, h('b', null, v.name), h('small', null, t(v.gender === 'male' ? 'set.male' : 'set.female'))), prev);
    cards.push({ el, id }); return el;
  };
  api.get('/api/voices').then(({ available, voices }) => {
    if (!listHost.isConnected) return;
    offered = available ? voices || [] : [];
    listHost.replaceChildren(...(offered.length ? offered.map(makeCard) : [note(S.user?.role === 'owner' ? t('set.voice_none_owner') : t('set.voice_none'), 'warn')])); paintSel();
  }).catch(() => { if (listHost.isConnected) listHost.replaceChildren(note(t('set.voice_failed'), 'warn')); });

  return [
    section(t('set.voice_pick'), listHost),
    section(null, card(row(t('set.speed'), t('set.speed_d'), h('div', { class: 'range-wrap' }, range, speedVal)), row(t('set.auto_send'), t('set.auto_send_d'), auto, { inline: true })))
  ];
}

function notificationsTab(cx) {
  const s = settings();
  const msg = { insecure: 'set.push_insecure', unsupported: 'set.push_unsupported', blocked: 'set.push_blocked', app_old: 'set.push_app_old' };
  const push = switchEl({ checked: false, label: t('set.push'), onChange: async (v) => {
    push.disabled = true;
    try {
      if (v) { await enablePush(); save({ notifyPush: true }); } else { await disablePush(); save({ notifyPush: false }); }
    } catch (e) { toast(e?.local || errorText(e), { type: 'error' }); }
    await paintPush(); push.disabled = false;
  } });
  const hint = h('div', { class: 'snote-host' });
  const testBtn = button(t('set.test_push'), { variant: 'sm', icon: 'bell', onclick: async () => {
    setBusy(testBtn, true);
    try {
      const r = await sendTestPush();
      if (r?.app) toast(t('set.test_app'), { type: 'info', ms: 5200 });
      else toast(r?.sent || r?.termux ? t('set.test_sent') : t('set.test_none'), { type: r?.sent || r?.termux ? 'success' : 'info' });
    }
    catch (e) { toast(errorText(e), { type: 'error' }); } finally { setBusy(testBtn, false); }
  } });
  const testRow = h('div', { class: 'srow tools', hidden: true }, testBtn);
  async function paintPush() {
    const st = await refreshPushState().catch(() => pushState());
    const usable = st === 'on' || st === 'off';
    push.set(st === 'on'); push.disabled = !usable; testRow.hidden = st !== 'on';
    hint.replaceChildren(...(msg[st] ? [note(t(msg[st]), 'warn')] : []));
  }
  paintPush();
  const sound = switchEl({ checked: s.notifySound !== false, label: t('set.sound'), onChange: (v) => save({ notifySound: v }) });
  void cx;
  return [
    section(null, card(row(t('set.push'), inApp ? t('set.push_app_d') : t('set.push_d'), push, { inline: true }), testRow), hint),
    section(null, card(row(t('set.sound'), t('set.sound_d'), sound, { inline: true }))),
    section(null, card(row(t('set.signin_mail'), S.features.mail ? t('set.signin_mail_d') : t('set.signin_mail_off'), h('span', { class: `badge${S.features.mail ? ' success' : ''}` }, t(S.features.mail ? 'set.status_on' : 'set.status_na')), { inline: true })))
  ];
}

/** The plan: what is paid for, until when, and the way to buy or renew. Only shown when the server has a payment bot. */
function planTab(cx) {
  cx.cleanup(on('billing', () => cx.refresh()));
  const b = S.billing || {};
  const sub = b.sub && b.sub.until > Date.now() ? b.sub : null;
  const families = (b.families || []).map((f) => {
    const until = b.active?.[f];
    const open = !b.locked?.[f];
    const name = (S.models.find((m) => m.family === f)?.name) || f;
    return row(name, null, h('span', { class: `badge${open ? ' success' : ''}` }, open ? (typeof until === 'number' && until ? t('set.plan_until', { date: fmtDate(until) }) : t('set.status_on')) : t('set.plan_locked')), { inline: true });
  });
  return [
    section(null, card(
      row(t('set.tab.plan'), sub ? t('billing.active_plan', { plan: planOf(sub.plan)?.name || '', date: fmtDate(sub.until) }) : (b.owner ? t('billing.owner') : t('set.plan_d')),
        h('span', { class: `badge${sub ? ' success' : ''}` }, sub ? (planOf(sub.plan)?.name || '') : (b.owner ? t('set.owner') : t('set.plan_none'))), { inline: true }),
      ...families)),
    b.owner ? null : h('div', { class: 'srow tools' }, button(t(sub ? 'set.plan_renew' : 'set.plan_choose'), { variant: 'primary', icon: 'star', onclick: () => openPlans() })),
    b.owner ? null : note(`${t('billing.manage')} ${t('billing.help')}`, 'info')
  ];
}

function factorSection(cx) {
  const enabled = S.user.twoFactor;
  const host = h('div', { class: 'srow stack' });
  const label = t(enabled ? 'set.factor_disable' : 'set.factor_enable');
  function start() {
    const password = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', 'aria-label': t('set.current_password') });
    const code = h('input', { class: 'input', 'aria-label': t(enabled ? 'auth.factor' : 'set.factor_confirm'), autocomplete: 'one-time-code', maxlength: 32, autocapitalize: 'none', spellcheck: 'false' });
    const error = h('div', { class: 'form-error', role: 'alert' });
    const form = h('div', { class: 'stack' }, field(t('set.current_password'), password), enabled && field(t('auth.factor'), code));
    const refresh = () => {
      const panel = host.closest('.set-panel');
      if (panel) { panel.scrollTop = 0; cx.refresh(); }
    };
    const cancel = button(t('set.factor_cancel'), { variant: 'ghost', onclick: refresh });
    let settingUp = false;
    const submit = button(label, { variant: 'primary', onclick: async () => {
      if (submit.disabled) return;
      setBusy(submit, true); error.textContent = '';
      try {
        if (!enabled && !settingUp) {
          const r = await api.post('/api/me/2fa/setup', { password: password.value });
          if (!form.isConnected) return;
          password.value = ''; settingUp = true;
          const output = (value, rows) => h('textarea', { class: 'textarea factor-output', 'aria-label': t(rows === 2 ? 'set.factor_key' : 'set.factor_codes'), rows, value, readonly: true,
            inputmode: 'none', spellcheck: 'false', onclick: e => e.target.select() });
          form.replaceChildren(field(t('set.factor_key'), output(r.secret, 2)),
            field(t('set.factor_codes'), output(r.recoveryCodes.join('\n'), 8)), field(t('set.factor_confirm'), code));
          code.inputMode = 'numeric'; submit.textContent = t('set.factor_save');
          form.scrollIntoView({ block: 'nearest' });
          return;
        }
        const r = await api.post('/api/me/2fa', { action: enabled ? 'disable' : 'enable', password: password.value, code: code.value.trim() });
        if (S.user?.id === r.user.id) {
          mergeUser(r.user); refresh();
          toast(t(enabled ? 'set.factor_removed' : 'set.factor_done'), { type: 'success' });
        }
      } catch (e) { error.textContent = errorText(e); }
      finally { setBusy(submit, false); }
    } });
    host.replaceChildren(form, note(t('set.factor_sessions')), error, h('div', { class: 'sactions' }, cancel, submit));
    password.focus();
  }
  host.append(h('div', { class: 'srow-t' }, h('small', null, t(enabled ? 'set.factor_on' : 'set.factor_off'))),
    h('div', { class: 'sactions' }, button(label, { onclick: start })));
  return section(t('set.factor'), card(host));
}

function securityTab(cx) {
  const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', 'aria-label': t('set.current_password') });
  const nxt = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', 'aria-label': t('set.new_password') });
  const rep = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', 'aria-label': t('set.repeat_password') });
  const err = h('div', { class: 'form-error' });
  const go = button(t('set.password'), { variant: 'primary', disabled: true, onclick: () => submit() });
  const check = () => { go.disabled = !(cur.value && nxt.value && rep.value); err.textContent = ''; for (const el of [cur, nxt, rep]) el.removeAttribute('aria-invalid'); };
  for (const el of [cur, nxt, rep]) { el.addEventListener('input', check); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) submit(); }); }
  async function submit() {
    if (nxt.value !== rep.value) { err.textContent = t('set.password_mismatch'); rep.setAttribute('aria-invalid', 'true'); rep.focus(); return; }
    setBusy(go, true);
    try { await api.put('/api/me/password', { current: cur.value, next: nxt.value }); cur.value = nxt.value = rep.value = ''; check(); toast(t('set.password_changed'), { type: 'success' }); loadSessions(); }
    catch (e) { err.textContent = errorText(e); (e?.code === 'bad_credentials' ? cur : nxt).setAttribute('aria-invalid', 'true'); (e?.code === 'bad_credentials' ? cur : nxt).focus(); }
    finally { setBusy(go, false); go.disabled = !(cur.value && nxt.value && rep.value); }
  }

  const sessHost = h('div', { class: 'scard sess' }, h('div', { class: 'srow' }, h('div', { class: 'skeleton vskel' })));
  const revoke = button(t('set.revoke_others'), { variant: 'sm', icon: 'log-out', hidden: true, onclick: async () => {
    if (!(await confirmDialog({ title: t('set.revoke_confirm'), text: t('set.revoke_text'), danger: true, confirm: t('set.revoke_others') }))) return;
    try { await api.post('/api/me/sessions/revoke-others'); toast(t('set.revoked'), { type: 'success' }); loadSessions(); } catch (e) { toast(errorText(e), { type: 'error' }); }
  } });
  async function loadSessions() {
    try {
      const { sessions } = await api.get('/api/me/sessions');
      if (!sessHost.isConnected) return;
      sessHost.replaceChildren(...sessions.map((x) => {
        const d = deviceOf(x.ua);
        return h('div', { class: 'srow sess-row' }, h('span', { class: 'sess-ico' }, icon(d.mobile ? 'smartphone' : 'monitor', { size: 20 })),
          h('div', { class: 'srow-t' }, h('b', null, d.name, x.current ? h('span', { class: 'badge success' }, t('set.this_device')) : null), h('small', null, [x.current ? t('set.now') : ago(x.lastSeen), x.ip].filter(Boolean).join(' · '))));
      }));
      revoke.hidden = sessions.length < 2;
    } catch { if (sessHost.isConnected) sessHost.replaceChildren(h('div', { class: 'srow' }, h('small', { class: 'muted' }, t('err.generic')))); }
  }
  loadSessions();

  const del = button(t('set.delete_btn'), { variant: 'danger', onclick: () => {
    let m; const pw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', autofocus: true, 'aria-label': t('set.current_password'), placeholder: t('set.current_password') });
    const e2 = h('div', { class: 'form-error' });
    const ok = button(t('set.delete_forever'), { variant: 'danger solid', onclick: async () => {
      if (!pw.value) { pw.focus(); return; }
      setBusy(ok, true);
      try { await api.del('/api/me', { password: pw.value }); location.assign('/'); } catch (e) { e2.textContent = errorText(e); setBusy(ok, false); }
    } });
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
    m = openModal({ title: t('set.delete_title'), size: 'narrow', content: h('div', { class: 'stack' }, h('p', { style: { margin: '2px 0 0', color: 'var(--text-2)' } }, t('set.delete_text')), pw, e2), footer: [button(t('common.cancel'), { onclick: () => m.close() }), ok] });
  } });
  return [
    factorSection(cx),
    section(t('set.password'), card(h('div', { class: 'srow stack' }, field(t('set.current_password'), cur), field(t('set.new_password'), nxt, { hint: t('set.password_hint') }), field(t('set.repeat_password'), rep))), err, h('div', { class: 'sactions' }, go)),
    section(t('set.sessions'), h('p', { class: 'sdesc' }, t('set.sessions_d')), sessHost, h('div', { class: 'sactions' }, revoke)),
    section(t('set.danger'), card(row(t('set.danger'), t('set.danger_d'), del, { cls: 'danger-row' })))
  ];
}

function aboutTab(cx) {
  const app = S.app || {};
  const models = (S.models || []).map((m) => h('div', { class: 'srow model-row' },
    h('span', { class: 'model-gems' }, gems(m.tier || 1)),
    h('div', { class: 'srow-t' }, h('b', null, m.label || `${m.name || m.id} ${m.version || ''}`.trim()), h('small', null, loc(m.tagline) || loc(m.about))),
    m.limit ? h('span', { class: 'model-limit' }, t('set.per_window', { n: m.limit, h: S.windowHours || 5 })) : null));
  const kbd = (...keys) => h('span', { class: 'kbds' }, ...keys.map((k) => h('kbd', null, k)));
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const mod = mac ? '⌘' : 'Ctrl';
  return [
    h('div', { class: 'about-hero' }, logo({ size: 76, animated: true }), h('h2', null, app.assistant || 'Cairn'), h('p', null, t('set.about_by', { company: app.company || 'Fieldstone Labs' })),
      loc(app.tagline) ? h('p', { class: 'about-tag' }, loc(app.tagline)) : null, h('span', { class: 'badge' }, t('set.version', { v: app.version || '' }))),
    button(getLang() === 'ru' ? 'Посмотреть анонс поколения 1.7' : 'Watch the Generation 1.7 preview',
      { icon: 'play', cls: 'intro-replay', onclick: () => { cx.close(); emit('generation:open'); } }),
    models.length ? section(t('set.models'), card(...models)) : null,
    section(t('set.shortcuts'), card(
      row(t('set.sc_search'), null, kbd(mod, 'K'), { inline: true }), row(t('set.sc_new'), null, kbd(mod, 'Shift', 'O'), { inline: true }),
      row(t('set.sc_send'), null, kbd('Enter'), { inline: true }), row(t('set.sc_line'), null, kbd('Shift', 'Enter'), { inline: true }), row(t('set.sc_close'), null, kbd('Esc'), { inline: true }))),
    h('p', { class: 'credits' }, t('set.credits'))
  ];
}

const tabsNow = () => TABS.filter((x) => x.id !== 'plan' || S.billing?.enabled);   // the plan tab exists only when the server sells plans
const TABS = [
  { id: 'profile', icon: 'user', build: profileTab }, { id: 'appearance', icon: 'palette', build: appearanceTab }, { id: 'chat', icon: 'message', build: chatTab },
  { id: 'plan', icon: 'star', build: planTab }, { id: 'voice', icon: 'volume', build: voiceTab }, { id: 'notifications', icon: 'bell', build: notificationsTab }, { id: 'security', icon: 'shield', build: securityTab }, { id: 'about', icon: 'info', build: aboutTab }
];

/** openSettings({ tab }) → { close() } */
export function openSettings({ tab = 'profile', onClose } = {}) {
  let current = tabsNow().some((x) => x.id === tab) ? tab : 'profile'; let m = null; let cleanups = [];
  const nav = h('nav', { class: 'set-nav', role: 'tablist', 'aria-orientation': 'vertical' });
  const panel = h('div', { class: 'set-panel', role: 'tabpanel', tabindex: '-1' });
  const cx = { cleanup: (fn) => { if (typeof fn === 'function') cleanups.push(fn); return fn; }, close: () => m?.close(), refresh: () => show(current, { keepScroll: true }) };
  const buttons = new Map();

  function paintNav() {
    nav.replaceChildren(...tabsNow().map((x) => {
      const b = h('button', { type: 'button', class: 'set-tab', role: 'tab', id: `set-tab-${x.id}`, 'aria-selected': String(x.id === current), onclick: () => show(x.id) }, icon(x.icon, { size: 19 }), h('span', null, t(`set.tab.${x.id}`)));
      buttons.set(x.id, b); return b;
    }));
  }
  function show(id, { keepScroll = false } = {}) {
    for (const f of cleanups) { try { f(); } catch { /* ignore */ } }
    cleanups = [];
    const ids = [...buttons.keys()];
    const direction = Math.sign(ids.indexOf(id) - ids.indexOf(current));
    current = id;
    buttons.forEach((b, k) => b.setAttribute('aria-selected', String(k === id)));
    panel.setAttribute('aria-labelledby', `set-tab-${id}`);
    const tab_ = tabsNow().find((x) => x.id === id) || TABS[0];
    const top = panel.scrollTop;
    panel.replaceChildren(...[].concat(tab_.build(cx)).filter(Boolean));
    panel.scrollTop = keepScroll ? top : 0;
    panel.classList.remove('in');
    if (direction) {
      panel.style.setProperty('--shift', `${direction * 12}px`);
      void panel.offsetWidth;
      panel.classList.add('in');
    }
    buttons.get(id)?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }
  paintNav();
  m = openModal({ title: t('common.settings'), size: 'settings', content: h('div', { class: 'set' }, nav, panel), onClose: () => { onClose?.(); offLang(); for (const f of cleanups) { try { f(); } catch { /* ignore */ } } cleanups = []; } });
  const offLang = onLang(() => { m.setTitle(t('common.settings')); paintNav(); show(current, { keepScroll: true }); });
  nav.addEventListener('keydown', (e) => {                              // arrow keys move through the tabs
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const list = tabsNow(); const i = list.findIndex((x) => x.id === current); const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = list[(i + d + list.length) % list.length]; e.preventDefault(); show(next.id); buttons.get(next.id)?.focus();
  });
  show(current);
  return { close: () => m.close() };
}
