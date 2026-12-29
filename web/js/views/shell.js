// App shell: sidebar with the chat list, top bar and the content slot where home / chat mount.
import { h, icon, iconButton, button, openMenu, openModal, confirmDialog, promptDialog, toast, copyText, avatarEl, saveAs, store, isMobile, rafThrottle, spinner, onBack } from '../ui.js';
import { register, t, getLang, onLang, dayBucket } from '../i18n.js';
import { S, on, navigate, setSidebar, chatById, upsertChat, removeChat, isRunning, quotaView, currentModelId, modelById, reportError } from '../state.js';
import { api, urls } from '../api.js';
import { logo } from '../logo.js';
import { openSettings } from './settings.js';
import { openVerifyEmail } from './auth.js';
import { mountTimers } from '../timers.js';
import { createTabbar } from './tabbar.js';

register({
  en: {
    'shell.menu': 'Menu', 'shell.chats': 'Chats', 'shell.search': 'Search chats', 'shell.no_chats': 'No chats yet', 'shell.no_chats_hint': 'Your conversations will be kept here.', 'shell.no_match_hint': 'Try a different word.',
    'shell.no_match': 'Nothing found', 'shell.collapse': 'Hide sidebar', 'shell.rename_title': 'Rename chat',
    'shell.delete_title': 'Delete this chat?', 'shell.delete_text': 'The conversation and its project files will be deleted. Other chats keep their attachments.',
    'shell.share_title': 'Share chat', 'shell.share_text': 'Anyone with this link can read the conversation and see its project (read-only), including later messages. No account is needed.',
    'shell.copy_link': 'Copy link', 'shell.stop_sharing': 'Stop sharing', 'shell.link_copied': 'Link copied', 'shell.sharing_stopped': 'The link no longer works',
    'shell.export': 'Export as Markdown', 'shell.verify_banner': 'Confirm your e-mail so you can recover your password.', 'shell.verify_action': 'Confirm',
    'shell.account': 'Account and settings', 'shell.quota_line': '{model} · {left} of {limit} left', 'shell.quota_used_up': '{model} · limit reached',
    'shell.running': 'Working…', 'shell.unread': 'New reply', 'shell.has_project': 'Has a project', 'shell.shared': 'Shared', 'shell.chat_options': 'Chat options',
    // home greeting: shell.greet_<part of the day>_<n>, the weekend ones and the first visit (js/greeting.js picks one; keep both languages in step)
    'shell.greet_morning_1': 'Good morning, {name}', 'shell.greet_morning_2': 'A new day, a new stone, {name}', 'shell.greet_morning_3': 'Morning, {name}. What shall we build?',
    'shell.greet_morning_4': 'Fresh start, {name}', 'shell.greet_morning_5': 'Let’s lay the first stone of the day', 'shell.greet_morning_6': 'Bright and early, {name}',
    'shell.greet_afternoon_1': 'Good afternoon, {name}', 'shell.greet_afternoon_2': 'What are we building today, {name}?', 'shell.greet_afternoon_3': 'Step by step, {name}',
    'shell.greet_afternoon_4': 'Hello, {name}. What’s next?', 'shell.greet_afternoon_5': 'Back to the build, {name}?', 'shell.greet_afternoon_6': 'Stone by stone, {name}',
    'shell.greet_evening_1': 'Good evening, {name}', 'shell.greet_evening_2': 'Evening, {name}. What shall we build?', 'shell.greet_evening_3': 'A calm evening for a good idea',
    'shell.greet_evening_4': 'What shall we work on tonight, {name}?', 'shell.greet_evening_5': 'One more stone before the night, {name}?', 'shell.greet_evening_6': 'Welcome back, {name}',
    'shell.greet_night_1': 'A quiet night — good for focus', 'shell.greet_night_2': 'Hello, {name}. The night is yours', 'shell.greet_night_3': 'Late hours, clear head, {name}',
    'shell.greet_night_4': 'Night shift, {name}? Step by step', 'shell.greet_night_5': 'The world is quiet, {name}', 'shell.greet_night_6': 'Calm hours, {name} — take your time',
    'shell.greet_weekend_1': 'Happy weekend, {name}', 'shell.greet_weekend_2': 'A weekend project, {name}?', 'shell.greet_weekend_3': 'No rush today, {name}',
    'shell.greet_first': 'Welcome, {name}'
  },
  ru: {
    'shell.menu': 'Меню', 'shell.chats': 'Чаты', 'shell.search': 'Поиск по чатам', 'shell.no_chats': 'Чатов пока нет', 'shell.no_chats_hint': 'Здесь будут храниться ваши разговоры.', 'shell.no_match_hint': 'Попробуйте другое слово.',
    'shell.no_match': 'Ничего не найдено', 'shell.collapse': 'Скрыть панель', 'shell.rename_title': 'Переименовать чат',
    'shell.delete_title': 'Удалить этот чат?', 'shell.delete_text': 'Переписка и проект будут удалены. Общие вложения останутся в других чатах.',
    'shell.share_title': 'Поделиться чатом', 'shell.share_text': 'Любой, у кого есть эта ссылка, сможет прочитать переписку и посмотреть проект (только чтение), включая новые сообщения. Аккаунт не нужен.',
    'shell.copy_link': 'Копировать ссылку', 'shell.stop_sharing': 'Закрыть доступ', 'shell.link_copied': 'Ссылка скопирована', 'shell.sharing_stopped': 'Ссылка больше не работает',
    'shell.export': 'Экспорт в Markdown', 'shell.verify_banner': 'Подтвердите e-mail, чтобы можно было восстановить пароль.', 'shell.verify_action': 'Подтвердить',
    'shell.account': 'Аккаунт и настройки', 'shell.quota_line': '{model} · {left} из {limit}', 'shell.quota_used_up': '{model} · лимит исчерпан',
    'shell.running': 'Работает…', 'shell.unread': 'Новый ответ', 'shell.has_project': 'Есть проект', 'shell.shared': 'Доступ по ссылке', 'shell.chat_options': 'Действия с чатом',
    'shell.greet_morning_1': 'Доброе утро, {name}', 'shell.greet_morning_2': 'Новый день — новый камень, {name}', 'shell.greet_morning_3': 'Утро, {name}. Что строим?',
    'shell.greet_morning_4': 'Свежее начало, {name}', 'shell.greet_morning_5': 'Заложим первый камень дня', 'shell.greet_morning_6': 'С добрым утром, {name}',
    'shell.greet_afternoon_1': 'Добрый день, {name}', 'shell.greet_afternoon_2': 'Что строим сегодня, {name}?', 'shell.greet_afternoon_3': 'Шаг за шагом, {name}',
    'shell.greet_afternoon_4': 'Привет, {name}. Что дальше?', 'shell.greet_afternoon_5': 'Продолжим стройку, {name}?', 'shell.greet_afternoon_6': 'Камень за камнем, {name}',
    'shell.greet_evening_1': 'Добрый вечер, {name}', 'shell.greet_evening_2': 'Вечер, {name}. Что строим?', 'shell.greet_evening_3': 'Спокойный вечер для хорошей идеи',
    'shell.greet_evening_4': 'Над чем поработаем этим вечером, {name}?', 'shell.greet_evening_5': 'Ещё один камень до ночи, {name}?', 'shell.greet_evening_6': 'С возвращением, {name}',
    'shell.greet_night_1': 'Тихая ночь — удобно сосредоточиться', 'shell.greet_night_2': 'Ночь, {name}. Никуда не спешим', 'shell.greet_night_3': 'Поздний час, ясная голова, {name}',
    'shell.greet_night_4': 'Ночная смена, {name}? Шаг за шагом', 'shell.greet_night_5': 'Мир затих, {name}', 'shell.greet_night_6': 'Тихие часы, {name} — без спешки',
    'shell.greet_weekend_1': 'Хороших выходных, {name}', 'shell.greet_weekend_2': 'Проект на выходные, {name}?', 'shell.greet_weekend_3': 'Сегодня можно не спешить, {name}',
    'shell.greet_first': 'Добро пожаловать, {name}'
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
const tr=(ru,en)=>getLang()==='ru'?ru:en;
async function shareChat(chat,snapshot=false) {
  let r;
  try { r = await api.post(`/api/chats/${chat.id}/share`,{snapshot,days:7}); } catch (e) { reportError(e); return; }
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
  m = openModal({ title: t('shell.share_title'), size: 'narrow', content: h('div', { class: 'stack' }, h('p', { class: 'muted', style: { margin: 0 } }, snapshot?tr('Снимок без файлов, 7 дней','Snapshot without files, 7 days'):t('shell.share_text')+tr(' Срок 7 дней.',' Expires in 7 days.')), input), footer: [stop, copy] });
}

/** Menu items for openMenu(): Rename / Pin / Share / Export / Delete. */
export function chatMenuItems(chat) {
  return [
    { label: t('common.rename'), icon: 'pencil', onClick: () => renameChat(chat) },
    { label: chat.pinned ? t('common.unpin') : t('common.pin'), icon: chat.pinned ? 'pin-off' : 'pin', onClick: () => patchChat(chat.id, { pinned: !chat.pinned }) },
    ...(!chat.temporary ? [
      {label:tr('Проект','Project'),icon:'layers',onClick:async()=>{
        const workspace=await promptDialog({title:tr('Проект с общей историей','Project with shared history'),value:chat.workspace || '',confirm:t('common.save')});
        if (workspace!=null) patchChat(chat.id,{workspace});
      }},
      {label:t('common.share'),icon:'share',onClick:()=>shareChat(chat)},
      {label:tr('Снимок на 7 дней','7-day snapshot'),icon:'share',onClick:()=>shareChat(chat,true)}
    ]:[]),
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
  const tabbar = createTabbar({ mobile: mq, openSettings, openChats() {
    setSb(true, { persist: false });
    if (!mq.matches) searchInput.focus({ preventScroll: true });
  } });
  el.append(sidebar, backdrop, h('div', { class: 'shell-main' }, topbar, content, tabbar.el));
  root.replaceChildren(el);

  const go = (path) => { navigate(path); if (mq.matches) setSb(false, { persist: false }); };

  // ───── sidebar ─────
  let hits=new Map(),historyTimer;
  function searchHistory() {
    query=searchInput.value;
    const q=query.trim();
    hits.clear(); renderList(); clearTimeout(historyTimer);
    if (q) historyTimer=setTimeout(async()=>{
      try {
        const r=await api.get('/api/history?q='+encodeURIComponent(q));
        if (q!==query.trim()) return;
        hits=new Map(r.hits.reverse().map(hit=>[hit.id,hit])); renderList();
      } catch(e) { reportError(e); }
    },240);
  }
  const searchInput = h('input', { class: 'sb-search-input', type: 'text', enterkeyhint: 'search', autocomplete: 'off', spellcheck: 'false', oninput:searchHistory });
  const list = h('nav', { class: 'sb-list' });
  const foot = h('div', { class: 'sb-foot' });
  const brandBtn = h('button', { type: 'button', class: 'sb-brand', onclick: () => go('/') }, logo({ size: 28, animated: true }), h('span'));
  const collapse = iconButton('panel-left', { cls: 'sb-collapse', onclick: () => setSb(false) });
  const newBtn = h('button', { type: 'button', class: 'sb-link sb-new', onclick: () => { go('/'); content.querySelector('.cmp-input')?.focus(); } }, icon('plus', { size: 20 }));
  const artifactsBtn = h('button', { type: 'button', class: 'sb-link', onclick: () => go('/artifacts') }, icon('layers', { size: 19 }), h('span'));
  newBtn.append(h('span'));
  const searchBox = h('label', { class: 'sb-search' }, icon('search', { size: 19 }), searchInput);
  async function createSpecial(temporary,workspace='') {
    try {
      const r=await api.post('/api/chats',{temporary,workspace}); upsertChat(r.chat); go('/c/'+r.chat.id);
    } catch (e) { reportError(e); }
  }
  const specials=iconButton('more',{title:tr('Проекты и временный чат','Projects and temporary chat'),onclick:()=>openMenu(specials,[
    {label:tr('Временный чат · 24 ч','Temporary chat · 24 h'),onClick:()=>createSpecial(true)},
    {label:tr('Новый проект','New project'),onClick:async()=>{ const name=(await promptDialog({title:tr('Имя проекта','Project name'),confirm:t('common.save')}))?.trim(); if (name) createSpecial(false,name); }},
    ...[...new Set(S.chats.map(c=>c.workspace).filter(Boolean))].map(w=>({label:'+ '+w,onClick:()=>createSpecial(false,w)}))
  ])});
  sidebar.append(h('div', { class: 'sb-head' }, brandBtn, collapse), h('div',{class:'new-line'},newBtn,specials), searchBox, artifactsBtn, list, foot);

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
      onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault();
        const hit=hits.get(c.id);
        if (hit) {
          const modal=openModal({title:c.title || t('common.untitled'),content:h('div',{class:'stack'},h('p',null,hit.text),
            button(tr('Открыть чат','Open chat'),{onclick:async()=>{
              try {
                const state=await api.get('/api/chats/'+c.id);
                if (state.branch!==hit.branch) {
                  if (!await confirmDialog({title:tr('Переключить ветку?','Switch branch?'),text:hit.text,confirm:tr('Открыть','Open')})) return;
                  await api.post('/api/chats/'+c.id+'/branches/'+hit.branch);
                }
                modal.close(); go(urls.chatPath(c.id));
              } catch(e) { reportError(e); }
            }}))});
        } else go(urls.chatPath(c.id)); }
    }, h('span', { class: 'sb-title' }, (c.temporary?'24h · ':c.workspace?c.workspace+' · ':'')+(hits.get(c.id)?.text || c.title || t('common.untitled'))), marks, more);
    a.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu({ x: e.clientX, y: e.clientY }, chatMenuItems(c)); });
    return a;
  }

  function renderList() {
    artifactsBtn.classList.toggle('selected', S.route.name === 'artifacts');
    if (!S.chatsLoaded) { list.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'skeleton sb-skel' }))); return; }
    const q = query.trim().toLowerCase();
    const chats = S.chats.filter(c => !q || hits.has(c.id) || ((c.workspace || '')+' '+(c.title || t('common.untitled'))).toLowerCase().includes(q));
    if (!chats.length) {
      list.replaceChildren(h('div', { class: 'sb-empty' },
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
  const menuBtn = iconButton('menu', { cls: 'tb-menu', onclick: () => toggleSb() });
  const titleEl = h('div', { class: 'tb-title', ondblclick: () => { if (tb.chatId && !mq.matches) renameChat(chatById(tb.chatId) || { id: tb.chatId, title: '' }); } });
  const actionsEl = h('div', { class: 'tb-actions' });
  const moreBtn = iconButton('more', { cls: 'tb-more', onclick: () => openMenu(moreBtn, chatMenuItems(chatById(tb.chatId) || { id: tb.chatId, title: '', pinned: false }), { align: 'end' }) });
  const timers = mountTimers();
  topbar.append(menuBtn, titleEl, actionsEl, timers.el, moreBtn);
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
    artifactsBtn.lastChild.textContent = t('nav.artifacts');
    searchInput.placeholder = t('shell.search'); searchInput.setAttribute('aria-label', t('shell.search'));
    list.setAttribute('aria-label', t('shell.chats'));
    renderList(); renderFoot(); syncTopbar();
  }

  // ───── wiring ─────
  const paintSb = () => { el.dataset.sb = S.sidebarOpen ? 'open' : 'closed'; };
  const listThrottled = rafThrottle(renderList);
  offs.push(
    on('settings:open', () => openSettings()), on('sidebar', paintSb), on('chats', () => { listThrottled(); syncTopbar(); }), on('runs', listThrottled),
    on('route', () => { if (mq.matches) setSb(false, { persist: false }); renderList(); }),
    on('quota', renderFoot), on('settings', renderFoot), on('user', renderFoot), on('models', renderFoot), on('tick', renderFoot),
    onLang(applyLang));
  listen(mq, 'change', () => setSb(mq.matches ? false : store.get('cairn.sidebar', true) !== false, { persist: false }));
  listen(document, 'keydown', (e) => {
    if (e.key === 'Escape' && !e.cairnBack && mq.matches && S.sidebarOpen && !document.querySelector('.menu-layer:not(.leaving), .modal-backdrop:not(.leaving)')) setSb(false, { persist: false });
  });
  offs.push(onBack(() => {                                  // Android Back: the drawer (phones) goes before the screen behind it does
    if (!mq.matches || !S.sidebarOpen) return false;
    setSb(false, { persist: false });
    return true;
  }, 40));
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
      clearTimeout(historyTimer); listThrottled.cancel(); offs.forEach(f => f()); timers.destroy(); tabbar.destroy(); el.remove();
      if (current?.content === content) current = null;
    }
  };
  return current;
}
