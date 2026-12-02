// App shell: sidebar with the chat list, top bar and the content slot where home / chat mount.
import { h, icon, iconButton, button, openMenu, openModal, confirmDialog, promptDialog, toast, copyText, avatarEl, saveAs, store, isMobile, rafThrottle, spinner } from '../ui.js';
import { register, t, onLang, dayBucket } from '../i18n.js';
import { S, on, navigate, setSidebar, chatById, upsertChat, removeChat, isRunning, quotaView, currentModelId, modelById, reportError } from '../state.js';
import { api, urls } from '../api.js';
import { logo } from '../logo.js';
import { openSettings } from './settings.js';
import { openVerifyEmail } from './auth.js';

register({
  en: {
    'shell.menu': 'Menu', 'shell.chats': 'Chats', 'shell.search': 'Search chats', 'shell.no_chats': 'No chats yet', 'shell.no_chats_hint': 'Your conversations will be kept here.', 'shell.no_match_hint': 'Try a different word.',
    'shell.no_match': 'Nothing found', 'shell.collapse': 'Hide sidebar', 'shell.rename_title': 'Rename chat',
    'shell.delete_title': 'Delete this chat?', 'shell.delete_text': 'The conversation, its project files and attachments will be removed permanently.',
    'shell.share_title': 'Share chat', 'shell.share_text': 'Anyone with this link can read the conversation and see its project (read-only), including later messages. No account is needed.',
    'shell.copy_link': 'Copy link', 'shell.stop_sharing': 'Stop sharing', 'shell.link_copied': 'Link copied', 'shell.sharing_stopped': 'The link no longer works',
    'shell.export': 'Export as Markdown', 'shell.verify_banner': 'Confirm your e-mail so you can recover your password.', 'shell.verify_action': 'Confirm',
    'shell.account': 'Account and settings', 'shell.quota_line': '{model} · {left} of {limit} left', 'shell.quota_used_up': '{model} · limit reached',
    'shell.running': 'Working…', 'shell.unread': 'New reply', 'shell.has_project': 'Has a project', 'shell.shared': 'Shared', 'shell.chat_options': 'Chat options',
    'shell.greet_morning': 'Good morning, {name}', 'shell.greet_afternoon': 'Good afternoon, {name}', 'shell.greet_evening': 'Good evening, {name}', 'shell.greet_night': 'Hello, {name}'
  },
  ru: {
    'shell.menu': 'Меню', 'shell.chats': 'Чаты', 'shell.search': 'Поиск по чатам', 'shell.no_chats': 'Чатов пока нет', 'shell.no_chats_hint': 'Здесь будут храниться ваши разговоры.', 'shell.no_match_hint': 'Попробуйте другое слово.',
    'shell.no_match': 'Ничего не найдено', 'shell.collapse': 'Скрыть панель', 'shell.rename_title': 'Переименовать чат',
    'shell.delete_title': 'Удалить этот чат?', 'shell.delete_text': 'Переписка, файлы проекта и вложения будут удалены безвозвратно.',
    'shell.share_title': 'Поделиться чатом', 'shell.share_text': 'Любой, у кого есть эта ссылка, сможет прочитать переписку и посмотреть проект (только чтение), включая новые сообщения. Аккаунт не нужен.',
    'shell.copy_link': 'Копировать ссылку', 'shell.stop_sharing': 'Закрыть доступ', 'shell.link_copied': 'Ссылка скопирована', 'shell.sharing_stopped': 'Ссылка больше не работает',
    'shell.export': 'Экспорт в Markdown', 'shell.verify_banner': 'Подтвердите e-mail, чтобы можно было восстановить пароль.', 'shell.verify_action': 'Подтвердить',
    'shell.account': 'Аккаунт и настройки', 'shell.quota_line': '{model} · осталось {left} из {limit}', 'shell.quota_used_up': '{model} · лимит исчерпан',
    'shell.running': 'Работает…', 'shell.unread': 'Новый ответ', 'shell.has_project': 'Есть проект', 'shell.shared': 'Доступ по ссылке', 'shell.chat_options': 'Действия с чатом',
    'shell.greet_morning': 'Доброе утро, {name}', 'shell.greet_afternoon': 'Добрый день, {name}', 'shell.greet_evening': 'Добрый вечер, {name}', 'shell.greet_night': 'Привет, {name}'
  }
});

let current = null;
export const getShell = () => current;

