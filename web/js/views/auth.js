// Sign-in, account creation and password recovery (one card, four screens), the e-mail confirmation screen that locks an
// unconfirmed account, and the confirmation dialog used when a confirmed account changes its address.
import { h, icon, iconButton, button, segmented, openModal, toast, isTouch } from '../ui.js';
import { register, t, getLang, onLang, errorText } from '../i18n.js';
import { S, signIn, signUp, signOut, updateSettings, mergeUser, emailConfirmed } from '../state.js';
import { api } from '../api.js';
import { logo } from '../logo.js';

register({
  en: {
    'auth.captcha': 'Enter the six digits', 'auth.refresh': 'Get a new challenge', 'auth.listen': 'Listen to the digits',
    'auth.stopAudio': 'Stop playback', 'auth.audioError': 'Could not play audio. Try again.', 'auth.newCaptcha': 'New challenge ready.',
    'auth.factor': 'Authenticator or recovery code', 'err.factor_required': 'Enter a code to finish signing in.',
    'err.bad_factor': 'Invalid or already used code. Try a new code.', 'err.setup_expired': 'Start setup again.',
    'err.factor_enabled': 'Two-factor authentication is already on.',
    'err.captcha_required': 'Enter the digits from the image or audio.', 'err.captcha_invalid': 'Incorrect digits. Try the new challenge.',
    'auth.by': 'by {company}', 'auth.signin_title': 'Welcome back', 'auth.signup_title': 'Create your account',
    'auth.signup_sub': 'Your chats and projects are stored on this server.', 'auth.forgot_title': 'Reset your password',
    'auth.forgot_text': 'Enter your username or e-mail. If the account exists, we’ll e-mail you a 6-digit code.',
    'auth.reset_title': 'Check your e-mail', 'auth.reset_text': 'If an account matches, a 6-digit code is on its way. Enter it with a new password.',
    'auth.username': 'Username', 'auth.username_or_email': 'Username or e-mail', 'auth.password': 'Password', 'auth.new_password': 'New password',
    'auth.repeat_password': 'Repeat the password', 'auth.email': 'E-mail', 'auth.birth': 'Date of birth', 'auth.code': '6-digit code',
    'auth.username_hint': '3–24 characters: letters, digits, dot, dash, underscore.', 'auth.email_hint': 'Used for password recovery and sign-in notices.',
    'auth.birth_hint': 'Only used to check the minimum age ({n}+).', 'auth.signin': 'Sign in', 'auth.signup': 'Create account',
    'auth.forgot': 'Forgot password?', 'auth.no_account': 'No account yet?', 'auth.have_account': 'Already have an account?',
    'auth.show': 'Show password', 'auth.hide': 'Hide password', 'auth.strength.1': 'Weak', 'auth.strength.2': 'Okay', 'auth.strength.3': 'Strong',
    'auth.send_code': 'Send code', 'auth.reset_btn': 'Set new password', 'auth.back_signin': 'Back to sign in', 'auth.resend_code': 'Send a new code',
    'auth.reset_done': 'Password changed. You can sign in now.', 'auth.mismatch': 'The passwords do not match.',
    'auth.closed': 'Registration is closed on this server.', 'auth.expired': 'Your session has expired. Please sign in again.',
    'auth.required': 'This field is required.', 'auth.age': 'You must be at least {n} years old.',
    'auth.mail_off': 'E-mail is not set up on this server, so no code can be sent. The administrator can reset your password with “npm run admin”.',
    'auth.verify_title': 'Confirm your e-mail', 'auth.verify_text': 'We sent a 6-digit code to {email}.', 'auth.verify_btn': 'Confirm',
    'auth.resend': 'Send again', 'auth.resend_in': 'Send again in {n} s', 'auth.verified': 'E-mail confirmed.', 'auth.sent': 'Code sent.',
    'auth.offline_title': 'Can’t reach the server', 'auth.offline_text': 'Check that Cairn is running and that your connection is up.',
    'auth.gate_title': 'Confirm your e-mail', 'auth.gate_text': 'To use {app}, confirm the address {email}. Enter the 6-digit code from our e-mail.',
    'auth.gate_signout': 'Sign out', 'auth.change_email': 'Use another address', 'auth.new_email': 'New e-mail address',
    'auth.change_hint': 'Enter your password to confirm the change. The code will go to the new address.', 'auth.change_btn': 'Send code'
  },
  ru: {
    'auth.captcha': 'Введите шесть цифр', 'auth.refresh': 'Обновить задание', 'auth.listen': 'Прослушать цифры',
    'auth.stopAudio': 'Остановить запись', 'auth.audioError': 'Не удалось воспроизвести запись. Повторите попытку.', 'auth.newCaptcha': 'Новое задание готово.',
    'auth.factor': 'Код из приложения или резервный код', 'err.factor_required': 'Введите код для завершения входа.',
    'err.bad_factor': 'Код неверен или уже использован. Попробуйте новый код.', 'err.setup_expired': 'Начните настройку заново.',
    'err.factor_enabled': 'Двухфакторная аутентификация уже включена.',
    'err.captcha_required': 'Введите цифры с картинки или из записи.', 'err.captcha_invalid': 'Цифры не совпали. Попробуйте новое задание.',
    'auth.by': 'от {company}', 'auth.signin_title': 'С возвращением', 'auth.signup_title': 'Создайте аккаунт',
    'auth.signup_sub': 'Ваши чаты и проекты хранятся на этом сервере.', 'auth.forgot_title': 'Сброс пароля',
    'auth.forgot_text': 'Введите имя пользователя или e-mail. Если аккаунт существует, мы отправим на почту 6-значный код.',
    'auth.reset_title': 'Проверьте почту', 'auth.reset_text': 'Если такой аккаунт есть, код уже отправлен. Введите его и задайте новый пароль.',
    'auth.username': 'Имя пользователя', 'auth.username_or_email': 'Имя пользователя или e-mail', 'auth.password': 'Пароль', 'auth.new_password': 'Новый пароль',
    'auth.repeat_password': 'Повторите пароль', 'auth.email': 'E-mail', 'auth.birth': 'Дата рождения', 'auth.code': 'Код из 6 цифр',
    'auth.username_hint': '3–24 символа: буквы, цифры, точка, дефис, подчёркивание.', 'auth.email_hint': 'Нужен для восстановления пароля и уведомлений о входе.',
    'auth.birth_hint': 'Нужна только для проверки возраста ({n}+).', 'auth.signin': 'Войти', 'auth.signup': 'Создать аккаунт',
    'auth.forgot': 'Забыли пароль?', 'auth.no_account': 'Нет аккаунта?', 'auth.have_account': 'Уже есть аккаунт?',
    'auth.show': 'Показать пароль', 'auth.hide': 'Скрыть пароль', 'auth.strength.1': 'Слабый', 'auth.strength.2': 'Нормальный', 'auth.strength.3': 'Надёжный',
    'auth.send_code': 'Отправить код', 'auth.reset_btn': 'Сохранить новый пароль', 'auth.back_signin': 'Назад ко входу', 'auth.resend_code': 'Отправить код ещё раз',
    'auth.reset_done': 'Пароль изменён. Теперь можно войти.', 'auth.mismatch': 'Пароли не совпадают.',
    'auth.closed': 'Регистрация на этом сервере закрыта.', 'auth.expired': 'Сессия истекла. Войдите снова.',
    'auth.required': 'Обязательное поле.', 'auth.age': 'Нужно быть не младше {n} лет.',
    'auth.mail_off': 'Почта на этом сервере не настроена, поэтому код отправить нельзя. Администратор может сбросить пароль командой «npm run admin».',
    'auth.verify_title': 'Подтвердите e-mail', 'auth.verify_text': 'Мы отправили код из 6 цифр на {email}.', 'auth.verify_btn': 'Подтвердить',
    'auth.resend': 'Отправить снова', 'auth.resend_in': 'Отправить снова через {n} с', 'auth.verified': 'E-mail подтверждён.', 'auth.sent': 'Код отправлен.',
    'auth.offline_title': 'Нет связи с сервером', 'auth.offline_text': 'Проверьте, что Cairn запущен и что есть подключение к сети.',
    'auth.gate_title': 'Подтвердите e-mail', 'auth.gate_text': 'Чтобы пользоваться {app}, подтвердите адрес {email}. Введите код из 6 цифр из нашего письма.',
    'auth.gate_signout': 'Выйти', 'auth.change_email': 'Другой адрес', 'auth.new_email': 'Новый e-mail',
    'auth.change_hint': 'Введите пароль, чтобы подтвердить смену. Код придёт на новый адрес.', 'auth.change_btn': 'Отправить код'
  }
});

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,24}$/;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const todayIso = () => new Date().toISOString().slice(0, 10);

function ageOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
  return age;
}

/** Labelled input with its own error line; the typed value lives in `values` so a language switch keeps it. */
function makeField(values, { name, label, type = 'text', autocomplete, placeholder, hint, inputmode, maxlength, cls = '', min, max }) {
  const id = `auth-${name}`;
  const input = h('input', {
    class: ['input', cls], id, name, type, autocomplete, placeholder, inputmode, maxlength, min, max, value: values[name] || '',
    spellcheck: 'false', autocapitalize: 'none', autocorrect: 'off'
  });
  const err = h('div', { class: 'error', role: 'alert' });
  const error = (msg) => { err.textContent = msg || ''; if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); };
  input.addEventListener('input', () => { values[name] = input.value; if (err.textContent) error(''); });
  let control = input;
  if (type === 'password') {
    const eye = iconButton('eye', {
      title: t('auth.show'), size: 18, cls: 'sm pw-eye',
      onclick: () => {
        const reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        eye.replaceChildren(icon(reveal ? 'eye-off' : 'eye', { size: 18 }));
        const label2 = t(reveal ? 'auth.hide' : 'auth.show');
        eye.title = label2; eye.setAttribute('aria-label', label2);
      }
    });
    control = h('div', { class: 'pw-wrap' }, input, eye);
  }
  return {
    el: h('div', { class: 'field' }, h('label', { for: id }, label), control, hint && h('div', { class: 'hint' }, hint), err),
    input, error, get value() { return input.value; }
  };
}

