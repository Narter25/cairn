// Entry point: boots the session, then keeps the right screen mounted — sign-in, the app shell with home/chat
// inside, or a public shared page. Views never mount themselves; they only react to `S.route` and the session.
import { boot, S, on, navigate, chatById } from './state.js';
import { h, spinner, toast, button } from './ui.js';
import { register, t, onLang } from './i18n.js';
import { setPresenceChat } from './api.js';
import { logo } from './logo.js';
import { mountAuth, mountVerify } from './views/auth.js';
import { mountShell, getShell } from './views/shell.js';
import { mountHome } from './views/home.js';
import { mountChat } from './views/chat.js';
import { mountShared } from './views/shared.js';
import './viewport.js';
import './views/settings.js';
import './voice.js';
import './attachments.js';
import { initNotifications } from './notify.js';
import { startServiceWorker } from './pwa.js';

register({
  en: { 'shell.reconnecting': 'Reconnecting…' },
  ru: { 'shell.reconnecting': 'Переподключение…' }
});

const root = document.getElementById('app');
let mode = '';            // 'auth' | 'verify' | 'app' | 'offline' | 'shared:<token>'
let handle = null;        // auth / shared page handle
let shell = null;
let view = null;          // home / chat handle inside the shell
let viewKey = '';
let notified = false;

const pill = h('div', { class: 'conn-pill', role: 'status', hidden: true }, spinner(14), h('span'));
document.body.append(pill);
function syncPill() {
  pill.hidden = !(S.user && S.stream === 'down' && mode === 'app');
  pill.lastChild.textContent = t('shell.reconnecting');
}

function syncTitle() {
  const name = S.app.assistant || 'Cairn';
  const chat = S.route.name === 'chat' ? chatById(S.route.id) : null;
  document.title = chat?.title ? `${chat.title} — ${name}` : name;
}

function safely(fn) { try { fn(); } catch (e) { console.error(e); } }
function teardown() {
  safely(() => view?.destroy?.());
  safely(() => shell?.destroy?.());
  safely(() => handle?.destroy?.());
  view = shell = handle = null; viewKey = mode = '';
  root.replaceChildren();
}

function showOffline() {
  if (mode === 'offline') return;
  teardown(); mode = 'offline';
  root.append(h('div', { class: 'auth' }, h('div', { class: 'auth-card glass strong offline' },
    logo({ size: 56 }), h('h1', null, t('auth.offline_title')), h('p', { class: 'muted' }, t('auth.offline_text')),
    button(t('common.retry'), { variant: 'primary lg', cls: 'block', onclick: () => location.reload() }))));
}

function render() {
  if (!S.ready) return;
  if (!S.app.version) { showOffline(); return; }
  const r = S.route;
  if (r.name === 'shared') {
    const key = `shared:${r.token}`;
    if (mode !== key) { teardown(); mode = key; handle = mountShared(root, r.token); }
  } else if (!S.user) {
    if (mode !== 'auth') { teardown(); mode = 'auth'; handle = mountAuth(root); notified = false; }
  } else if (!S.user.emailVerified) {
    if (mode !== 'verify') { teardown(); mode = 'verify'; handle = mountVerify(root); }      // the server refuses everything else until the address is confirmed
  } else {
    if (mode !== 'app') {
      teardown(); mode = 'app'; shell = mountShell(root);
      if (!notified) { notified = true; safely(initNotifications); }
    }
    const key = r.name === 'chat' ? `chat:${r.id}` : 'home';
    if (key !== viewKey) {
      safely(() => view?.destroy?.());
      viewKey = key;
      shell.content.replaceChildren();
      shell.setTopbar({ title: null, actions: [], chatId: null });
      view = r.name === 'chat' ? mountChat(shell.content, r.id) : mountHome(shell.content);
      setPresenceChat(r.name === 'chat' ? r.id : null);
    }
  }
  syncTitle(); syncPill();
}

on('route', render);
on('signed-in', render);
on('signed-out', ({ expired } = {}) => { if (expired) toast(t('auth.expired'), { type: 'error' }); render(); });
on('stream', syncPill);
on('chats', syncTitle);
onLang(() => { syncTitle(); syncPill(); });

addEventListener('keydown', (e) => {
  if (mode !== 'app') return;
  const mod = e.metaKey || e.ctrlKey; const key = e.key.toLowerCase();
  if (mod && !e.shiftKey && key === 'k') { e.preventDefault(); getShell()?.focusSearch?.(); }
  else if (mod && e.shiftKey && key === 'o') { e.preventDefault(); navigate('/'); }
});

try { await boot(); } catch (e) { console.error(e); }
S.ready = true;
render();
startServiceWorker();
