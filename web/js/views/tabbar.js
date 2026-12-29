// Route order drives transitions. The sidebar is the only navigation menu.
import { register } from '../i18n.js';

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