// ───────────── chat actions (shared by the sidebar rows and the top-bar ⋯ menu) ─────────────
const safeName = (s) => (s || 'chat').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60) || 'chat';
const known = (id) => !!chatById(id);

async function patchChat(id, patch) {
  try { const r = await api.patch(`/api/chats/${id}`, patch); upsertChat(r.chat); } catch (e) { reportError(e); }
}
async function renameChat(chat) {
  const v = await promptDialog({ title: t('shell.rename_title'), value: chat.title || '', placeholder: t('common.untitled'), confirm: t('common.save') });
  if (v != null) patchChat(chat.id, { title: v });
}
async function deleteChat(chat) {
  const ok = await confirmDialog({ title: t('shell.delete_title'), text: t('shell.delete_text'), confirm: t('common.delete'), danger: true });
  if (!ok) return;
  try { await api.del(`/api/chats/${chat.id}`); removeChat(chat.id); } catch (e) { reportError(e); }
}
async function shareChat(chat) {
  let r;
  try { r = await api.post(`/api/chats/${chat.id}/share`); } catch (e) { reportError(e); return; }
  if (known(chat.id)) upsertChat({ id: chat.id, shared: true });
  const link = `${location.origin}/s/${r.token}`;
  const input = h('input', { class: 'input', readonly: true, value: link, 'aria-label': t('shell.share_title'), onfocus: (e) => e.target.select() });
  let m;
  const copy = button(t('shell.copy_link'), { variant: 'primary', icon: 'copy', onclick: async () => { if (await copyText(link)) toast(t('shell.link_copied'), { type: 'success' }); } });
  const stop = button(t('shell.stop_sharing'), {
    variant: 'danger',
    onclick: async () => {
      try { await api.del(`/api/chats/${chat.id}/share`); if (known(chat.id)) upsertChat({ id: chat.id, shared: false }); toast(t('shell.sharing_stopped')); m.close(); }
      catch (e) { reportError(e); }
    }
  });
  m = openModal({ title: t('shell.share_title'), size: 'narrow', content: h('div', { class: 'stack' }, h('p', { class: 'muted', style: { margin: 0 } }, t('shell.share_text')), input), footer: [stop, copy] });
}

/** Menu items for openMenu(): Rename / Pin / Share / Export / Delete. */
export function chatMenuItems(chat) {
  return [
    { label: t('common.rename'), icon: 'pencil', onClick: () => renameChat(chat) },
    { label: chat.pinned ? t('common.unpin') : t('common.pin'), icon: chat.pinned ? 'pin-off' : 'pin', onClick: () => patchChat(chat.id, { pinned: !chat.pinned }) },
    { label: t('common.share'), icon: 'share', onClick: () => shareChat(chat) },
    { label: t('shell.export'), icon: 'download', onClick: () => saveAs(urls.export(chat.id), `${safeName(chat.title)}.md`) },
    { separator: true },
    { label: t('common.delete'), icon: 'trash', danger: true, onClick: () => deleteChat(chat) }
  ];
}

const setLabel = (btn, text) => { btn.title = text; btn.setAttribute('aria-label', text); };

