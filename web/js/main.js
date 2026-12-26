// Entry point: boots the session, then keeps the right screen mounted — sign-in, the app shell with home/chat
// inside, or a public shared page. Views never mount themselves; they only react to `S.route` and the session.
import { boot, S, on, navigate, chatById } from './state.js';
import { h, spinner, toast, button, closeTopLayer } from './ui.js';
import { register, t, onLang } from './i18n.js';
import { setPresenceChat } from './api.js';
import { logo } from './logo.js';
import { introduceGeneration, openGeneration } from './views/generation.js';
import { mountAuth, mountVerify } from './views/auth.js';
import { mountShell, getShell } from './views/shell.js';
import { mountHome } from './views/home.js';
import { mountChat } from './views/chat.js';
import { mountArtifacts } from './views/artifacts.js';
import { tabOfRoute, enterDirection } from './views/tabbar.js';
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
let viewTab = -1;        // the bar tab of the screen on show; a screen further along the bar enters from the right, one before it from the left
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
  document.title = chat?.title ? `${chat.title} — ${name}` : S.route.name === 'artifacts' && mode === 'app' ? `${t('artifacts.title')} — ${name}` : name;
}

function safely(fn) { try { fn(); } catch (e) { console.error(e); } }
function teardown() {
  safely(() => view?.destroy?.());
  safely(() => shell?.destroy?.());
  safely(() => handle?.destroy?.());
  view = shell = handle = null; viewKey = mode = ''; viewTab = -1;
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
    const key = r.name === 'chat' ? `chat:${r.id}` : r.name === 'artifacts' ? 'artifacts' : 'home';
    if (key !== viewKey) {
      const tab = tabOfRoute(r);
      const dir = viewKey ? enterDirection(viewTab, tab) : '';
      const switchingChats = r.name === 'chat' && viewKey.startsWith('chat:');
      safely(() => view?.destroy?.());                  // the old screen is gone at once; only the new one moves (css/nav.css)
      viewKey = key; viewTab = tab;
      shell.content.replaceChildren();
      if (dir) shell.content.dataset.enter = dir;
      else if (switchingChats) shell.content.dataset.enter = 'chat';
      else delete shell.content.dataset.enter;
      shell.setTopbar({ title: null, actions: [], chatId: null });
      view = r.name === 'chat' ? mountChat(shell.content, r.id) : r.name === 'artifacts' ? mountArtifacts(shell.content) : mountHome(shell.content);
      setPresenceChat(r.name === 'chat' ? r.id : null);
    }
  }
  syncTitle(); syncPill();
  const eligible = () => mode === 'app' || (mode === 'auth' && S.route.name === 'home');
  if (eligible()) safely(() => introduceGeneration(S.app.version, eligible, mode === 'app' ? tryGeneration : null));
}

function tryGeneration() {
  if (mode !== 'app') return;
  if (!view?.openModels) navigate('/');
  view?.openModels?.({ latest: true });
}
on('generation:open', () => { if (mode === 'app') openGeneration(tryGeneration); });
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

// The Android shell asks this first when Back is pressed: true means a layer (menu, window, sheet, drawer) was closed. The page never calls the app.
window.__cairnBack = closeTopLayer;

try { await boot(); } catch (e) { console.error(e); }
S.ready = true;
render();
startServiceWorker();
