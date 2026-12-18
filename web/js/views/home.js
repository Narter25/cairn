// Home: a small animated logo, a greeting and the composer. No prompt suggestions on purpose.
import { h, store } from '../ui.js';
import { register, t, onLang } from '../i18n.js';
import { S, on } from '../state.js';
import { logo } from '../logo.js';
import { dayPart, pickGreeting, tidyGreeting } from '../greeting.js';
import { createComposer } from './composer.js';
import { startNewChat } from './chat.js';

register({
  en: { 'home.privacy': 'External AI providers receive chat content. Keep passwords, keys and confidential data out of messages and files.' },
  ru: { 'home.privacy': 'Внешние ИИ-сервисы получают содержимое чата. Не отправляйте пароли, ключи и конфиденциальные данные в сообщениях и файлах.' }
});

const GREET_KEY = 'cairn.greet';        // id of the greeting shown the last time, so the next showing is a different one

/** "ada" → "Ada"; a name that already uses capitals (iPhone_fan, McFly) is shown exactly as typed. */
function niceName(name = '') {
  if (!name || name !== name.toLowerCase()) return name;
  const [first, ...rest] = Array.from(name);
  return first.toLocaleUpperCase() + rest.join('');
}

export function mountHome(slot) {
  const privacy = h('p', { class: 'home-privacy' }, t('home.privacy'));
  const greet = h('h1', { class: 'home-greet' });
  // The variant is chosen once per showing and kept until the part of the day changes (the 30 s tick must not make the text flicker).
  // A language switch or a changed name only paints the same variant again. The line for a first visit needs the chat list, so
  // the first paint waits for it (but not for longer than a moment: a failed request must not leave the heading empty).
  let shown = null;
  let waiting = !S.chatsLoaded;
  const paint = () => {
    privacy.textContent = t('home.privacy');
    if (waiting) return;
    const now = new Date();
    if (!shown || shown.part !== dayPart(now)) {
      shown = pickGreeting({ date: now, firstVisit: S.chatsLoaded && S.chats.length === 0, last: store.get(GREET_KEY, null) });
      store.set(GREET_KEY, shown.id);
    }
    const text = tidyGreeting(t(shown.key, { name: niceName(S.user?.username) }));
    if (greet.textContent !== text) greet.textContent = text;
  };
  const stopWaiting = () => { if (waiting) { waiting = false; paint(); } };
  const giveUp = setTimeout(stopWaiting, 1500);
  const composer = createComposer({
    chatId: null, getChat: () => null, onStop() {}, isRunning: () => false, autofocus: true,
    async onSend(payload) {
      root.classList.add('sending');
      try { await startNewChat(payload); }
      finally { root.classList.remove('sending'); }
    }
  });
  const root = h('section', { class: 'home' },
    h('div', { class: 'home-hero' }, logo({ size: 51, animated: true }), greet),
    h('div', { class: 'home-composer' }, composer.el, privacy));
  slot.replaceChildren(root);
  paint();
  const offs = [
    on('tick', paint), onLang(paint), on('user', paint), on('chats', () => { if (S.chatsLoaded) stopWaiting(); }),
    on('composer:fill', ({ text, chatId } = {}) => { if (chatId) return; composer.setText(text ?? ''); composer.focus(); })
  ];
  return { destroy() { clearTimeout(giveUp); offs.forEach(f => f()); composer.destroy(); root.remove(); } };
}