/** Three-bar password strength hint under a password field. */
function strengthMeter(field) {
  const label = h('span', { class: 'pw-label' });
  const el = h('div', { class: 'pw-meter', dataset: { level: '0' } }, h('i'), h('i'), h('i'), label);
  const paint = () => {
    const v = field.value;
    let s = 0;
    if (v.length >= 8) s++;
    if ((/[a-z]/.test(v) && /[A-Z]/.test(v)) || (/\d/.test(v) && /[a-z]/i.test(v))) s++;
    if (v.length >= 12 || /[^A-Za-z0-9]/.test(v)) s++;
    if (v.length < 8) s = Math.min(s, 1);
    if (!v) s = 0;
    el.dataset.level = String(s);
    label.textContent = s ? t(`auth.strength.${s}`) : '';
  };
  field.input.addEventListener('input', paint);
  paint();
  return el;
}

const formError = () => h('div', { class: 'form-error', role: 'alert' });
function submitBtn(label) {
  const el = h('button', { type: 'submit', class: 'btn primary lg block' }, h('span', null, label));
  return { el, busy: (b) => { el.disabled = b; el.classList.toggle('is-busy', b); } };
}

function captchaField(purpose) {
  const img = h('img', { width: 230, height: 64, alt: t('auth.captcha'), hidden: true });
  const reply = makeField({}, { name: 'captcha', label: t('auth.captcha'), autocomplete: 'off', inputmode: 'numeric', maxlength: 6 });
  const refresh = iconButton('refresh', { title: t('auth.refresh'), onclick: () => load() });
  const status = h('span', { class: 'sr-only', role: 'status' });
  const player = h('audio', { preload: 'none' });
  const listen = h('button', { type: 'button', class: 'captcha-listen link-btn', disabled: true });
  function paint() {
    listen.replaceChildren(icon(player.paused ? 'volume' : 'stop', { size: 18 }),
      t(player.paused ? 'auth.listen' : 'auth.stopAudio'));
  }
  paint();
  player.onplay = player.onpause = paint;
  listen.onclick = async () => {
    if (!player.paused) { player.pause(); return; }
    player.currentTime = 0;
    try { await player.play(); }
    catch (e) { if (e.name !== 'AbortError') reply.error(t('auth.audioError')); }
  };
  const el = h('div', { class: 'field captcha', hidden: true },
    h('div', { class: 'captcha-image' }, img, refresh), listen, player, status, reply.el);
  let id, url;
  function release() {
    player.pause();
    player.removeAttribute('src');
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  el.addEventListener('dispose', release);
  async function load() {
    if (refresh.disabled) return;
    release();
    el.hidden = false; refresh.disabled = listen.disabled = true;
    id = null; img.hidden = true; reply.input.value = ''; reply.error(''); status.textContent = '';
    try {
      const r = await api.post('/api/auth/captcha', { purpose, lang: getLang() });
      if (!el.isConnected) return;
      id = r.id; img.src = r.image; img.hidden = false;
      const bytes = Uint8Array.from(atob(r.audio), ch => ch.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      player.src = url;
      listen.disabled = false;
      status.textContent = t('auth.newCaptcha');
    } catch (e) { reply.error(errorText(e)); }
    finally { refresh.disabled = false; }
  }
  if (S.features.captcha === 'always' || (purpose !== 'login' && S.features.captcha !== 'off')) load();
  return {
    el, value: () => el.hidden ? undefined : { id, answer: reply.value.trim() },
    retry(e) { if (!el.hidden || e.code === 'captcha_required' || e.code === 'captcha_invalid') load(); }
  };
}

export function mountAuth(root) {
  const values = { identifier: '', username: '', password: '', email: '', birth: '', code: '', newpw: '', newpw2: '' };
  let screen = 'signin';
  let ctx = null;                                    // { identifier } between "forgot" and "reset"
  const open = () => S.features.registration !== false;
  const dispose = () => body.querySelector('.captcha')?.dispatchEvent(new Event('dispose'));
  const show = (name) => {
    dispose();
    screen = name;
    const v = SCREENS[name]();
    body.replaceChildren(v.el);
    if (!isTouch()) requestAnimationFrame(() => v.focus?.());
  };
  const link = (text, to) => h('button', { type: 'button', class: 'link-btn', onclick: () => show(to) }, text);
  const switchRow = (text, linkText, to) => h('p', { class: 'auth-switch' }, text && `${text} `, link(linkText, to));

  const SCREENS = {
    signin() {
      const id = makeField(values, { name: 'identifier', label: t('auth.username_or_email'), autocomplete: 'username' });
      const pw = makeField(values, { name: 'password', label: t('auth.password'), type: 'password', autocomplete: 'current-password' });
      const challenge = captchaField('login');
      const factor = makeField({}, { name: 'factor', label: t('auth.factor'), autocomplete: 'one-time-code', maxlength: 32 });
      factor.el.hidden = true;
      const err = formError(); const sub = submitBtn(t('auth.signin'));
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = ''; id.error(''); pw.error('');
          const ident = id.value.trim();
          if (!ident) { id.error(t('auth.required')); id.input.focus(); return; }
          if (!pw.value) { pw.error(t('auth.required')); pw.input.focus(); return; }
          sub.busy(true);
          try { await signIn(ident, pw.value, factor.value, challenge.value()); values.password = ''; }
          catch (x) {
            challenge.retry(x);
            if (x.code === 'factor_required' || x.code === 'bad_factor') {
              factor.el.hidden = false; factor.input.value = ''; factor.input.focus();
            }
            err.textContent = errorText(x);
          }
          finally { sub.busy(false); }
        }
      }, id.el, pw.el, factor.el, challenge.el, h('div', { class: 'auth-forgot' }, link(t('auth.forgot'), 'forgot')), err, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.signin_title')), form,
          open() ? switchRow(t('auth.no_account'), t('auth.signup'), 'signup') : h('p', { class: 'auth-switch muted' }, t('auth.closed'))),
        focus: () => (values.identifier ? pw : id).input.focus()
      };
    },

    signup() {
      const challenge = captchaField('register');
      const minAge = S.features.minAge || 13;
      const un = makeField(values, { name: 'username', label: t('auth.username'), autocomplete: 'username', hint: t('auth.username_hint'), maxlength: 24 });
      const pw = makeField(values, { name: 'password', label: t('auth.password'), type: 'password', autocomplete: 'new-password' });
      const em = makeField(values, { name: 'email', label: t('auth.email'), type: 'email', autocomplete: 'email', hint: t('auth.email_hint'), inputmode: 'email' });
      const bd = makeField(values, { name: 'birth', label: t('auth.birth'), type: 'date', autocomplete: 'bday', hint: t('auth.birth_hint', { n: minAge }), min: '1900-01-01', max: todayIso() });
      pw.el.insertBefore(strengthMeter(pw), pw.el.lastChild);
      const err = formError(); const sub = submitBtn(t('auth.signup'));
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = '';
          const checks = [
            [un, !USERNAME_RE.test(un.value.trim()), t('err.bad_username')],
            [pw, pw.value.length < 8, t('err.weak_password')],
            [em, !EMAIL_RE.test(em.value.trim()), t('err.bad_email')],
            [bd, !/^\d{4}-\d{2}-\d{2}$/.test(bd.value), t('err.bad_birth')]
          ];
          let first = null;
          for (const [f, bad, msg] of checks) { f.error(bad ? msg : ''); if (bad && !first) first = f; }
          if (!first && ageOf(bd.value) < minAge) { bd.error(t('auth.age', { n: minAge })); first = bd; }
          if (first) { first.input.focus(); return; }
          sub.busy(true);
          try { await signUp({ username: un.value.trim(), password: pw.value, email: em.value.trim(), birth: bd.value, captcha: challenge.value() }); values.password = ''; }
          catch (x) {
            challenge.retry(x);
            const field = { bad_username: un, username_taken: un, weak_password: pw, bad_email: em, email_taken: em, bad_birth: bd, too_young: bd }[x.code];
            if (field) { field.error(errorText(x)); field.input.focus(); } else err.textContent = errorText(x);
          } finally { sub.busy(false); }
        }
      }, un.el, pw.el, em.el, bd.el, challenge.el, err, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.signup_title')), h('p', { class: 'auth-sub' }, t('auth.signup_sub')), form,
          switchRow(t('auth.have_account'), t('auth.signin'), 'signin')),
        focus: () => un.input.focus()
      };
    },

    forgot() {
      const challenge = captchaField('forgot');
      const id = makeField(values, { name: 'identifier', label: t('auth.username_or_email'), autocomplete: 'username' });
      const err = formError(); const note = h('div', { class: 'auth-note', hidden: true }); const sub = submitBtn(t('auth.send_code'));
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = ''; note.hidden = true;
          const ident = id.value.trim();
          if (!ident) { id.error(t('auth.required')); id.input.focus(); return; }
          sub.busy(true);
          try {
            const r = await api.post('/api/auth/forgot', { identifier: ident, captcha: challenge.value() });
            if (r?.mailReady === false) { note.textContent = t('auth.mail_off'); note.hidden = false; }
            else { ctx = { identifier: ident }; show('reset'); }
          } catch (x) { challenge.retry(x); err.textContent = errorText(x); }
          finally { sub.busy(false); }
        }
      }, id.el, challenge.el, note, err, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.forgot_title')), h('p', { class: 'auth-sub' }, t('auth.forgot_text')), form,
          switchRow('', t('auth.back_signin'), 'signin')),
        focus: () => id.input.focus()
      };
    },

    reset() {
      if (!ctx) return SCREENS.forgot();
      const code = makeField(values, { name: 'code', label: t('auth.code'), autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 6, cls: 'code-input' });
      const pw = makeField(values, { name: 'newpw', label: t('auth.new_password'), type: 'password', autocomplete: 'new-password' });
      const pw2 = makeField(values, { name: 'newpw2', label: t('auth.repeat_password'), type: 'password', autocomplete: 'new-password' });
      pw.el.insertBefore(strengthMeter(pw), pw.el.lastChild);
      const err = formError(); const sub = submitBtn(t('auth.reset_btn'));
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); err.textContent = '';
          const digits = code.value.replace(/\D/g, '');
          const checks = [
            [code, digits.length !== 6, t('err.bad_code')],
            [pw, pw.value.length < 8, t('err.weak_password')],
            [pw2, pw.value !== pw2.value, t('auth.mismatch')]
          ];
          let first = null;
          for (const [f, bad, msg] of checks) { f.error(bad ? msg : ''); if (bad && !first) first = f; }
          if (first) { first.input.focus(); return; }
          sub.busy(true);
          try {
            await api.post('/api/auth/reset', { identifier: ctx.identifier, code: digits, password: pw.value });
            values.identifier = ctx.identifier; values.code = values.newpw = values.newpw2 = values.password = '';
            toast(t('auth.reset_done'), { type: 'success' });
            show('signin');
          } catch (x) {
            const field = { bad_code: code, weak_password: pw }[x.code];
            if (field) { field.error(errorText(x)); field.input.focus(); } else err.textContent = errorText(x);
          } finally { sub.busy(false); }
        }
      }, code.el, pw.el, pw2.el, err, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.reset_title')), h('p', { class: 'auth-sub' }, t('auth.reset_text')), form,
          h('p', { class: 'auth-switch' }, link(t('auth.resend_code'), 'forgot'), ' · ', link(t('auth.back_signin'), 'signin'))),
        focus: () => code.input.focus()
      };
    }
  };

  const langSw = segmented({
    options: [{ value: 'en', label: 'EN' }, { value: 'ru', label: 'RU' }], value: getLang(), label: 'Language',
    onChange: (v) => updateSettings({ lang: v })
  });
  const byLine = h('div', { class: 'auth-by' });
  const paintBrand = () => { byLine.textContent = t('auth.by', { company: S.app.company }); };
  const body = h('div', { class: 'auth-body-host' });
  const card = h('div', { class: 'auth-card glass strong' },
    h('div', { class: 'auth-brand' }, logo({ size: 56, animated: true }), h('div', { class: 'auth-name' }, S.app.assistant), byLine), body);
  const page = h('div', { class: 'auth' }, h('div', { class: 'auth-lang' }, langSw), card);
  root.replaceChildren(page);
  paintBrand();
  show('signin');
  const offLang = onLang(() => { langSw.set(getLang()); paintBrand(); show(screen); });
  return { destroy() { dispose(); offLang(); page.remove(); } };
}

