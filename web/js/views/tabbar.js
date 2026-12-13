// Bottom navigation for phones: Home, Chats, Artifacts, Settings. The shell mounts it under the content slot (a flex child
// of .shell-main, never position: fixed); css/nav.css shows it at ≤ 760px only and hides it while the on-screen keyboard is up.
// The current tab is derived from the route, so back/forward, links and the sidebar keep it right without extra bookkeeping.
import { h, icon, registerIcons } from '../ui.js';
import { register, t, onLang } from '../i18n.js';
import { S, on, navigate, isRunning } from '../state.js';

register({
  en: { 'nav.label': 'Main navigation', 'nav.home': 'Home', 'nav.chats': 'Chats', 'nav.artifacts': 'Artifacts', 'nav.settings': 'Settings' },
  ru: { 'nav.label': 'Основная навигация', 'nav.home': 'Главная', 'nav.chats': 'Чаты', 'nav.artifacts': 'Артефакты', 'nav.settings': 'Настройки' }
});

// One closed outline, so the selected tab can fill it with the accent colour (the door is a notch, not a second shape).
registerIcons({ home: '<path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.2a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5.2H5.5A1.5 1.5 0 0 1 4 19z"/>' });

/** Order of the bar. The direction of a screen change follows it: a tab to the right enters from the right (js/main.js). */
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

const ICONS = { home: 'home', chats: 'message', artifacts: 'layers', settings: 'settings' };
const PATHS = { home: '/', artifacts: '/artifacts' };       // the tabs that are pages; Chats and Settings open a sheet

/**
 * createTabbar({ openChats, openSettings }) → { el, destroy }
 * The two callbacks come from the shell, which owns the drawer and imports the settings sheet (no import cycle here).
 */
export function createTabbar({ openChats, openSettings } = {}) {
  const offs = [];
  const tabs = {};
  const dot = h('span', { class: 'tab-dot', 'aria-hidden': 'true' });
  const track = h('div', { class: 'tabbar-track' }, h('span', { class: 'tab-ind', 'aria-hidden': 'true' }));
  const el = h('nav', { class: 'tabbar' }, track);
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  const selected = () => tabOfRoute(S.route);

  // A second tap on the current tab goes back to the root of its section: no reload, just the section's own path and its top.
  function toTop() {
    const scroller = document.querySelector('.shell-content > .home, .shell-content > .artifacts, .shell-content .chat-scroll');
    scroller?.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' });
  }
  function pick(id) {
    const again = TABS[selected()] === id;
    navigate(PATHS[id]);                                   // same path → no history entry, and the root path drops any query
    if (again) toTop();
  }

  function make(id, { href, onclick, ...aria }) {
    const kids = [h('span', { class: 'tab-ico' }, icon(ICONS[id], { size: 24 }), id === 'chats' && dot), h('span', { class: 'tab-lbl' })];
    const tab = href
      ? h('a', {
        class: 'tab', href, dataset: { tab: id },
        onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return; e.preventDefault(); onclick(); }
      }, kids)
      : h('button', { type: 'button', class: 'tab', dataset: { tab: id }, onclick, ...aria }, kids);
    tabs[id] = tab;
    track.append(tab);
  }
  make('home', { href: '/', onclick: () => pick('home') });
  make('chats', { onclick: () => openChats?.(), 'aria-controls': 'sidebar', 'aria-expanded': 'false' });
  make('artifacts', { href: '/artifacts', onclick: () => pick('artifacts') });
  make('settings', { onclick: () => openSettings?.(), 'aria-haspopup': 'dialog' });

  // ── the selected tab: aria-current, the sliding indicator and the icon's spring ──
  let shown = null;
  function pop(tab) {
    const ico = tab.firstChild;
    ico.classList.remove('pop'); void ico.offsetWidth; ico.classList.add('pop');
    ico.addEventListener('animationend', () => ico.classList.remove('pop'), { once: true });
  }
  function syncSelection() {
    const idx = selected();
    TABS.forEach((id, i) => { if (i === idx) tabs[id].setAttribute('aria-current', 'page'); else tabs[id].removeAttribute('aria-current'); });
    track.style.setProperty('--i', String(Math.max(0, idx)));
    track.dataset.sel = idx < 0 ? 'none' : String(idx);
    if (shown !== null && idx >= 0 && idx !== shown) pop(tabs[TABS[idx]]);
    shown = idx;
  }

  // ── Chats: a dot while some chat has a new reply or is answering (the same rule as the sidebar rows) ──
  function chatsNote() {
    const here = S.route.name === 'chat' ? S.route.id : null;
    if (S.chats.some(c => isRunning(c.id))) return t('shell.running');
    if (S.chats.some(c => c.unread && c.id !== here)) return t('shell.unread');
    return '';
  }
  function syncChats() {
    const note = chatsNote();
    dot.classList.toggle('on', !!note);
    if (note) tabs.chats.setAttribute('aria-label', `${t('nav.chats')}, ${note}`); else tabs.chats.removeAttribute('aria-label');
    tabs.chats.setAttribute('aria-expanded', String(S.sidebarOpen));
  }
  function paintText() {
    el.setAttribute('aria-label', t('nav.label'));
    for (const id of TABS) tabs[id].lastChild.textContent = t(`nav.${id}`);
    syncChats();
  }

  // ── keyboard: browsers report it as html.kb-open (js/viewport.js) and css/nav.css hides the bar for that. The Android shell
  // shrinks the web view itself, which that check cannot see, so a text field in focus plus a window that has become clearly
  // shorter than it was counts as a keyboard too (the bar comes back as soon as the window is tall again, even while the field keeps focus).
  const root = document.documentElement;
  const touch = matchMedia('(pointer: coarse)');
  const editable = (n) => !!n && (n.isContentEditable || n.tagName === 'TEXTAREA' || (n.tagName === 'INPUT' && !/^(button|checkbox|radio|range|submit|reset|file|color|image)$/i.test(n.type)));
  let tall = innerHeight; let width = innerWidth;
  function syncKeyboard() {
    const editing = touch.matches && editable(document.activeElement);
    if (innerWidth !== width) { width = innerWidth; tall = innerHeight; }     // rotated or resized: measure again
    if (!editing) tall = innerHeight;
    const kb = editing && tall - innerHeight > 120;
    el.classList.toggle('kb', kb);
    root.classList.toggle('has-tabbar', !kb);
  }

  syncSelection(); paintText(); syncKeyboard();
  const listen = (target, ev, fn) => { target.addEventListener(ev, fn); offs.push(() => target.removeEventListener(ev, fn)); };
  listen(window, 'resize', syncKeyboard); listen(document, 'focusin', syncKeyboard); listen(document, 'focusout', () => setTimeout(syncKeyboard, 0));
  offs.push(
    on('route', () => { syncSelection(); syncChats(); }),
    on('chats', syncChats), on('runs', syncChats), on('sidebar', syncChats),
    onLang(paintText));

  return {
    el,
    destroy() { offs.forEach(f => f()); root.classList.remove('has-tabbar'); el.remove(); }
  };
}
