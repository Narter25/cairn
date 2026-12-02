// Home: a small animated logo, a greeting and the composer. No prompt suggestions on purpose.
import { h } from '../ui.js';
import { t, onLang } from '../i18n.js';
import { S, on } from '../state.js';
import { logo } from '../logo.js';
import { createComposer } from './composer.js';
import { startNewChat } from './chat.js';

function dayPart(date = new Date()) {
  const hr = date.getHours();
  return hr >= 5 && hr < 12 ? 'morning' : hr < 18 ? 'afternoon' : hr < 23 ? 'evening' : 'night';
}

/** "ada" → "Ada"; a name that already uses capitals (iPhone_fan, McFly) is shown exactly as typed. */
function niceName(name = '') {
  if (!name || name !== name.toLowerCase()) return name;
  const [first, ...rest] = Array.from(name);
  return first.toLocaleUpperCase() + rest.join('');
}

export function mountHome(slot) {
  const greet = h('h1', { class: 'home-greet' });
  const paint = () => { greet.textContent = t(`shell.greet_${dayPart()}`, { name: niceName(S.user?.username) }); };
  const composer = createComposer({
    chatId: null, getChat: () => null, onSend: (payload) => startNewChat(payload), onStop() {}, isRunning: () => false, autofocus: true
  });
  const root = h('section', { class: 'home' },
    h('div', { class: 'home-hero' }, logo({ size: 44, animated: true }), greet),
    h('div', { class: 'home-composer' }, composer.el));
  slot.replaceChildren(root);
  paint();
  const offs = [
    on('tick', paint), onLang(paint), on('user', paint),
    on('composer:fill', ({ text, chatId } = {}) => { if (chatId) return; composer.setText(text ?? ''); composer.focus(); })
  ];
  return { destroy() { offs.forEach(f => f()); composer.destroy(); root.remove(); } };
}