/**
 * Shown instead of the app while the account's e-mail address is not confirmed (the server refuses everything else): enter the code,
 * ask for a new one, give another address if the first was mistyped, or sign out. Says honestly whether the e-mail could be sent.
 */
export function mountVerify(root) {
  const values = { code: '', email: '', password: '' };
  let screen = 'code';
  let left = 0; let timer = 0; let resend = null;
  let shown = null;                                          // { text: () => string, error } — a function, so that a language switch re-words it
  const address = () => S.user?.pendingEmail || S.user?.email || '';
  const status = h('div', { role: 'status', hidden: true });
  const say = (text, error = false) => { shown = text ? { text, error } : null; paintStatus(); };
  const paintStatus = () => {
    status.className = shown ? (shown.error ? 'form-error' : 'auth-note') : '';
    status.textContent = shown ? shown.text() : '';
    status.hidden = !shown;
  };
  const sentNote = () => say(() => t('auth.verify_text', { email: address() }));
  const paintResend = () => {
    if (!resend) return;
    resend.disabled = left > 0;
    resend.textContent = left ? t('auth.resend_in', { n: left }) : t('auth.resend');
  };
  const cooldown = (s) => {
    left = s; clearInterval(timer);
    timer = setInterval(() => { left = Math.max(0, left - 1); paintResend(); if (!left) clearInterval(timer); }, 1000);
    paintResend();
  };
  async function sendAgain() {
    if (left > 0) return;
    say(null);
    try { await api.post('/api/auth/verify/resend'); sentNote(); cooldown(45); }
    catch (e) { if (e.code === 'too_soon') cooldown(45); say(() => errorText(e), true); }
  }
  const go = (name) => { say(null); show(name); };
  const link = (text, onclick) => h('button', { type: 'button', class: 'link-btn', onclick }, text);

  const SCREENS = {
    code() {
      const code = makeField(values, { name: 'code', label: t('auth.code'), autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: 6, cls: 'code-input' });
      const sub = submitBtn(t('auth.verify_btn'));
      resend = h('button', { type: 'button', class: 'link-btn', onclick: () => sendAgain() });
      paintResend();
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); say(null);
          const digits = code.value.replace(/\D/g, '');
          if (digits.length !== 6) { code.error(t('err.bad_code')); code.input.focus(); return; }
          sub.busy(true);
          try { const r = await api.post('/api/auth/verify', { code: digits }); values.code = ''; toast(t('auth.verified'), { type: 'success' }); emailConfirmed(r.user); }
          catch (x) { if (x.code === 'bad_code') { code.error(errorText(x)); code.input.focus(); } else say(() => errorText(x), true); }
          finally { sub.busy(false); }
        }
      }, code.el, status, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.gate_title')), h('p', { class: 'auth-sub' }, t('auth.gate_text', { app: S.app.assistant, email: address() })), form,
          h('p', { class: 'auth-switch' }, resend, ' · ', link(t('auth.change_email'), () => go('change')), ' · ', link(t('auth.gate_signout'), () => signOut()))),
        focus: () => code.input.focus()
      };
    },

    change() {
      const em = makeField(values, { name: 'email', label: t('auth.new_email'), type: 'email', autocomplete: 'email', inputmode: 'email' });
      const pw = makeField(values, { name: 'password', label: t('auth.password'), type: 'password', autocomplete: 'current-password', hint: t('auth.change_hint') });
      const sub = submitBtn(t('auth.change_btn'));
      const form = h('form', {
        class: 'stack', novalidate: true,
        onsubmit: async (e) => {
          e.preventDefault(); say(null);
          em.error(''); pw.error('');
          if (!EMAIL_RE.test(em.value.trim())) { em.error(t('err.bad_email')); em.input.focus(); return; }
          if (!pw.value) { pw.error(t('auth.required')); pw.input.focus(); return; }
          sub.busy(true);
          try {
            const r = await api.patch('/api/me', { email: em.value.trim(), password: pw.value });
            mergeUser(r.user); values.password = ''; values.email = '';
            show('code'); sentNote(); cooldown(45);
          } catch (x) {
            const field = { bad_email: em, email_taken: em, bad_credentials: pw }[x.code];
            if (field) { field.error(errorText(x)); field.input.focus(); } else say(() => errorText(x), true);
          } finally { sub.busy(false); }
        }
      }, em.el, pw.el, status, sub.el);
      return {
        el: h('div', { class: 'auth-body' }, h('h1', null, t('auth.change_email')), form, h('p', { class: 'auth-switch' }, link(t('common.back'), () => go('code')))),
        focus: () => em.input.focus()
      };
    }
  };

  const show = (name) => {
    screen = name;
    const v = SCREENS[name]();
    body.replaceChildren(v.el);
    paintStatus();
    if (!isTouch()) requestAnimationFrame(() => v.focus?.());
  };
  const langSw = segmented({
    options: [{ value: 'en', label: 'EN' }, { value: 'ru', label: 'RU' }], value: getLang(), label: 'Language',
    onChange: (v) => updateSettings({ lang: v })
  });
  const byLine = h('div', { class: 'auth-by' });
  const paintBrand = () => { byLine.textContent = t('auth.by', { company: S.app.company }); };
  const body = h('div', { class: 'auth-body-host' });
  const card = h('div', { class: 'auth-card glass strong' },
    h('div', { class: 'auth-brand' }, logo({ size: 56, animated: true }), h('div', { class: 'auth-name' }, S.app.assistant), byLine), body);
  const page = h('div', { class: 'auth' }, h('div', { class: 'auth-lang' }, langSw), card);
  root.replaceChildren(page);
  paintBrand();
  // what the person should know at once: the code is on its way, or it could not be sent (and why)
  if (!S.features.mail) say(() => errorText({ code: 'mail_off' }), true);
  else if (S.codeMail === 'sent') { sentNote(); cooldown(45); }
  else if (S.codeMail) say(() => errorText({ code: `mail_${S.codeMail}` }), true);
  show('code');
  const offLang = onLang(() => { langSw.set(getLang()); paintBrand(); show(screen); });
  return { destroy() { clearInterval(timer); offLang(); page.remove(); } };
}

