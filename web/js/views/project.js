// Project panel: everything the assistant wrote in a chat — live preview, code, changes between versions, history.
// The same panel runs read-only (mode 'shared') on the public share page.
import { h, icon, iconButton, button, segmented, openMenu, toast, copyText, confirmDialog, promptDialog, spinner, fileIcon, registerIcons, saveAs, store } from '../ui.js';
import { register, t, onLang, fmtBytes, fmtDate, fmtClock, errorText } from '../i18n.js';
import { emit, reportError } from '../state.js';
import { api, urls } from '../api.js';
import { highlight } from '../highlight.js';
import { renderMarkdown } from '../markdown.js';
import { langOf, countLines } from '../shared/protocol.js';

registerIcons({
  tablet: '<rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>'
});

register({
  en: {
    'project.title': 'Project', 'project.tab.preview': 'Preview', 'project.tab.code': 'Code', 'project.tab.changes': 'Changes', 'project.tab.history': 'History',
    'project.updating': 'Updating…', 'project.empty': 'No files yet', 'project.empty_hint': 'Ask for an app, a page or a script and the files will appear here.',
    'project.no_preview': 'Nothing to preview', 'project.no_preview_hint': 'This project has no web page (index.html). Open the code to see the files.', 'project.open_code': 'Open the code',
    'project.preview_failed': 'Couldn’t start the preview', 'project.reload': 'Reload', 'project.new_tab': 'Open in a new tab', 'project.zip': 'Download ZIP', 'project.actions': 'Actions',
    'project.device.desktop': 'Desktop', 'project.device.tablet': 'Tablet', 'project.device.phone': 'Phone',
    'project.console': 'Console', 'project.console_empty': 'Nothing logged yet', 'project.console_clear': 'Clear', 'project.fix_errors': 'Ask to fix',
    'project.fix_prompt': 'The preview reports these errors. Please fix them:',
    'project.files': 'Files', 'project.search_files': 'Search files', 'project.no_matches': 'No matching files', 'project.select_file': 'Select a file to see its code',
    'project.new_file': 'New file', 'project.new_file_label': 'File path', 'project.create': 'Create', 'project.rename': 'Rename or move',
    'project.delete': 'Delete', 'project.delete_title': 'Delete {path}?', 'project.delete_text': 'The file is removed from the project. You can bring it back from History.',
    'project.copy_path': 'Copy path', 'project.download_file': 'Download file', 'project.edit': 'Edit', 'project.save': 'Save', 'project.discard': 'Discard', 'project.saved': 'Saved',
    'project.discard_title': 'Discard your changes?', 'project.discard_text': 'The edits to {path} have not been saved.',
    'project.n_lines': '{n} lines', 'project.n_edits': '{n} edits', 'project.binary': 'Binary file', 'project.show_rest': 'Show {n} more lines',
    'project.ask': 'Ask about this file', 'project.ask_about': 'About the file {path}: ',
    'project.busy': 'The assistant is working on the project. Try again when it has finished.', 'project.bad_path': 'Use a relative path such as src/app.js', 'project.path_exists': 'A file with this path already exists',
    'project.view.rendered': 'Rendered', 'project.view.source': 'Source', 'project.view.image': 'Image',
    'project.changes.from': 'Compare with', 'project.changes.prev': 'previous version', 'project.changes.none': 'No changes between these versions',
    'project.changes.n_files': '{n} files changed', 'project.op.create': 'added', 'project.op.update': 'modified', 'project.op.delete': 'deleted', 'project.op.move': 'moved',
    'project.unchanged_lines': '{n} unchanged lines', 'project.binary_diff': 'Binary file — no text comparison.',
    'project.history.empty': 'No versions yet', 'project.version': 'Version {n}', 'project.current': 'Current', 'project.restore': 'Restore', 'project.view_changes': 'View changes',
    'project.restore_title': 'Restore version {n}?', 'project.restore_text': 'The project goes back to this version. Newer versions stay in History, so you can return to them.',
    'project.restored': 'Version {n} restored', 'project.more_files': '+{n} more',
    'project.kind.created': 'created', 'project.kind.updated': 'updated', 'project.kind.edited': 'edited', 'project.kind.deleted': 'deleted', 'project.kind.moved': 'moved',
    'project.kind.unchanged': 'unchanged', 'project.kind.failed': 'failed', 'project.kind.writing': 'writing…', 'project.kind.write': 'will create',
    'project.kind.edit': 'will edit', 'project.kind.delete': 'will delete', 'project.kind.move': 'will move'
  },
  ru: {
    'project.title': 'Проект', 'project.tab.preview': 'Просмотр', 'project.tab.code': 'Код', 'project.tab.changes': 'Изменения', 'project.tab.history': 'История',
    'project.updating': 'Обновляю…', 'project.empty': 'Файлов пока нет', 'project.empty_hint': 'Попросите приложение, страницу или скрипт — файлы появятся здесь.',
    'project.no_preview': 'Нечего показывать', 'project.no_preview_hint': 'В проекте нет веб-страницы (index.html). Откройте код, чтобы увидеть файлы.', 'project.open_code': 'Открыть код',
    'project.preview_failed': 'Не удалось запустить просмотр', 'project.reload': 'Перезагрузить', 'project.new_tab': 'Открыть в новой вкладке', 'project.zip': 'Скачать ZIP', 'project.actions': 'Действия',
    'project.device.desktop': 'Компьютер', 'project.device.tablet': 'Планшет', 'project.device.phone': 'Телефон',
    'project.console': 'Консоль', 'project.console_empty': 'Пока пусто', 'project.console_clear': 'Очистить', 'project.fix_errors': 'Попросить исправить',
    'project.fix_prompt': 'В просмотре появились ошибки. Пожалуйста, исправь их:',
    'project.files': 'Файлы', 'project.search_files': 'Поиск файлов', 'project.no_matches': 'Ничего не найдено', 'project.select_file': 'Выберите файл, чтобы увидеть код',
    'project.new_file': 'Новый файл', 'project.new_file_label': 'Путь к файлу', 'project.create': 'Создать', 'project.rename': 'Переименовать или переместить',
    'project.delete': 'Удалить', 'project.delete_title': 'Удалить {path}?', 'project.delete_text': 'Файл будет удалён из проекта. Его можно вернуть из истории.',
    'project.copy_path': 'Копировать путь', 'project.download_file': 'Скачать файл', 'project.edit': 'Править', 'project.save': 'Сохранить', 'project.discard': 'Отменить', 'project.saved': 'Сохранено',
    'project.discard_title': 'Отменить изменения?', 'project.discard_text': 'Правки в {path} не сохранены.',
    'project.n_lines': '{n} строк', 'project.n_edits': 'правок: {n}', 'project.binary': 'Двоичный файл', 'project.show_rest': 'Показать ещё {n} строк',
    'project.ask': 'Спросить про этот файл', 'project.ask_about': 'Про файл {path}: ',
    'project.busy': 'Ассистент сейчас работает над проектом. Попробуйте, когда он закончит.', 'project.bad_path': 'Укажите относительный путь, например src/app.js', 'project.path_exists': 'Файл с таким путём уже есть',
    'project.view.rendered': 'Как есть', 'project.view.source': 'Исходник', 'project.view.image': 'Картинка',
    'project.changes.from': 'Сравнить с', 'project.changes.prev': 'предыдущей версией', 'project.changes.none': 'Между этими версиями нет изменений',
    'project.changes.n_files': 'Изменено файлов: {n}', 'project.op.create': 'добавлен', 'project.op.update': 'изменён', 'project.op.delete': 'удалён', 'project.op.move': 'перемещён',
    'project.unchanged_lines': 'Без изменений: {n} строк', 'project.binary_diff': 'Двоичный файл — сравнение недоступно.',
    'project.history.empty': 'Версий пока нет', 'project.version': 'Версия {n}', 'project.current': 'Текущая', 'project.restore': 'Восстановить', 'project.view_changes': 'Показать изменения',
    'project.restore_title': 'Восстановить версию {n}?', 'project.restore_text': 'Проект вернётся к этой версии. Более новые версии останутся в истории — к ним можно вернуться.',
    'project.restored': 'Версия {n} восстановлена', 'project.more_files': 'ещё {n}',
    'project.kind.created': 'создан', 'project.kind.updated': 'обновлён', 'project.kind.edited': 'изменён', 'project.kind.deleted': 'удалён', 'project.kind.moved': 'перемещён',
    'project.kind.unchanged': 'без изменений', 'project.kind.failed': 'не удалось', 'project.kind.writing': 'пишу…', 'project.kind.write': 'будет создан',
    'project.kind.edit': 'будет изменён', 'project.kind.delete': 'будет удалён', 'project.kind.move': 'будет перемещён'
  }
});