export function mountShell(root) {
  const offs = [];
  const listen = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); offs.push(() => target.removeEventListener(ev, fn, opts)); };
  const mq = matchMedia('(max-width: 760px)');
  let query = '';
  let tb = { title: null, actions: [], chatId: null };

  function setSb(open, { persist = true } = {}) {
    setSidebar(open);
    if (persist && !mq.matches) store.set('cairn.sidebar', !!open);
  }
  setSb(mq.matches ? false : store.get('cairn.sidebar', true) !== false, { persist: false });

  const el = h('div', { class: 'shell', dataset: { sb: S.sidebarOpen ? 'open' : 'closed' } });
  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar' });
  const backdrop = h('div', { class: 'sb-backdrop', onclick: () => setSb(false, { persist: false }) });
  const topbar = h('header', { class: 'topbar' });
  const content = h('main', { class: 'shell-content' });
  el.append(sidebar, backdrop, h('div', { class: 'shell-main' }, topbar, content));
  root.replaceChildren(el);

  const go = (path) => { navigate(path); if (mq.matches) setSb(false, { persist: false }); };

  // ───── sidebar ─────
  const searchInput = h('input', { class: 'sb-search-input', type: 'text', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false', oninput: () => { query = searchInput.value; renderList(); } });
  const list = h('nav', { class: 'sb-list' });
  const foot = h('div', { class: 'sb-foot' });
  const brandBtn = h('button', { type: 'button', class: 'sb-brand', onclick: () => go('/') }, logo({ size: 28, animated: true }), h('span'));
  const collapse = iconButton('panel-left', { cls: 'sb-collapse', onclick: () => setSb(false) });
  const newBtn = button(null, { icon: 'new-chat', cls: 'block sb-new', onclick: () => go('/') });
  newBtn.append(h('span'));
  const searchBox = h('label', { class: 'sb-search' }, icon('search', { size: 16 }), searchInput);
  sidebar.append(h('div', { class: 'sb-head' }, brandBtn, collapse), newBtn, searchBox, list, foot);

  function chatRow(c) {
    const active = S.route.name === 'chat' && S.route.id === c.id;
    const more = iconButton('more', { title: t('shell.chat_options'), size: 18, cls: 'sb-more sm', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openMenu(more, chatMenuItems(c), { align: 'end' }); } });
    const marks = h('span', { class: 'sb-marks' },
      isRunning(c.id) && h('span', { title: t('shell.running') }, spinner(14)),
      c.unread && !active && h('span', { class: 'sb-dot', title: t('shell.unread') }),
      c.project && h('span', { class: 'sb-mark', title: t('shell.has_project') }, icon('layers', { size: 14 })),
      c.shared && h('span', { class: 'sb-mark', title: t('shell.shared') }, icon('link', { size: 14 })));
    const a = h('a', {
      class: ['sb-row', active && 'active'], href: urls.chatPath(c.id), 'aria-current': active ? 'page' : null,
      onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(urls.chatPath(c.id)); }
    }, h('span', { class: 'sb-title' }, c.title || t('common.untitled')), marks, more);
    a.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, chatMenuItems(c)); });
    return a;
  }

  function renderList() {
    if (!S.chatsLoaded) { list.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'skeleton sb-skel' }))); return; }
    const q = query.trim().toLowerCase();
    const chats = S.chats.filter(c => !q || (c.title || t('common.untitled')).toLowerCase().includes(q));
    if (!chats.length) {
      list.replaceChildren(h('div', { class: 'sb-empty' },
        h('span', { class: 'sb-empty-ico' }, icon(q ? 'search' : 'message', { size: 20 })),
        h('b', {}, q ? t('shell.no_match') : t('shell.no_chats')),
        h('span', { class: 'muted' }, q ? t('shell.no_match_hint') : t('shell.no_chats_hint'))));
      return;
    }
    const groups = [];
    const pinned = chats.filter(c => c.pinned);
    if (pinned.length) groups.push(['pinned', pinned]);
    const byDay = {};
    for (const c of chats) if (!c.pinned) (byDay[dayBucket(c.updatedAt)] ||= []).push(c);
    for (const b of ['today', 'yesterday', 'week', 'month', 'older']) if (byDay[b]) groups.push([b, byDay[b]]);
    list.replaceChildren(...groups.map(([b, items]) => h('section', { class: 'sb-group' }, h('h3', null, t(`bucket.${b}`)), items.map(chatRow))));
  }

  function renderFoot() {
    const u = S.user;
    if (!u) { foot.replaceChildren(); return; }
    const m = modelById(currentModelId());
    const q = m ? quotaView(m.id) : null;
    const line = !m ? '' : q.blocked ? t('shell.quota_used_up', { model: m.label }) : t('shell.quota_line', { model: m.label, left: q.remaining, limit: q.limit });
    const frac = q?.limit ? q.remaining / q.limit : 0;
    foot.replaceChildren(...[
      u.emailVerified === false && S.features.mail ? h('div', { class: 'sb-banner' }, icon('mail', { size: 16 }), h('span', null, t('shell.verify_banner')), button(t('shell.verify_action'), { variant: 'sm', onclick: () => openVerifyEmail() })) : null,
      h('div', { class: 'sb-user-row' },
        h('button', { type: 'button', class: 'sb-user', title: t('shell.account'), onclick: () => openSettings() },
          avatarEl(u, 34), h('span', { class: 'sb-user-text' }, h('b', { class: 'truncate' }, u.username), h('span', { class: 'sb-quota-line truncate' }, line))),
        iconButton('settings', { title: t('common.settings'), onclick: () => openSettings() })),
      m ? h('div', { class: ['progress sb-quota', frac <= 0.2 && 'warn', q.blocked && 'danger'], style: { '--p': `${Math.round(frac * 100)}%` } }, h('i')) : null].filter(Boolean));
  }

  // ───── top bar ─────
  const menuBtn = iconButton('menu', { glass: true, cls: 'tb-menu', onclick: () => toggleSb() });
  const titleEl = h('div', { class: 'tb-title', ondblclick: () => { if (tb.chatId && !mq.matches) renameChat(chatById(tb.chatId) || { id: tb.chatId, title: '' }); } });
  const actionsEl = h('div', { class: 'tb-actions' });
  const moreBtn = iconButton('more', { glass: true, cls: 'tb-more', onclick: () => openMenu(moreBtn, chatMenuItems(chatById(tb.chatId) || { id: tb.chatId, title: '', pinned: false }), { align: 'end' }) });
  topbar.append(menuBtn, titleEl, actionsEl, moreBtn);
  function syncTopbar() {
    const c = tb.chatId ? chatById(tb.chatId) : null;
    titleEl.textContent = tb.title ?? (tb.chatId ? (c?.title || t('common.untitled')) : '');
    actionsEl.replaceChildren(...tb.actions);
    moreBtn.hidden = !tb.chatId;
  }

  const toggleSb = () => setSb(!S.sidebarOpen, { persist: !mq.matches });

  function applyLang() {
    const name = S.app.assistant || 'Cairn';
    brandBtn.lastChild.textContent = name; brandBtn.title = name;
    setLabel(collapse, t('shell.collapse')); setLabel(menuBtn, t('shell.menu')); setLabel(moreBtn, t('shell.chat_options'));
    newBtn.lastChild.textContent = t('common.new_chat');
    searchInput.placeholder = t('shell.search'); searchInput.setAttribute('aria-label', t('shell.search'));
    list.setAttribute('aria-label', t('shell.chats'));
    renderList(); renderFoot(); syncTopbar();
  }

  // ───── wiring ─────
  const paintSb = () => { el.dataset.sb = S.sidebarOpen ? 'open' : 'closed'; };
  const listThrottled = rafThrottle(renderList);
  offs.push(
    on('sidebar', paintSb), on('chats', () => { listThrottled(); syncTopbar(); }), on('runs', listThrottled),
    on('route', () => { if (mq.matches) setSb(false, { persist: false }); renderList(); }),
    on('quota', renderFoot), on('settings', renderFoot), on('user', renderFoot), on('models', renderFoot), on('tick', renderFoot),
    onLang(applyLang));
  listen(mq, 'change', () => setSb(mq.matches ? false : store.get('cairn.sidebar', true) !== false, { persist: false }));
  listen(document, 'keydown', (e) => {
    if (e.key === 'Escape' && mq.matches && S.sidebarOpen && !document.querySelector('.menu-layer, .modal-backdrop')) setSb(false, { persist: false });
  });
  let swipe = null;                                         // edge swipe opens the drawer, a swipe back closes it (phones)
  listen(document, 'touchstart', (e) => { swipe = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, open: S.sidebarOpen } : null; }, { passive: true });
  listen(document, 'touchmove', (e) => {
    if (!swipe || !mq.matches) return;
    const dx = e.touches[0].clientX - swipe.x;
    if (Math.abs(e.touches[0].clientY - swipe.y) > 40) { swipe = null; return; }
    if (!swipe.open && swipe.x < 24 && dx > 60) { setSb(true, { persist: false }); swipe = null; }
    else if (swipe.open && dx < -60) { setSb(false, { persist: false }); swipe = null; }
  }, { passive: true });

  applyLang();

  current = {
    content,
    setTopbar(o = {}) {
      if ('title' in o) tb.title = o.title ?? null;
      if ('actions' in o) tb.actions = o.actions || [];
      if ('chatId' in o) tb.chatId = o.chatId ?? null;
      syncTopbar();
    },
    openSidebar: () => setSb(true, { persist: !mq.matches }),
    closeSidebar: () => setSb(false, { persist: !mq.matches }),
    toggleSidebar: toggleSb,
    focusSearch() { setSb(true, { persist: false }); requestAnimationFrame(() => searchInput.focus()); },
    destroy() {
      listThrottled.cancel(); offs.forEach(f => f()); el.remove();
      if (current?.content === content) current = null;
    }
  };
  return current;
}
