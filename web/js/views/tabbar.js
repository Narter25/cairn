// Persistent navigation between the landing page and the artifact library.
// The chat drawer and settings dialog keep their own back and focus behaviour.
import { h, icon, registerIcons } from '../ui.js';
import { register, t, onLang } from '../i18n.js';
import { S, on, navigate, isRunning } from '../state.js';

register({
  en: { 'nav.label': 'Main navigation', 'nav.home': 'Home', 'nav.chats': 'Chats', 'nav.artifacts': 'Artifacts', 'nav.settings': 'Settings' },
  ru: { 'nav.label': 'Основная навигация', 'nav.home': 'Главная', 'nav.chats': 'Чаты', 'nav.artifacts': 'Артефакты', 'nav.settings': 'Настройки' }
});

export const TABS = ['home', 'chats', 'artifacts', 'settings'];
/** Index of the tab a route belongs to; -1 when no tab does (a shared page, say). */
export function tabOfRoute(route) {
  const id = route?.name === 'chat' ? 'chats' : route?.name;
  return TABS.indexOf(id);
}
/** Which side a screen enters from when the bar's tab changes from `from` to `to`: 'fwd' (from the right), 'back' (from the left), or '' (no movement). */
export function enterDirection(from, to) {
  return from >= 0 && to >= 0 && from !== to ? (to > from ? 'fwd' : 'back') : '';
}

registerIcons({
  'dock-home': '<path d="M3.3 10.1 10.7 4a2 2 0 0 1 2.6 0l7.4 6.1V18a2.5 2.5 0 0 1-2.5 2.5H5.8A2.5 2.5 0 0 1 3.3 18Z"/><path d="M9.3 16.3h5.4"/>',
  'dock-chats': '<path d="M19.7 11a7 7 0 0 1-7 6.8H8l-4.9 2.4 1-5.3A7.2 7.2 0 0 1 3 11c0-4.4 3.4-7.3 8.3-7.3s8.4 2.9 8.4 7.3Z"/><path d="M8 9.6h6.9M8 13h4.2"/>',
  'dock-artifacts': '<path d="m3 7 9-4.4L21 7l-9 4.4zM3 12l9 4.4 9-4.4M3 17l9 4.4 9-4.4"/>',
  'dock-settings': '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>'
});

export function dockSelection(route, drawer, dialog) {
  if (!['home','artifacts'].includes(route?.name)) return -1;
  return TABS.indexOf(dialog ? 'settings' : drawer ? 'chats' : route.name);
}

export function createTabbar({ mobile, openChats, openSettings }) {
  const track = h('div', { class: 'tabbar-track' },
    h('span', { class: 'tabbar-indicator', 'aria-hidden': 'true' }));
  const el = h('nav', { class: 'tabbar' }, track);
  const badge = h('span', { class: 'dock-badge', 'aria-hidden': 'true', hidden: true });
  let dialog = false;

  function pick(id) {
    if (id === 'chats') return openChats();
    if (id === 'settings') {
      if (dialog) return;
      dialog = true;
      sync();
      openSettings({ onClose: () => { dialog = false; sync(); } });
      return;
    }
    if (id === S.route.name) {
      const gentle = !matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.perf !== 'low';
      el.parentElement.querySelector('.shell-content > .home, .shell-content > .artifacts')
        ?.scrollTo({ top: 0, behavior: gentle ? 'smooth' : 'auto' });
      return;
    }
    navigate(id === 'home' ? '/' : '/artifacts');
  }

  const tabs = TABS.map((id, i) => {
    const button = h('button', { type: 'button', class: 'dock-item', dataset: { tab: id },
      onclick: () => pick(id), onkeydown: e => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        const next = { ArrowRight: i+1, ArrowLeft: i-1, Home: 0, End: tabs.length-1 }[e.key];
        if (!Number.isInteger(next)) return;
        e.preventDefault();
        tabs[(next + tabs.length) % tabs.length].focus();
      } },
    h('span', { class: 'dock-glyph' }, icon('dock-' + id, { size: 23, stroke: 1.8 }), id === 'chats' && badge),
    h('span', { class: 'dock-label' }));
    if (id === 'chats') button.setAttribute('aria-controls', 'sidebar');
    if (id === 'settings') button.setAttribute('aria-haspopup', 'dialog');
    track.append(button);
    return button;
  });

  function sync() {
    const index = dockSelection(S.route, mobile.matches && S.sidebarOpen, dialog);
    el.hidden = index < 0;
    track.style.setProperty('--slot', String(Math.max(0,index)));
    tabs.forEach((button, i) => {
      button.classList.toggle('active', index === i);
      if (i === index && TABS[i] === S.route?.name) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    tabs[1].setAttribute('aria-expanded', String(S.sidebarOpen));
    tabs[3].setAttribute('aria-expanded', String(dialog));
  }
  function status() {
    const note = S.chats.some(c => isRunning(c.id)) ? 'shell.running' :
      S.chats.some(c => c.unread) ? 'shell.unread' : '';
    badge.hidden = !note;
    tabs[1].setAttribute('aria-label', t('nav.chats') + (note ? ', ' + t(note) : ''));
  }
  function labels() {
    el.setAttribute('aria-label', t('nav.label'));
    tabs.forEach((button, i) => { button.title = button.lastChild.textContent = t('nav.' + TABS[i]); });
    status();
  }
  sync();
  labels();
  const off = [on('route', sync), on('sidebar', sync), onLang(labels), on('chats', status), on('runs', status)];
  return { el, destroy() { off.forEach(f => f()); el.remove(); } };
}
