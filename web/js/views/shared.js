// Public read-only page for a shared conversation (/s/<token>): no sign-in, no sidebar.
// The conversation is rendered like in the chat view; the project (if any) opens in the same panel, read-only.
import { h, icon, button, segmented, fileIcon } from '../ui.js';
import { register, t, getLang, onLang, fmtDate, errorText } from '../i18n.js';
import { S, updateSettings } from '../state.js';
import { api } from '../api.js';
import { wordmark } from '../logo.js';
import { MarkdownView } from '../markdown.js';
import { markerCard, createProjectPanel } from './project.js';

register({
  en: {
    'shared.loading': 'Loading the conversation…', 'shared.gone': 'This link is no longer available', 'shared.gone_hint': 'The owner may have stopped sharing this conversation.',
    'shared.open_app': 'Open {name}', 'shared.read_only': 'A read-only copy of a conversation shared from {name}.', 'shared.project': 'Project', 'shared.empty': 'This conversation is empty.'
  },
  ru: {
    'shared.loading': 'Загружаю беседу…', 'shared.gone': 'Эта ссылка больше не работает', 'shared.gone_hint': 'Возможно, владелец закрыл доступ к этой беседе.',
    'shared.open_app': 'Открыть {name}', 'shared.read_only': 'Копия беседы только для чтения, открытая из {name}.', 'shared.project': 'Проект', 'shared.empty': 'В этой беседе пока ничего нет.'
  }
});

const appName = () => S.app?.assistant || 'Cairn';

export function mountShared(root, token) {
  let destroyed = false; let data = null; let panel = null; let projectCount = 0;
  const offs = [];
  const wrap = h('div', { class: 'shared' });
  root.replaceChildren(wrap);

  const projBtn = h('button', { type: 'button', class: 'btn sm proj-btn', hidden: true, onclick: () => togglePanel() }, icon('layers', { size: 16 }), h('span', { class: 'lbl' }), h('span', { class: 'badge' }));
  const title = h('div', { class: 'shared-title' });
  const lang = segmented({ options: [{ value: 'en', label: 'EN' }, { value: 'ru', label: 'RU' }], value: getLang(), label: 'Language', onChange: (v) => updateSettings({ lang: v }) });
  const openApp = h('a', { class: 'btn sm primary', href: '/' });
  const head = h('header', { class: 'shared-head' }, h('a', { class: 'shared-brand', href: '/', 'aria-label': appName() }, wordmark({ size: 26, name: appName(), animated: false })), title, lang, projBtn, openApp);
  const chatEl = h('section', { class: 'chat', dataset: { panel: 'closed' } });
  const col = h('div', { class: 'chat-col' });
  chatEl.append(h('div', { class: 'chat-main' }, h('div', { class: 'chat-scroll' }, col)));

  function paintChrome() {
    openApp.textContent = t('shared.open_app', { name: appName() });
    projBtn.querySelector('.lbl').textContent = t('shared.project');
    projBtn.querySelector('.badge').textContent = String(projectCount);
    projBtn.hidden = !projectCount;
    projBtn.classList.toggle('active', !!panel?.isOpen());
    lang.set(getLang());
  }

  function userMsg(m) {
    const atts = (m.attachments || []).filter((a) => a && !a.group);
    return h('article', { class: 'msg user' }, h('div', { class: 'msg-body' },
      atts.length ? h('div', { class: 'attach-chips' }, atts.map((a) => h('span', { class: 'chip' }, icon(fileIcon(a.kind || a.mime, a.name), { size: 14 }), a.name || ''))) : null,
      m.text ? h('div', { class: 'bubble' }, h('div', { class: 'bubble-text' }, m.text)) : null));
  }
  function assistantMsg(m) {
    const body = h('div', { class: 'a-text' });
    const md = new MarkdownView(body, { sources: m.sources || [], marker: (mk) => markerCard({ ...mk, onOpen: (path) => openPanel({ path, tab: 'code' }) }) });
    md.set(m.text || '', { streaming: false });
    const items = (m.sources || []).filter((s) => /^https?:\/\//i.test(s.url || ''));
    return h('article', { class: 'msg assistant' }, body,
      items.length ? h('div', { class: 'a-sources' }, items.map((s) => h('a', { class: 'src-chip', href: s.url, target: '_blank', rel: 'noopener noreferrer', title: s.title || s.url }, h('span', { class: 'n' }, s.n), h('span', { class: 'd' }, s.domain || s.url)))) : null);
  }

  function ensurePanel() {
    if (panel) return panel;
    panel = createProjectPanel({ mode: 'shared', token, onClose: () => { chatEl.dataset.panel = 'closed'; paintChrome(); } });
    panel.el.classList.add('chat-panel');
    chatEl.append(panel.el);
    panel.update(data.project);
    return panel;
  }
  function openPanel(opts = {}) { if (!projectCount) return; ensurePanel().open(opts); chatEl.dataset.panel = 'open'; paintChrome(); }
  function togglePanel() { if (panel?.isOpen()) { panel.close(); chatEl.dataset.panel = 'closed'; paintChrome(); } else openPanel({}); }

  function render() {
    const name = data.chat?.title || t('common.untitled');
    title.textContent = name;
    document.title = `${name} — ${appName()}`;
    projectCount = data.project?.files?.length || 0;
    col.replaceChildren(
      h('p', { class: 'shared-note' }, icon('lock', { size: 14 }), t('shared.read_only', { name: appName() }), data.chat?.updatedAt ? ` · ${fmtDate(data.chat.updatedAt)}` : ''),
      ...((data.messages || []).length ? data.messages.map((m) => (m.role === 'user' ? userMsg(m) : assistantMsg(m))) : [h('p', { class: 'muted' }, t('shared.empty'))]));
    wrap.replaceChildren(head, chatEl);
    paintChrome();
    if (projectCount && matchMedia('(min-width: 1100px)').matches) openPanel({ tab: 'preview' });
  }

  function gone(e) {
    wrap.replaceChildren(head, h('div', { class: 'shared-gone' }, icon('lock', { size: 28 }), h('h1', null, t('shared.gone')),
      h('p', null, e?.status === 404 ? t('shared.gone_hint') : errorText(e)), button(t('shared.open_app', { name: appName() }), { variant: 'primary', onclick: () => { location.href = '/'; } })));
    projBtn.hidden = true;
  }

  async function load() {
    wrap.replaceChildren(head, h('div', { class: 'shared-gone' }, h('p', null, t('shared.loading'))));
    paintChrome();
    try { data = await api.get(`/api/shared/${token}`); } catch (e) { if (!destroyed) gone(e); return; }
    if (!destroyed) render();
  }

  offs.push(onLang(() => { paintChrome(); if (data) render(); else if (!destroyed) paintChrome(); }));
  load();
  return { destroy() { destroyed = true; offs.forEach((f) => f()); panel?.destroy(); wrap.remove(); } };
}