const SANDBOX = 'allow-scripts allow-pointer-lock';
const DEVICES = { desktop: null, tablet: { w: 820, h: 1180 }, phone: { w: 390, h: 844 } };
const DEVICE_ICON = { desktop: 'monitor', tablet: 'tablet', phone: 'smartphone' };
const TAB_ICON = { preview: 'eye', code: 'code', changes: 'diff', history: 'history' };
const IMG_RE = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const CHUNK = 160;                 // lines per chunk; off-screen chunks are skipped by content-visibility
const LINE_H = 20;
const LINE_CAP = 20000;            // lines rendered at once (a button shows the rest)
const HL_LIMIT = 300_000;          // characters; bigger files are shown without highlighting
const KINDS = new Set(['created', 'updated', 'edited', 'deleted', 'moved', 'unchanged', 'failed', 'writing', 'write', 'edit', 'delete', 'move']);
const KIND_ICON = { created: 'file-plus', write: 'file-plus', updated: 'pencil', edited: 'pencil', edit: 'pencil', deleted: 'trash', delete: 'trash', moved: 'arrow-right', move: 'arrow-right', unchanged: 'check', failed: 'alert' };

const baseName = (p) => p.split('/').pop();
const dirName = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const isWide = () => matchMedia('(min-width: 1100px)').matches;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const byPath = (a, b) => baseName(a.path).localeCompare(baseName(b.path), undefined, { numeric: true });
const emptyBox = (ic, title, text, ...actions) => h('div', { class: 'pp-empty' }, icon(ic, { size: 28 }), h('b', null, title), text ? h('p', null, text) : null, actions.length ? h('div', { class: 'pp-empty-actions' }, actions) : null);
const validPath = (v) => !!v && v.length <= 200 && !v.startsWith('/') && !v.endsWith('/') && !v.includes('\\') && !v.split('/').some((s) => s === '' || s === '.' || s === '..');
const iconFor = (path) => (IMG_RE.test(path) || /\.svg$/i.test(path) ? 'image' : fileIcon('', path));

