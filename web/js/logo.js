// The Cairn mark: a "pebble bloom" — five river stones laid in a pinwheel, each one tucked a hairline behind its neighbour.
// Original, flat, one brand colour (amber) in five close tones. Pure geometry: no gradients, no tiny details, so it holds
// from a 16 px favicon to the sign-in screen. Motion (see base.css) lives on the .spin group only, which keeps the gaps exact:
//   .animated  the stones open out once, then the bloom takes one slow turn every 14 s
//   .thinking  the bloom turns steadily while the stones glow in sequence
//   .calm      no motion        (all motion is off with prefers-reduced-motion and data-perf="low")

const N = 5;
const STEP = 360 / N;
const TURN = 24;                                   // every stone leans by this angle: that is what makes the pinwheel
const GAP = 2.6;                                   // width of the hairline cut into a stone by its neighbour (viewBox units)
export const PETAL = 'M24 3.7C30.7 3.7 31.3 19.24 24 24.7C16.7 19.24 17.3 3.7 24 3.7Z';   // an egg-shaped pebble, fat end outwards
const rot = (k) => `rotate(${+(k * STEP + TURN).toFixed(2)} 24 24)`;

/** Five tones, lightest to deepest. Live marks use CSS variables so they follow light/dark. */
export const TONES_CSS = ['var(--logo-1)', 'var(--logo-2)', 'var(--logo-3)', 'var(--logo-4)', 'var(--logo-5)'];

/** SVG markup as a string (used by logo(), by the splash screen in index.html and by logoSvg()). `id` must be unique per document. */
export function markup({ id = 'lg', size = 48, fills = TONES_CSS, cls = '', label = '' } = {}) {
  let defs = ''; let stones = '';
  for (let k = 0; k < N; k++) {
    defs += `<mask id="${id}-${k}" maskUnits="userSpaceOnUse" x="-4" y="-4" width="56" height="56"><rect x="-4" y="-4" width="56" height="56" fill="#fff"/>`
      + `<path d="${PETAL}" transform="${rot((k + 1) % N)}" fill="#000" stroke="#000" stroke-width="${GAP}" stroke-linejoin="round"/></mask>`;
    stones += `<g class="p" style="--i:${k}" mask="url(#${id}-${k})"><path d="${PETAL}" transform="${rot(k)}" fill="${fills[k]}"/></g>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" viewBox="0 0 48 48" width="${size}" height="${size}" `
    + `${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}><defs>${defs}</defs><g class="spin">${stones}</g></svg>`;
}

let uid = 0;
/**
 * logo({ size: 40, animated: false, thinking: false, calm: false, title: '' }) → <svg class="logo">
 * Colours come from CSS variables, so the mark follows light/dark automatically.
 */
export function logo({ size = 40, animated = false, thinking = false, calm = false, title = '' } = {}) {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup({ id: `lg${++uid}`, size, label: title, cls: ['logo', animated && 'animated', thinking && 'thinking', calm && 'calm'].filter(Boolean).join(' ') });
  const el = tpl.content.firstElementChild;
  el.setThinking = (on) => el.classList.toggle('thinking', !!on);
  return el;
}

/** Mark + the word "Cairn" in the serif face (sidebar header, sign-in screen, share page). */
export function wordmark({ size = 28, name = 'Cairn', animated = false } = {}) {
  const wrap = document.createElement('span');
  wrap.className = 'wordmark';
  wrap.style.fontSize = `${Math.round(size * 0.72)}px`;
  wrap.append(logo({ size, animated }), Object.assign(document.createElement('span'), { textContent: name }));
  return wrap;
}

const TILES = {
  amber: { bg: ['#F7BE45', '#DE9208'], tones: ['#FFFDF6', '#FFF6DE', '#FFEBC0', '#FFDFA0', '#FFD383'] },
  dark: { bg: ['#1B1E23', '#121417'], tones: ['#FFD98C', '#FBC95F', '#F5B83D', '#E9A82A', '#D99A1B'] },
  light: { bg: ['#FFF8E6', '#FFEFCB'], tones: ['#F5B83D', '#EEAA25', '#E39A0B', '#CB8808', '#B07407'] },
  mono: { bg: ['#14171B', '#14171B'], tones: ['#ffffff', '#ffffff', '#ffffff', '#ffffff', '#ffffff'] }
};

/**
 * Static SVG with concrete colours (favicon, PWA icons, e-mail). theme: 'amber' | 'dark' | 'light' | 'mono'.
 * bg: false = mark only; radius: corner radius of the tile as a fraction of its size (0 = full bleed, for maskable icons).
 */
export function logoSvg({ theme = 'amber', size = 512, bg = true, pad = 0.2, radius = 0.225, id = 'lgs' } = {}) {
  const c = TILES[theme] || TILES.amber;
  const k = 1 - pad * 2;
  const inner = markup({ id, size: 48, fills: c.tones }).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const tile = bg === false ? '' : `<defs><linearGradient id="${id}-bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.bg[0]}"/><stop offset="1" stop-color="${c.bg[1]}"/></linearGradient></defs>`
    + `<rect width="48" height="48" rx="${+(48 * radius).toFixed(2)}" fill="url(#${id}-bg)"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 48 48">${tile}`
    + `<g transform="translate(${+(24 - 24 * k).toFixed(3)} ${+(24 - 24 * k).toFixed(3)}) scale(${+k.toFixed(3)})">${inner}</g></svg>`;
}
