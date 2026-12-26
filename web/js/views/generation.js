// Device-scoped release announcement. The app can restart or update while the dialog is open.
import { h, icon, button, openModal, registerIcons } from '../ui.js';
import { getLang } from '../i18n.js';
import { S } from '../state.js';

registerIcons({
  'intro-start': '<path d="M3 3l2 2M2 10h3M10 2v3M4 16l2-2M16 4l-2 2"/><path d="M8 8l13 5-6 2-2 6z"/>',
  'intro-chart': '<rect x="3" y="12" width="6" height="9" rx="1"/><rect x="9" y="3" width="6" height="18" rx="1"/><rect x="15" y="8" width="6" height="13" rx="1"/>',
  'intro-tasks': '<path d="M2 6l3 3 5-6M14 6h7M14 17h7"/><circle cx="6" cy="17" r="3.3"/>'
});

const key = 'cairn.intro.1.3.0';
let shown = false;

function alreadySeen() {
  if (shown) return true;
  try { if (localStorage.getItem(key) === '1') return true; } catch { /* restricted storage */ }
  try { return document.cookie.split(/;\s*/).includes(key + '=1'); } catch { return false; }
}

function remember() {
  shown = true;
  try { localStorage.setItem(key, '1'); return; } catch { /* storage full or blocked */ }
  try { document.cookie = key + '=1; Path=/; Max-Age=34560000; SameSite=Lax'; } catch { /* memory only */ }
}

export function introduceGeneration(version, eligible, onTry) {
  if (version !== '1.3.0' || alreadySeen()) return;
  const show = () => {
    if (!eligible() || alreadySeen()) return;
    if (document.hidden) {
      document.addEventListener('visibilitychange', show, { once: true });
      return;
    }
    openGeneration(onTry);
    remember();
  };
  if (navigator.locks?.request) void navigator.locks.request(key, show).catch(show);
  else show();
}

export function openGeneration(onTry) {
  const ru = getLang() === 'ru';
  const paid = S.models.filter(m => S.features.paidFamilies?.includes(m.family)).map(m => m.name);
  const names = [...new Set(paid)].join(ru ? ' и ' : ' and ');
  const lines = [
    ['intro-start', 'Создайте с Topaz прототип приложения и доработайте его прямо в чате.', 'Build an app prototype with Topaz and refine it right in the chat.'],
    ['intro-chart', 'Попросите Quartz сравнить данные, а Opal — кратко изложить выводы.', 'Ask Quartz to compare data and Opal to summarize the findings.'],
    ['intro-tasks', 'Разберите с Sapphire архитектуру проекта и найдите слабые места.', 'Review your project architecture with Sapphire and spot weak points.']
  ];
  const video = h('video', {
    muted: true, playsinline: true, autoplay: true, loop: true, preload: 'auto',
    disablepictureinpicture: true, disableremoteplayback: true, tabindex: '-1',
    controlslist: 'nodownload nofullscreen noremoteplayback noplaybackrate',
    'aria-hidden': 'true', poster: '/media/cairn-17.jpg'
  });
  video.muted = video.defaultMuted = true;
  const film = h('div', { class: 'intro-film', oncontextmenu: e => e.preventDefault() }, video);
  const title = ru ? 'От идеи до готового проекта с моделями поколения 1.7' : 'From idea to finished project with Generation 1.7';
  const action = onTry ? (ru ? 'Попробовать модели 1.7' : 'Try Generation 1.7')
    : (ru ? 'Войти, чтобы попробовать' : 'Sign in to try it');
  const content = h('div', { class: ['intro-copy', names && 'with-plans'] },
    h('span', { class: 'intro-release' }, ru ? 'Новое' : 'New'),
    h('h2', null, title),
    h('ul', { class: 'intro-lineup' }, lines.map(([glyph, r, en], index) =>
      h('li', { style: { '--order': index } }, icon(glyph, { size: 22, stroke: 1.6 }), h('span', null, ru ? r : en)))),
    names && h('p', { class: 'intro-plans' }, ru ? names + ' — на платных тарифах.' : names + ' require a paid plan.'),
    h('div', { class: 'intro-actions' },
      button(action, { cls: 'intro-next', onclick: () => { modal.close(); onTry?.(); } }),
      button(ru ? 'Позже' : 'Later', { cls: 'intro-later', onclick: () => modal.close() })));
  let src, closed = false;
  const controller = new AbortController();
  const modal = openModal({ title, size: 'generation', content: [film, content], onClose() {
    closed = true;
    controller.abort();
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (src) URL.revokeObjectURL(src);
  } });
  modal.el.parentElement.classList.add('intro-layer');
  const opts = { signal: controller.signal };
  // Keep the edge captions visible, then centre the logo on the end card.
  video.addEventListener('timeupdate', () => film.classList.toggle('end-card', video.currentTime >= 7.8), opts);
  // No media controls, focus or gesture targets. Background apps release the decoder.
  const resume = () => {
    if (closed || document.hidden || !video.src || video.error || !video.paused) return;
    video.play().catch(() => { /* OS autoplay policies may keep the poster visible. */ });
  };
  video.addEventListener('pause', resume, opts);
  document.addEventListener('visibilitychange', () => document.hidden ? video.pause() : resume(), opts);
  modal.el.addEventListener('pointerdown', resume, opts);
  // A local blob loops without re-downloading or relying on Range support from the PWA host.
  async function loadFilm() {
    for (const ext of ['mp4', 'webm']) {
      if (!video.canPlayType('video/' + ext)) continue;
      try {
        const response = await fetch('/media/cairn-17.' + ext, opts);
        if (!response.ok) continue;
        const blob = await response.blob();
        if (closed) return;
        src = URL.createObjectURL(blob);
        video.src = src;
        const ready = await new Promise(resolve => {
          video.onloadeddata = () => resolve(true);
          video.onerror = () => resolve(false);
          controller.signal.addEventListener('abort', () => resolve(false), { once: true });
          resume();
        });
        video.onloadeddata = video.onerror = null;
        if (closed || ready) return;
        URL.revokeObjectURL(src);
      } catch { if (closed) return; }
    }
    video.removeAttribute('src');
    video.load();
  }
  void loadFilm();
}