/** Modal to enter the e-mail confirmation code (opened from Settings when a confirmed account changes its address). */
export function openVerifyEmail() {
  const email = S.user?.pendingEmail || S.user?.email || '';
  const code = h('input', {
    class: 'input code-input', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '••••••', 'aria-label': t('auth.code'), autofocus: true
  });
  const err = formError();
  let m; let timer = 0; let left = 0;
  const resend = button(t('auth.resend'), { variant: 'ghost sm', onclick: () => sendAgain() });
  const tick = () => {
    left = Math.max(0, left - 1);
    resend.disabled = left > 0;
    resend.firstChild.textContent = left ? t('auth.resend_in', { n: left }) : t('auth.resend');
    if (!left) { clearInterval(timer); timer = 0; }
  };
  const cooldown = (s) => { left = s + 1; clearInterval(timer); timer = setInterval(tick, 1000); tick(); };
  async function sendAgain() {
    err.textContent = '';
    try { await api.post('/api/auth/verify/resend'); toast(t('auth.sent'), { type: 'success' }); cooldown(30); }
    catch (e) { if (e.code === 'too_soon') cooldown(Math.ceil(Number(e.extra?.retryAfter) || 30)); err.textContent = errorText(e); }
  }
  const confirm = button(t('auth.verify_btn'), {
    variant: 'primary',
    onclick: async () => {
      err.textContent = '';
      const c = code.value.replace(/\D/g, '');
      if (c.length !== 6) { err.textContent = t('err.bad_code'); code.focus(); return; }
      confirm.disabled = true;
      try { const r = await api.post('/api/auth/verify', { code: c }); mergeUser(r.user); toast(t('auth.verified'), { type: 'success' }); m.close(); }
      catch (e) { err.textContent = errorText(e); confirm.disabled = false; }
    }
  });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); confirm.click(); } });
  m = openModal({
    title: t('auth.verify_title'), size: 'narrow', onClose: () => clearInterval(timer),
    content: h('div', { class: 'stack' }, h('p', { class: 'muted', style: { margin: 0 } }, t('auth.verify_text', { email })), code, err, h('div', null, resend)),
    footer: [button(t('common.close'), { onclick: () => m.close() }), confirm]
  });
  return { close: () => m.close() };
}