/** Splits highlight()'s HTML into one string per line, closing and re-opening spans across line breaks. */
function splitHtmlLines(html) {
  const out = []; const open = []; let cur = '';
  for (const tok of html.split(/(<span class="[^"]*">|<\/span>|\n)/)) {
    if (tok === '\n') { cur += '</span>'.repeat(open.length); out.push(cur); cur = open.join(''); }
    else if (tok.startsWith('<span')) { open.push(tok); cur += tok; }
    else if (tok === '</span>') { open.pop(); cur += tok; }
    else cur += tok;
  }
  out.push(cur);
  return out;
}

function normFile(r, path) {
  const content = typeof r?.content === 'string' ? r.content : null;
  return {
    path:r?.path || path,version:r?.version,branch:r?.branch,content, binary: content == null,
    size: r?.size ?? (content != null ? new Blob([content]).size : 0), lines: r?.lines ?? (content != null ? countLines(content) : 0), lang: r?.lang || langOf(path)
  };
}

/** Code with a line-number gutter, cut into chunks so very long files stay smooth. */
function codeBlock(content, lang) {
  const lines = content.split('\n');
  const hl = content.length > HL_LIMIT ? null : splitHtmlLines(highlight(content, lang));
  const total = Math.min(lines.length, LINE_CAP);
  const wrap = h('div', { class: 'pp-codeblock' });
  const addChunks = (from, to, into) => {
    for (let a = from; a < to; a += CHUNK) {
      const b = Math.min(to, a + CHUNK);
      const nums = []; for (let i = a; i < b; i++) nums.push(i + 1);
      const code = h('pre', { class: 'pp-pre' });
      const seg = (hl || lines).slice(a, b);
      if (seg[seg.length - 1] === '') seg[seg.length - 1] = ' ';        // keeps the gutter and the code the same height
      if (hl) code.innerHTML = seg.join('\n'); else code.textContent = seg.join('\n');
      into.append(h('div', { class: 'pp-chunk', style: { containIntrinsicBlockSize: `auto ${(b - a) * LINE_H}px` } }, h('pre', { class: 'pp-gutter', 'aria-hidden': 'true' }, nums.join('\n')), code));
    }
  };
  addChunks(0, total, wrap);
  if (lines.length > total) {
    const more = button(t('project.show_rest', { n: lines.length - total }), { variant: 'sm', onclick: () => { more.parentElement.remove(); addChunks(total, lines.length, wrap); } });
    wrap.append(h('div', { class: 'pp-more-lines' }, more));
  }
  return wrap;
}

/** A unified diff from lineDiff() ops; long unchanged stretches fold into an expandable row. */
function renderDiff(ops) {
  let a = 0; let b = 0;
  const rows = ops.map((o) => (o.t === ' ' ? { ...o, a: ++a, b: ++b } : o.t === '+' ? { ...o, b: ++b } : { ...o, a: ++a }));
  const show = new Uint8Array(rows.length);
  rows.forEach((o, i) => { if (o.t !== ' ') for (let k = Math.max(0, i - 3); k <= Math.min(rows.length - 1, i + 3); k++) show[k] = 1; });
  const row = (o) => h('div', { class: `dl ${o.t === '+' ? 'add' : o.t === '-' ? 'del' : 'ctx'}` }, h('span', { class: 'n' }, o.a ?? ''), h('span', { class: 'n' }, o.b ?? ''), h('span', { class: 'sg' }, o.t === ' ' ? '' : o.t === '+' ? '+' : '−'), h('span', { class: 'tx' }, o.s || ' '));
  const box = h('div', { class: 'pp-diff' });
  let i = 0;
  while (i < rows.length) {
    if (show[i]) { box.append(row(rows[i])); i++; continue; }
    let j = i; while (j < rows.length && !show[j]) j++;
    const hidden = rows.slice(i, j);
    const fold = h('button', { type: 'button', class: 'dl fold', onclick: () => fold.replaceWith(...hidden.map(row)) }, icon('chevrons-updown', { size: 14 }), t('project.unchanged_lines', { n: hidden.length }));
    box.append(fold); i = j;
  }
  return box;
}

// ───────────── one file operation line inside a reply ─────────────
function markerInfo(kind, info) {
  const s = String(info ?? '').trim();
  if (!s) return '';
  if (kind === 'writing' || kind === 'write') return /^\d+$/.test(s) ? t('project.n_lines', { n: s }) : kind === 'write' ? s : '';
  if (kind === 'edit') return /^\d+$/.test(s) ? t('project.n_edits', { n: s }) : s;
  return s;
}
export function markerCard({ kind, path, info, streaming, chatId, onOpen } = {}) {
  const k = KINDS.has(kind) ? kind : 'updated';
  const working = k === 'writing' || !!streaming;
  const real = !!path && path !== '?';
  const meta = [t(`project.kind.${k}`), markerInfo(k, info)].filter(Boolean).join(' · ');
  const open = () => { if (!real) return; if (onOpen) onOpen(path); else emit('project:open', { chatId, path }); };
  return h('button', { type: 'button', class: ['marker-card', `k-${k}`, working && 'working', /^(write|edit|delete|move)$/.test(k) && 'pending'], title: real ? path : '', onclick: open, disabled: !real && k !== 'failed' },
    h('span', { class: 'mk-ic' }, working ? spinner(16) : icon(KIND_ICON[k] || 'file', { size: 16 })),
    h('span', { class: 'mk-main' }, h('code', { class: 'mk-path' }, real ? path : '—'), h('span', { class: 'mk-meta' }, meta)));
}

// ───────────── the panel ─────────────
export function createProjectPanel({ chatId, onClose, mode = 'owner', token = null } = {}) {
  const shared = mode === 'shared';
  const root = shared ? `/api/shared/${token}` : `/api/chats/${chatId}`;
  const TABS = shared ? ['preview', 'code'] : ['preview', 'code', 'changes', 'history'];
  let isOpen = false; let running = false; let destroyed = false;
  let version = 0; let files = []; let entry = null; let history = null; let infoPromise = null;
  let tab = null; let selected = null; let cacheGen = 0;
  const views = {}; const fileCache = new Map(); const diffCache = new Map(); const offs = [];

  const el = h('aside', { class: 'project-panel', hidden: true, 'aria-label': t('project.title') });
  const tabBtns = {};
  const tabsEl = h('div', { class: 'pp-tabs', role: 'tablist' });
  for (const k of TABS) {
    tabBtns[k] = h('button', { type: 'button', class: 'pp-tab', role: 'tab', 'aria-selected': 'false', dataset: { tab: k }, onclick: () => showTab(k) }, icon(TAB_ICON[k], { size: 16 }), h('span', { class: 'lbl' }));
    tabsEl.append(tabBtns[k]);
  }
  tabsEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = TABS.indexOf(tab); const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    showTab(next); tabBtns[next].focus();
  });
  const pill = h('span', { class: 'pp-pill', hidden: true, role: 'status' }, spinner(12), h('span'));
  const zipBtn = shared ? null : iconButton('download', { cls: 'sm', onclick: () => downloadZip() });
  const closeBtn = iconButton('x', { cls: 'sm', onclick: () => close() });
  const body = h('div', { class: 'pp-body' });
  el.append(h('div', { class: 'pp-head' }, tabsEl, h('span', { class: 'grow' }), pill, zipBtn, closeBtn), body);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && !isWide() && isOpen) close(); });

  function paintStatic() {
    el.setAttribute('aria-label', t('project.title'));
    for (const k of TABS) { tabBtns[k].querySelector('.lbl').textContent = t(`project.tab.${k}`); tabBtns[k].title = t(`project.tab.${k}`); }
    pill.lastChild.textContent = t('project.updating');
    if (zipBtn) { zipBtn.title = t('project.zip'); zipBtn.setAttribute('aria-label', t('project.zip')); }
    closeBtn.title = t('common.close'); closeBtn.setAttribute('aria-label', t('common.close'));
  }

  // ───── data ─────
  const hasPage = () => !!entry || files.some((f) => /^index\.html?$/i.test(f.path));
  const exists = (p) => files.some((f) => f.path === p);

  async function loadFile(path) {
    if (fileCache.has(path)) return fileCache.get(path);
    const gen = cacheGen;
    const r = shared ? await api.get(urls.sharedFile(token, path)) : await api.get(urls.projectFile(chatId, path));
    const f = normFile(r, path);
    if (gen === cacheGen) fileCache.set(path, f);
    return f;
  }

  function applyState(s = {}, { keepInfo = false } = {}) {
    const nv = s.version ?? version;
    const changed = nv !== version || (!!s.files && s.files.length !== files.length);
    if (s.files) files = s.files;
    if (s.entry !== undefined) entry = s.entry;
    version = nv;
    if (changed) onChanged(keepInfo); else views.code?.paintTree();
  }
  function onChanged(keepInfo) {
    cacheGen++; fileCache.clear(); diffCache.clear();
    if (!keepInfo) { infoPromise = null; history = null; }
    if (selected && !exists(selected)) selected = null;
    for (const v of Object.values(views)) v.invalidate();
  }
  function loadInfo(force = false) {
    if (shared) return Promise.resolve(null);
    if (infoPromise && !force) return infoPromise;
    const p = api.get(`${root}/project`).then((r) => {
      if (destroyed) return r;
      history = r.history || []; infoPromise = p;
      applyState({ version: r.version, files: r.files, entry: r.entry ?? null }, { keepInfo: true });
      return r;
    }).catch(() => { if (infoPromise === p) infoPromise = null; history = history || []; return null; });
    infoPromise = p;
    return p;
  }
  const busyOr = (e) => { if (e?.code === 'busy') toast(t('project.busy'), { type: 'error' }); else reportError(e); };

  function downloadZip() { saveAs(urls.projectZip(chatId), 'project.zip'); }
  async function downloadFile(f) {
    if (shared) { const x = await loadFile(f.path); saveAs(new Blob([x.content ?? ''], { type: 'text/plain;charset=utf-8' }), baseName(f.path)); }
    else saveAs(urls.projectFile(chatId, f.path, { download: 1 }), baseName(f.path));
  }
  function askAbout(path) { emit('composer:fill', { text: t('project.ask_about', { path }), chatId }); if (!isWide()) close(); }

  // ───── tabs ─────
  const BUILD = { preview: buildPreview, code: buildCode, changes: buildChanges, history: buildHistory };
  function showTab(name) {
    if (!TABS.includes(name)) name = TABS[0];
    tab = name;
    for (const k of TABS) {
      const on = k === name;
      tabBtns[k].classList.toggle('active', on); tabBtns[k].setAttribute('aria-selected', String(on)); tabBtns[k].tabIndex = on ? 0 : -1;
      if (views[k]) views[k].el.hidden = !on;
    }
    if (!views[name]) { views[name] = BUILD[name](); body.append(views[name].el); }
    views[name].el.hidden = false;
    views[name].show();
  }
  function rebuildViews() {
    for (const k of Object.keys(views)) { views[k].destroy?.(); views[k].el.remove(); delete views[k]; }
    if (isOpen && tab) showTab(tab);
  }

  // ───── preview ─────
  function buildPreview() {
    let iframe = null; let seq = 0; let stale = true; let tokenInfo = null; let consoleOpen = false; let errs = 0;
    let device = store.get('cairn.pp.device', 'desktop'); if (!(device in DEVICES)) device = 'desktop';

    const host = h('div', { class: 'pp-frame-host' });
    const veil = h('div', { class: 'pp-veil' });
    const stage = h('div', { class: 'pp-stage', dataset: { device } }, host, veil);
    const devBtns = Object.keys(DEVICES).map((k) => { const b = iconButton(DEVICE_ICON[k], { title: t(`project.device.${k}`), cls: 'sm', onclick: () => setDevice(k) }); b.dataset.device = k; return b; });
    const reloadBtn = iconButton('refresh', { title: t('project.reload'), cls: 'sm', onclick: () => load() });
    const newTabBtn = iconButton('external-link', { title: t('project.new_tab'), cls: 'sm', onclick: () => openTab() });
    const badge = h('span', { class: 'badge danger', hidden: true });
    const consoleBtn = h('button', { type: 'button', class: 'btn sm ghost pp-console-btn', 'aria-expanded': 'false', onclick: () => toggleConsole() }, icon('terminal', { size: 16 }), h('span', { class: 'lbl' }, t('project.console')), badge);
    const logEl = h('div', { class: 'pp-log', role: 'log', dataset: { empty: t('project.console_empty') } });
    const fixBtn = button(t('project.fix_errors'), { variant: 'sm primary', hidden: true, onclick: () => fixErrors() });
    const clearBtn = button(t('project.console_clear'), { variant: 'sm ghost', onclick: () => clearLogs() });
    const drawer = h('div', { class: 'pp-console', hidden: true }, h('div', { class: 'pp-console-head' }, h('b', null, t('project.console')), h('span', { class: 'grow' }), fixBtn, clearBtn), logEl);
    const rootEl = h('div', { class: 'pp-preview' }, h('div', { class: 'pp-pbar' }, ...devBtns, h('span', { class: 'grow' }), reloadBtn, newTabBtn, consoleBtn), stage, drawer);

    const paintDevices = () => devBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.device === device)));
    function setDevice(k) { device = k; store.set('cairn.pp.device', k); stage.dataset.device = k; paintDevices(); paintScale(); }
    function paintScale() {
      const dev = DEVICES[device];
      if (!dev) { host.style.width = host.style.height = ''; if (iframe) { iframe.style.width = iframe.style.height = ''; iframe.style.transform = ''; } return; }
      const sw = stage.clientWidth - 28; const sh = stage.clientHeight - 28;
      if (sw <= 0 || sh <= 0) return;
      const k = Math.min(1, sw / dev.w, sh / dev.h);
      host.style.width = `${Math.round(dev.w * k)}px`; host.style.height = `${Math.round(dev.h * k)}px`;
      if (iframe) { iframe.style.width = `${dev.w}px`; iframe.style.height = `${dev.h}px`; iframe.style.transform = `scale(${k})`; }
    }
    const ro = new ResizeObserver(() => paintScale());
    ro.observe(stage);

    function veilMessage(ic, title, text, ...actions) { host.replaceChildren(); iframe = null; veil.replaceChildren(emptyBox(ic, title, text, ...actions)); }
    async function previewUrl() {
      if (shared) return `/preview/s_${token}/`;
      if (!tokenInfo || tokenInfo.until < Date.now()) {
        const r = await api.post(`${root}/preview-token`);
        tokenInfo = { url: r.url, until: Date.now() + 11 * 3600_000 };
      }
      return tokenInfo.url;
    }
    async function load() {
      stale = false;
      const my = ++seq;
      if (!files.length) return veilMessage('layers', t('project.empty'), t('project.empty_hint'));
      if (!hasPage()) return veilMessage('file', t('project.no_preview'), t('project.no_preview_hint'), button(t('project.open_code'), { variant: 'sm', onclick: () => showTab('code') }));
      veil.replaceChildren(h('div', { class: 'pp-loading' }, spinner(22)));
      try {
        const url = await previewUrl();
        if (my !== seq || destroyed) return;
        const fr = h('iframe', { class: 'pp-frame', title: t('project.tab.preview'), sandbox: SANDBOX, allowfullscreen: 'true', referrerpolicy: 'no-referrer', src: url });
        fr.addEventListener('load', () => { if (iframe === fr) veil.replaceChildren(); });
        clearLogs(); iframe = fr; host.replaceChildren(fr); paintScale();
      } catch (e) {
        if (my === seq && !destroyed) veilMessage('alert', t('project.preview_failed'), errorText(e), button(t('common.retry'), { variant: 'sm', onclick: () => load() }));
      }
    }
    async function openTab() { try { window.open(await previewUrl(), '_blank', 'noopener'); } catch (e) { reportError(e); } }

    // console lines forwarded by the shim the server injects into the previewed page
    function paintConsole() { badge.hidden = !errs; badge.textContent = String(errs); fixBtn.hidden = !errs || shared; }
    function clearLogs() { logEl.replaceChildren(); errs = 0; paintConsole(); }
    function pushLog(level, text) {
      if (!['log', 'info', 'warn', 'error'].includes(level)) level = 'log';
      if (level === 'error') errs++;
      if (logEl.childElementCount >= 300) logEl.firstElementChild.remove();
      logEl.append(h('div', { class: `pl ${level}` }, text.length > 4000 ? `${text.slice(0, 4000)}…` : text));
      if (consoleOpen) logEl.scrollTop = logEl.scrollHeight;
      paintConsole();
    }
    function toggleConsole() {
      consoleOpen = !consoleOpen; drawer.hidden = !consoleOpen; consoleBtn.setAttribute('aria-expanded', String(consoleOpen));
      if (consoleOpen) logEl.scrollTop = logEl.scrollHeight;
    }
    function fixErrors() {
      const lines = [...logEl.querySelectorAll('.pl.error')].slice(-5).map((n) => `- ${n.textContent}`);
      if (!lines.length) return;
      emit('composer:fill', { text: `${t('project.fix_prompt')}\n${lines.join('\n')}`, chatId });
      if (!isWide()) close();
    }
    const onMsg = (e) => {
      const d = e.data;
      if (!iframe || e.source !== iframe.contentWindow || !d || d.cairn !== 'console') return;
      pushLog(String(d.level || 'log'), String(d.text ?? ''));
    };
    addEventListener('message', onMsg);

    paintDevices(); paintConsole();
    return {
      el: rootEl,
      show() { if (stale) load(); requestAnimationFrame(paintScale); },
      invalidate() { stale = true; if (isOpen && tab === 'preview') load(); },
      setRunning() {},
      destroy() { seq++; ro.disconnect(); removeEventListener('message', onMsg); }
    };
  }

  // ───── code ─────
  function buildCode() {
    let query = ''; let fileSeq = 0; let editing = null; let shown = null; let stale = true; let mdMode = 'rendered'; let imgMode = 'image';
    let editBtn = null;
    const collapsed = new Set();

    const search = h('input', { class: 'pp-search', type: 'search', autocomplete: 'off', spellcheck: 'false', placeholder: t('project.search_files'), 'aria-label': t('project.search_files'), oninput: () => { query = search.value; paintTree(); } });
    const newBtn = shared ? null : iconButton('file-plus', { title: t('project.new_file'), cls: 'sm', disabled: running, onclick: () => newFile() });
    const list = h('div', { class: 'pp-tree-list', role: 'tree' });
    const tree = h('div', { class: 'pp-tree' }, h('div', { class: 'pp-tree-head' }, h('label', { class: 'pp-search-wrap' }, icon('search', { size: 15 }), search), newBtn), list);
    const viewer = h('div', { class: 'pp-viewer' });
    const rootEl = h('div', { class: 'pp-code', dataset: { file: 'false' } }, tree, viewer);

    // —— tree ——
    function buildTree(items) {
      const top = { name: '', path: '', dirs: new Map(), files: [] };
      for (const f of items) {
        const parts = f.path.split('/'); let node = top;
        for (let i = 0; i < parts.length - 1; i++) {
          if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] });
          node = node.dirs.get(parts[i]);
        }
        node.files.push(f);
      }
      return top;
    }
    function paintTree() {
      list.replaceChildren();
      if (!files.length) { list.append(h('p', { class: 'pp-hint' }, t('project.empty'))); return; }
      const q = query.trim().toLowerCase();
      if (q) {
        const hits = files.filter((f) => f.path.toLowerCase().includes(q));
        if (!hits.length) list.append(h('p', { class: 'pp-hint' }, t('project.no_matches')));
        for (const f of hits) list.append(fileRow(f, 0, true));
        return;
      }
      const walk = (node, depth) => {
        for (const d of [...node.dirs.values()].sort(byName)) {
          const open = !collapsed.has(d.path);
          list.append(h('button', { type: 'button', class: 'pp-row dir', style: { '--d': depth }, role: 'treeitem', 'aria-expanded': String(open), onclick: () => { if (open) collapsed.add(d.path); else collapsed.delete(d.path); paintTree(); } },
            icon(open ? 'chevron-down' : 'chevron-right', { size: 14, cls: 'pp-chev' }), icon(open ? 'folder-open' : 'folder', { size: 16 }), h('span', { class: 'pp-name' }, d.name)));
          if (open) walk(d, depth + 1);
        }
        for (const f of [...node.files].sort(byPath)) list.append(fileRow(f, depth, false));
      };
      walk(buildTree(files), 0);
    }
    function fileRow(f, depth, flat) {
      const wrap = h('div', { class: ['pp-row-wrap', f.path === selected && 'active'], dataset: { path: f.path } },
        h('button', { type: 'button', class: 'pp-row file', style: { '--d': flat ? 0 : depth + 1 }, role: 'treeitem', title: f.path, onclick: () => pick(f.path) },
          icon(iconFor(f.path), { size: 16 }), h('span', { class: 'pp-name' }, flat ? f.path : baseName(f.path)), h('span', { class: 'pp-size' }, fmtBytes(f.size))),
        iconButton('more', { title: t('project.actions'), cls: 'sm pp-more', size: 16, onclick: (e) => rowMenu(e.currentTarget, f) }));
      wrap.addEventListener('contextmenu', (e) => { e.preventDefault(); rowMenu({ x: e.clientX, y: e.clientY }, f); });
      return wrap;
    }
    function markActive() { for (const r of list.querySelectorAll('.pp-row-wrap')) r.classList.toggle('active', r.dataset.path === selected); }
    function rowMenu(anchor, f) {
      const items = [
        { label: t('project.copy_path'), icon: 'copy', onClick: async () => { if (await copyText(f.path)) toast(t('common.copied')); } },
        { label: t('project.download_file'), icon: 'download', onClick: () => downloadFile(f) }
      ];
      if (!shared) items.push({ separator: true }, { label: t('project.rename'), icon: 'pencil', disabled: running, onClick: () => renameFile(f) }, { label: t('project.delete'), icon: 'trash', danger: true, disabled: running, onClick: () => deleteFile(f) });
      openMenu(anchor, items, { align: 'end' });
    }

    // —— file operations (owner) ——
    async function afterOp(r, nextSelected) {
      if (nextSelected !== undefined) selected = nextSelected;
      applyState(r);
      emit('project:changed', { chatId, version });
    }
    async function newFile() {
      if (running) return;
      const path = await promptDialog({ title: t('project.new_file'), label: t('project.new_file_label'), placeholder: 'src/app.js', confirm: t('project.create'), maxLength: 200, validate: (v) => (!validPath(v) ? t('project.bad_path') : exists(v) ? t('project.path_exists') : '') });
      if (!path) return;
      try {
        await afterOp(await api.put(`${root}/project/file`, { path, content: '' }), path);
        await showFile(path);
        if (shown?.path === path) startEdit(shown);
      } catch (e) { busyOr(e); }
    }
    async function renameFile(f) {
      if (running) return;
      const to = await promptDialog({ title: t('project.rename'), label: t('project.new_file_label'), value: f.path, confirm: t('common.rename'), maxLength: 200, validate: (v) => (!validPath(v) ? t('project.bad_path') : v !== f.path && exists(v) ? t('project.path_exists') : '') });
      if (!to || to === f.path) return;
      try { await afterOp(await api.post(`${root}/project/move`, { from: f.path, to }), selected === f.path ? to : undefined); } catch (e) { busyOr(e); }
    }
    async function deleteFile(f) {
      if (running) return;
      const ok = await confirmDialog({ title: t('project.delete_title', { path: f.path }), text: t('project.delete_text'), confirm: t('project.delete'), danger: true });
      if (!ok) return;
      try { await afterOp(await api.del(urls.projectFile(chatId, f.path)), selected === f.path ? null : undefined); } catch (e) { busyOr(e); }
    }

    // —— viewer ——
    async function pick(path) {
      if (editing?.dirty && editing.path !== path) {
        const ok = await confirmDialog({ title: t('project.discard_title'), text: t('project.discard_text', { path: editing.path }), confirm: t('project.discard'), danger: true });
        if (!ok) return;
      }
      editing = null;
      return showFile(path);
    }
    async function showFile(path) {
      selected = path; shown = null; editBtn = null;
      rootEl.dataset.file = path ? 'true' : 'false';
      markActive();
      if (!path) { viewer.replaceChildren(emptyBox('code', files.length ? t('project.select_file') : t('project.empty'), files.length ? '' : t('project.empty_hint'))); return; }
      const my = ++fileSeq;
      viewer.replaceChildren(h('div', { class: 'pp-loading' }, spinner(20)));
      try {
        const f = await loadFile(path);
        if (my !== fileSeq || destroyed) return;
        shown = f; renderViewer(f);
      } catch (e) {
        if (my !== fileSeq || destroyed) return;
        viewer.replaceChildren(emptyBox('alert', errorText(e), '', button(t('common.retry'), { variant: 'sm', onclick: () => showFile(path) })));
      }
    }
    function renderViewer(f) {
      const path = f.path; const text = f.content != null; const ed = editing?.path === path ? editing : null;
      const isMd = /\.(md|markdown)$/i.test(path); const isSvg = /\.svg$/i.test(path);
      const acts = [];
      if (ed) {
        ed.saveBtn = button(t('project.save'), { variant: 'primary sm', icon: 'save', disabled: !ed.dirty, onclick: () => saveEdit() });
        acts.push(button(t('project.discard'), { variant: 'ghost sm', onclick: () => cancelEdit() }), ed.saveBtn);
      } else {
        if (text) acts.push(iconButton('copy', { title: t('common.copy'), cls: 'sm', onclick: async () => { if (await copyText(f.content)) toast(t('common.copied')); } }));
        acts.push(iconButton('download', { title: t('project.download_file'), cls: 'sm', onclick: () => downloadFile(f) }));
        if (!shared) acts.push(iconButton('message', { title: t('project.ask'), cls: 'sm', onclick: () => askAbout(path) }));
        if (!shared && text) { editBtn = iconButton('pencil', { title: t('project.edit'), cls: 'sm', disabled: running, onclick: () => startEdit(f) }); acts.push(editBtn); }
      }
      const toggle = ed ? null : isMd ? segmented({ options: [{ value: 'rendered', label: t('project.view.rendered') }, { value: 'source', label: t('project.view.source') }], value: mdMode, onChange: (v) => { mdMode = v; paintBody(); } })
        : isSvg && text ? segmented({ options: [{ value: 'image', label: t('project.view.image') }, { value: 'source', label: t('project.view.source') }], value: imgMode, onChange: (v) => { imgMode = v; paintBody(); } }) : null;
      const dir = dirName(path);
      const bodyEl = h('div', { class: 'pp-vbody' });
      function paintBody() {
        bodyEl.replaceChildren(
          ed ? editorEl(f, ed)
            : !text ? binaryBody(f)
              : isMd && mdMode === 'rendered' ? h('div', { class: 'pp-doc md' }, renderMarkdown(f.content))
                : isSvg && imgMode === 'image' ? h('div', { class: 'pp-media checker' }, h('img', { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(f.content)}`, alt: path }))
                  : codeBlock(f.content, f.lang));
      }
      paintBody();
      viewer.replaceChildren(
        h('div', { class: 'pp-vhead' },
          iconButton('chevron-left', { title: t('common.back'), cls: 'sm pp-back', onclick: () => { rootEl.dataset.file = 'false'; } }),
          h('div', { class: 'pp-vtitle' }, h('b', null, baseName(path)), dir && h('span', { class: 'pp-dir', title: dir }, dir)),
          h('span', { class: 'grow' }), acts),
        h('div', { class: 'pp-vmeta' }, h('span', null, text ? t('project.n_lines', { n: f.lines }) : t('project.binary'), ' · ', fmtBytes(f.size)), toggle),
        bodyEl);
      if (ed) requestAnimationFrame(() => ed.ta.focus());
    }
    function binaryBody(f) {
      if (!shared && IMG_RE.test(f.path)) return h('div', { class: 'pp-media checker' }, h('img', { src: urls.projectFile(chatId, f.path, { raw: 1, v: version }), alt: f.path }));
      return emptyBox('file', t('project.binary'), fmtBytes(f.size), button(t('common.download'), { variant: 'sm', icon: 'download', onclick: () => downloadFile(f) }));
    }

    // —— manual editing (owner) ——
    function editorEl(f, ed) {
      const ta = ed.ta;
      ta.setAttribute('aria-label', f.path);
      return ta;
    }
    function startEdit(f) {
      if (running || shared || f.content == null) return;
      const ta = h('textarea', { class: 'pp-editor', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', wrap: 'off' });
      ta.value = f.content;
      editing = { path:f.path,version:f.version ?? version,branch:f.branch,ta, dirty: false, saving: false, orig: f.content, saveBtn: null };
      ta.addEventListener('input', () => { editing.dirty = ta.value !== editing.orig; if (editing.saveBtn) editing.saveBtn.disabled = !editing.dirty || editing.saving; });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          if (!document.execCommand('insertText', false, '  ')) { ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEdit(); }
        else if (e.key === 'Escape') { e.stopPropagation(); cancelEdit(); }
      });
      renderViewer(f);
    }
    async function cancelEdit() {
      if (!editing) return;
      if (editing.dirty) {
        const ok = await confirmDialog({ title: t('project.discard_title'), text: t('project.discard_text', { path: editing.path }), confirm: t('project.discard'), danger: true });
        if (!ok) return;
      }
      editing = null;
      if (shown) renderViewer(shown);
    }
    async function saveEdit() {
      const ed = editing;
      if (!ed || ed.saving || !ed.dirty) return;
      ed.saving = true; if (ed.saveBtn) ed.saveBtn.disabled = true;
      try {
        const r = await api.put(`${root}/project/file`, { path:ed.path,content:ed.ta.value,version:ed.version,branch:ed.branch });
        applyState(r);                                    // the code view skips its reload while `editing` is set …
        emit('project:changed', { chatId, version });
        editing = null;
        toast(t('project.saved'), { type: 'success' });
        await showFile(ed.path);                          // … and shows the saved file here
      } catch (e) { ed.saving = false; if (ed.saveBtn) ed.saveBtn.disabled = !ed.dirty; busyOr(e); }
    }

    function pickDefault() {
      const f = files.find((x) => x.path === entry) || files.find((x) => /^index\.html?$/i.test(x.path)) || files[0];
      return showFile(f ? f.path : null);                // narrow panels show it full width, with a back arrow to the file list
    }
    function show() {
      paintTree();
      if (editing) return;
      if (selected && !exists(selected)) selected = null;
      if (selected) { if (stale || shown?.path !== selected) showFile(selected); } else pickDefault();
      stale = false;
    }
    return {
      el: rootEl, show, paintTree, dirty: () => !!editing?.dirty,
      invalidate() { stale = true; if (editing) { paintTree(); return; } if (isOpen && tab === 'code') show(); },
      setRunning() { if (editBtn) editBtn.disabled = running; if (newBtn) newBtn.disabled = running; },
      destroy() { fileSeq++; }
    };
  }

  // ───── changes ─────
  function buildChanges() {
    let stale = true; let seq = 0; let cmp = { from: null, to: null };
    const bar = h('div', { class: 'pp-cbar' });
    const listEl = h('div', { class: 'pp-clist' });
    const rootEl = h('div', { class: 'pp-changes' }, bar, listEl);

    function fileBlock(f, from, to) {
      let loaded = false;
      const body2 = h('div', { class: 'pp-cbody', hidden: true });
      const head = h('button', { type: 'button', class: 'pp-chead', 'aria-expanded': 'false', onclick: () => toggle() },
        h('span', { class: `op ${f.op}` }, t(`project.op.${f.op}`)), h('span', { class: 'p' }, f.path),
        h('span', { class: 'cnt' }, f.added ? h('i', { class: 'pp-plus' }, `+${f.added}`) : null, f.removed ? h('i', { class: 'pp-minus' }, `−${f.removed}`) : null), icon('chevron-down', { size: 16, cls: 'pp-chev' }));
      async function toggle(force) {
        const open = force ?? body2.hidden;
        body2.hidden = !open; head.setAttribute('aria-expanded', String(open));
        if (!open || loaded) return;
        loaded = true;
        body2.replaceChildren(h('div', { class: 'pp-loading' }, spinner(18)));
        try {
          const d = await api.get(`${root}/project/diff?from=${from}&to=${to}&path=${encodeURIComponent(f.path)}`);
          body2.replaceChildren(d.binary ? h('p', { class: 'pp-hint' }, t('project.binary_diff')) : renderDiff(d.ops || []));
        } catch (e) { loaded = false; body2.replaceChildren(h('p', { class: 'pp-hint' }, errorText(e))); }
      }
      const block = h('section', { class: 'pp-cfile' }, head, body2);
      block.open = () => toggle(true);
      return block;
    }
    async function load() {
      stale = false;
      const my = ++seq;
      listEl.replaceChildren(h('div', { class: 'pp-loading' }, spinner(20)));
      await loadInfo();
      if (my !== seq || destroyed) return;
      const to = cmp.to ?? version; const from = Math.min(cmp.from ?? Math.max(0, to - 1), Math.max(0, to - 1));
      if (!to) { bar.replaceChildren(); listEl.replaceChildren(emptyBox('diff', t('project.changes.none'))); return; }
      const vs = [...new Set([to - 1, ...(history || []).map((x) => x.v).filter((v) => v < to)])].filter((v) => v >= 0).sort((a, b) => b - a);
      const sel = h('select', { class: 'select sm', 'aria-label': t('project.changes.from'), onchange: () => { cmp = { from: Number(sel.value), to }; load(); } },
        vs.map((v) => h('option', { value: String(v), selected: v === from }, v === to - 1 ? `${t('project.changes.prev')} (v${v})` : `v${v}`)));
      bar.replaceChildren(h('span', null, t('project.changes.from')), sel, h('span', { class: 'pp-cto' }, `→ v${to}`));
      try {
        const key = `${from}:${to}`;
        const r = diffCache.get(key) || await api.get(`${root}/project/diff?from=${from}&to=${to}`);
        diffCache.set(key, r);
        if (my !== seq || destroyed) return;
        const fl = r.files || [];
        if (!fl.length) { listEl.replaceChildren(emptyBox('diff', t('project.changes.none'))); return; }
        const plus = fl.reduce((n, f) => n + (f.added || 0), 0); const minus = fl.reduce((n, f) => n + (f.removed || 0), 0);
        const blocks = fl.map((f) => fileBlock(f, from, to));
        listEl.replaceChildren(h('div', { class: 'pp-csum' }, t('project.changes.n_files', { n: fl.length }), ' · ', h('span', { class: 'pp-plus' }, `+${plus}`), ' ', h('span', { class: 'pp-minus' }, `−${minus}`)), ...blocks);
        if (blocks.length <= 3) blocks[0].open();
      } catch (e) { if (my === seq && !destroyed) listEl.replaceChildren(emptyBox('alert', errorText(e), '', button(t('common.retry'), { variant: 'sm', onclick: () => load() }))); }
    }
    return {
      el: rootEl,
      show() { if (stale) load(); },
      invalidate() { stale = true; cmp = { from: null, to: null }; if (isOpen && tab === 'changes') load(); },
      setCompare(from, to) { cmp = { from, to }; stale = true; },
      setRunning() {},
      destroy() { seq++; }
    };
  }

  // ───── history ─────
  function buildHistory() {
    let stale = true; let seq = 0;
    const rootEl = h('div', { class: 'pp-history' });
    function item(x) {
      const cur = x.v === version; const ch = x.changes || [];
      return h('article', { class: ['pp-ver', cur && 'current'] },
        h('div', { class: 'pp-vtop' }, h('b', null, t('project.version', { n: x.v })), cur && h('span', { class: 'badge' }, t('project.current')), h('span', { class: 'grow' }), x.at ? h('time', { class: 'muted' }, `${fmtDate(x.at)} ${fmtClock(x.at)}`) : null),
        x.summary ? h('p', { class: 'pp-vsum' }, x.summary) : null,
        ch.length ? h('ul', { class: 'pp-vfiles' },
          ch.slice(0, 5).map((c) => h('li', null, h('span', { class: `op ${c.op}` }, t(`project.op.${c.op}`)), h('code', null, c.path), c.added ? h('i', { class: 'pp-plus' }, `+${c.added}`) : null, c.removed ? h('i', { class: 'pp-minus' }, `−${c.removed}`) : null)),
          ch.length > 5 ? h('li', { class: 'muted' }, t('project.more_files', { n: ch.length - 5 })) : null) : null,
        h('div', { class: 'pp-vactions' }, button(t('project.view_changes'), { variant: 'sm', icon: 'diff', onclick: () => { if (!views.changes) { views.changes = buildChanges(); body.append(views.changes.el); } views.changes.setCompare(Math.max(0, x.v - 1), x.v); showTab('changes'); } }),
          !cur ? button(t('project.restore'), { variant: 'sm', icon: 'undo', disabled: running, onclick: () => restore(x.v) }) : null));
    }
    async function restore(v) {
      if (running) return;
      const ok = await confirmDialog({ title: t('project.restore_title', { n: v }), text: t('project.restore_text'), confirm: t('project.restore') });
      if (!ok) return;
      try {
        await api.post(`${root}/project/restore`, { version: v });
        await loadInfo(true);
        emit('project:changed', { chatId, version });
        toast(t('project.restored', { n: v }), { type: 'success' });
      } catch (e) { busyOr(e); }
    }
    async function load() {
      stale = false;
      const my = ++seq;
      rootEl.replaceChildren(h('div', { class: 'pp-loading' }, spinner(20)));
      await loadInfo();
      if (my !== seq || destroyed) return;
      const list = [...(history || [])].sort((a, b) => b.v - a.v);
      rootEl.replaceChildren(...(list.length ? list.map(item) : [emptyBox('history', t('project.history.empty'))]));
    }
    return {
      el: rootEl,
      show() { if (stale) load(); },
      invalidate() { stale = true; if (isOpen && tab === 'history') load(); },
      setRunning() { stale = true; if (isOpen && tab === 'history') load(); },
      destroy() { seq++; }
    };
  }

  // ───── public API ─────
  function open({ path, tab: want } = {}) {
    isOpen = true; el.hidden = false;
    const real = !!path && path !== '?' && exists(path);
    if (real && !views.code?.dirty()) selected = path;
    showTab(want && TABS.includes(want) ? want : real ? 'code' : tab || (hasPage() ? 'preview' : 'code'));
    loadInfo();
  }
  function close() { if (!isOpen) return; isOpen = false; el.hidden = true; onClose?.(); }

  paintStatic();
  offs.push(onLang(() => { paintStatic(); if (!views.code?.dirty()) rebuildViews(); }));
  return {
    el,open,close,dirty:()=>!!views.code?.dirty(),toggle() { if (isOpen) close(); else open({}); }, isOpen: () => isOpen,
    update(p = {}) { applyState({ version: p.version, files: p.files }); },
    setRunning(b) { running = !!b; pill.hidden = !running; el.classList.toggle('is-running', running); for (const v of Object.values(views)) v.setRunning?.(); },
    destroy() {
      destroyed = true; offs.forEach((f) => f());
      for (const v of Object.values(views)) v.destroy?.();
      el.remove();
    }
  };
}
