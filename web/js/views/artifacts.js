// Artifacts screen (/artifacts): every chat that has a project, newest first, with the two things people do with one — open its
// preview and download the ZIP. It only reads the chat list the shell already keeps (S.chats); it makes no requests of its own.
import { h, icon, button, saveAs } from '../ui.js';
import { register, t, onLang, fmtDate, fmtClock, dayBucket } from '../i18n.js';
import { S, on, navigate, openProjectOf } from '../state.js';
import { urls } from '../api.js';

register({
  en: {
    'artifacts.title': 'Artifacts', 'artifacts.lead': 'Apps, pages and files the assistant made in your chats.',
    'artifacts.open': 'Open', 'artifacts.zip': 'Download ZIP', 'artifacts.changed': 'Changed {when}',
    'artifacts.empty': 'No artifacts yet', 'artifacts.empty_hint': 'Ask for an app, a page or a script in any chat and it will appear here.'
  },
  ru: {
    'artifacts.title': 'Артефакты', 'artifacts.lead': 'Приложения, страницы и файлы, которые ассистент сделал в ваших чатах.',
    'artifacts.open': 'Открыть', 'artifacts.zip': 'Скачать ZIP', 'artifacts.changed': 'Изменено: {when}',
    'artifacts.empty': 'Артефактов пока нет', 'artifacts.empty_hint': 'Попросите приложение, страницу или скрипт в любом чате — они появятся здесь.'
  }
});

/** The chats that carry a project, most recently changed first. */
export const artifactChats = (chats) => chats.filter(c => c.project === true).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

/** "today, 14:32" · "yesterday, 18:05" · "3 Dec" (the year only when it is not this one). */
function when(ts) {
  const day = dayBucket(ts);
  if (day === 'today' || day === 'yesterday') return `${t(`bucket.${day}`).toLowerCase()}, ${fmtClock(ts)}`;
  const thisYear = new Date(ts).getFullYear() === new Date().getFullYear();
  return fmtDate(ts, thisYear ? { day: 'numeric', month: 'short' } : undefined);
}
const zipName = (title) => `${(title || 'project').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60) || 'project'}.zip`;

export function mountArtifacts(slot) {
  const title = h('h1', { class: 'art-title', id: 'artifacts-title' });
  const lead = h('p', { class: 'art-lead' });
  const body = h('div', { class: 'art-body' });
  const root = h('section', { class: 'artifacts', 'aria-labelledby': 'artifacts-title' }, h('div', { class: 'art-inner' }, h('header', { class: 'art-head' }, title, lead), body));
  slot.replaceChildren(root);

  const openProject = (c) => { openProjectOf(c.id); navigate(urls.chatPath(c.id)); };

  function card(c) {
    const name = c.title || t('common.untitled');
    const meta = Number.isFinite(c.updatedAt) ? h('time', { class: 'art-meta', datetime: new Date(c.updatedAt).toISOString() }, t('artifacts.changed', { when: when(c.updatedAt) })) : null;
    const li = h('li', { class: 'art-card' },
      h('div', { class: 'art-main' },
        h('span', { class: 'art-ico' }, icon('layers', { size: 22 })),
        h('div', { class: 'art-text' }, h('b', { class: 'art-name' }, name), meta)),
      h('div', { class: 'art-actions' },
        button(t('artifacts.open'), { variant: 'primary', icon: 'folder-open', 'aria-label': `${t('artifacts.open')}: ${name}`, dataset: { focus: `${c.id}:open` }, onclick: () => openProject(c) }),
        button(t('artifacts.zip'), { icon: 'download', 'aria-label': `${t('artifacts.zip')}: ${name}`, dataset: { focus: `${c.id}:zip` }, onclick: () => saveAs(urls.projectZip(c.id), zipName(c.title)) })));
    // The whole card opens the project for a finger or a mouse; keyboard and screen-reader users have the Open button.
    li.addEventListener('click', (e) => { if (!e.target.closest('a, button')) openProject(c); });
    return li;
  }

  const skeletons = () => h('div', { class: 'art-list', role: 'status', 'aria-label': t('common.loading') }, Array.from({ length: 3 }, () => h('div', { class: 'skeleton art-skel' })));
  const empty = () => h('div', { class: 'art-empty' },
    h('span', { class: 'art-empty-ico' }, icon('layers', { size: 26 })),
    h('b', null, t('artifacts.empty')),
    h('span', { class: 'muted' }, t('artifacts.empty_hint')));

  let sig = '';
  function paint(force = false) {
    title.textContent = t('artifacts.title'); lead.textContent = t('artifacts.lead');
    const ready = S.chatsLoaded !== false;
    const items = ready ? artifactChats(S.chats) : [];
    // Repaint only when something shown has changed: the list also hears about unread marks and running replies,
    // and rebuilding it under a finger or a focused button would drop the press.
    const next = ready ? items.map(c => `${c.id}\t${c.title}\t${c.updatedAt}`).join('\n') : '…';
    if (!force && next === sig) return;
    sig = next;
    const focused = document.activeElement?.closest?.('.art-card') ? document.activeElement.dataset.focus : null;
    if (!ready) body.replaceChildren(skeletons());
    else if (!items.length) body.replaceChildren(empty());
    else body.replaceChildren(h('ul', { class: 'art-list', role: 'list' }, items.map(card)));
    if (focused) body.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }
  paint(true);

  const offs = [on('chats', () => paint()), onLang(() => paint(true))];
  return { destroy() { offs.forEach(f => f()); } };
}
