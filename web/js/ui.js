// DOM helpers, icons and small widgets (menu, modal, toast, switch, segmented). No dependencies.
import { t } from './i18n.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// ───────────── element factory ─────────────
/**
 * h('div', { class: 'row', onclick: fn, dataset: { id: 1 }, style: { color: 'red' } }, 'text', child, [more], cond && el)
 * Children may be strings, numbers, Nodes, arrays (flattened) or falsy (skipped).
 */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  applyProps(el, props);
  append(el, kids);
  return el;
}
export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
  append(el, kids);
  return el;
}
function applyProps(el, props) {
  if (!props) return;
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : typeof v === 'object' ? Object.entries(v).filter(([, on]) => on).map(([c]) => c).join(' ') : v;
    else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else for (const [p, val] of Object.entries(v)) { if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val; } }
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'ref') v(el);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
}
function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false || k === true) continue;
    if (Array.isArray(k)) append(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const clear = (el) => { el.replaceChildren(); return el; };
export const fragment = (...kids) => { const f = document.createDocumentFragment(); append(f, kids); return f; };

// ───────────── icons (Lucide-style, 24×24, stroke) ─────────────
const I = {
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  send: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/>',
  paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  'mic-off': '<line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/>',
  waveform: '<path d="M2 10L2 13M6 6L6 17M10 3L10 21M14 8L14 15M18 5L18 18M22 10L22 13"/>',
  'select-text': '<path d="M5 3H3v3m16-3h2v3M3 18v3h2m16-3v3h-2M8 8V6h8v2m-4-2v12m-3 0h6"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  'more-v': '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
  pin: '<line x1="12" x2="12" y1="17" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>',
  'pin-off': '<line x1="2" x2="22" y1="2" y2="22"/><line x1="12" x2="12" y1="17" y2="22"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h12"/><path d="M15 9.34V6h1a2 2 0 0 0 0-4H7.89"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  settings: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>', 'chevron-up': '<path d="m18 15-6-6-6 6"/>', 'chevron-left': '<path d="m15 18-6-6 6-6"/>', 'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevrons-updown': '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  'arrow-up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', 'arrow-down': '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>', 'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  'file-text': '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/><line x1="10" x2="8" y1="9" y2="9"/>',
  'file-code': '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/>',
  'file-plus': '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M12 18v-6"/><path d="M9 15h6"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  'folder-open': '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  video: '<path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3" fill="currentColor"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor"/><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  'volume-off': '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  'bell-off': '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><path d="m2 2 20 20"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  'external-link': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  layout: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/>',
  'panel-left': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  'panel-right': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  diff: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><path d="M11 18H8a2 2 0 0 1-2-2V9"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  'check-circle': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'x-circle': '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  palette: '<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  droplet: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
  cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  'new-chat': '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
  globe2: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 3a12 12 0 0 0 0 16"/><path d="M11 3a12 12 0 0 1 0 16"/><path d="M3 11h16"/>'
};

/** icon('send', { size: 18 }) → <svg class="icon">. Unknown names render an empty box (and warn once). */
export function icon(name, { size = 20, cls = '', stroke } = {}) {
  const el = document.createElementNS(SVG_NS, 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('width', size); el.setAttribute('height', size);
  el.setAttribute('class', `icon ${cls}`.trim());
  el.setAttribute('aria-hidden', 'true');
  if (stroke) el.style.strokeWidth = stroke;
  if (!(name in I)) console.warn(`[ui] unknown icon "${name}"`);
  el.innerHTML = I[name] || '';
  return el;
}
export const iconNames = () => Object.keys(I);
/** Modules that need extra glyphs add them from their own file: registerIcons({ name: '<inner svg markup, 24×24, stroke-based>' }). */
export function registerIcons(map) { for (const [k, v] of Object.entries(map)) if (!(k in I)) I[k] = v; }

/** Pick a file icon name from a mime type / file kind. */
export function fileIcon(kindOrMime = '', name = '') {
  const k = String(kindOrMime);
  if (k === 'image' || k.startsWith('image/')) return 'image';
  if (k === 'video' || k.startsWith('video/')) return 'video';
  if (k === 'audio' || k.startsWith('audio/')) return 'music';
  if (k === 'archive' || /zip|tar|gzip/.test(k)) return 'archive';
  if (k === 'code' || /\.(jsx?|tsx?|py|html?|css|json|ya?ml|sh|go|rs|java|c|cpp|h|cs|php|rb|sql|md)$/i.test(name)) return 'file-code';
  if (k === 'document' || k === 'text' || k === 'table' || k.startsWith('text/')) return 'file-text';
  return 'file';
}

// ───────────── buttons & small widgets ─────────────
export function iconButton(name, { title = '', onclick, cls = '', size = 20, glass = false, ...rest } = {}) {
  return h('button', { type: 'button', class: ['icon-btn', glass && 'glass', cls], title, 'aria-label': title, onclick, ...rest }, icon(name, { size }));
}
export function button(label, { variant = '', icon: ic, onclick, cls = '', type = 'button', ...rest } = {}) {
  return h('button', { type, class: ['btn', variant, cls], onclick, ...rest }, ic && icon(ic, { size: 18 }), label != null && h('span', null, label));
}
/** <button role="switch">; returns the element, with .set(bool) and .checked. */
export function switchEl({ checked = false, onChange, label = '' } = {}) {
  const el = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!checked), 'aria-label': label });
  el.checked = !!checked;
  el.set = (v) => { el.checked = !!v; el.setAttribute('aria-checked', String(!!v)); };
  el.addEventListener('click', () => { el.set(!el.checked); onChange?.(el.checked); });
  return el;
}
/** Segmented control. options: [{ value, label, title?, disabled? }]. el.set(value) updates the selection. */
export function segmented({ options, value, onChange, label = '' }) {
  const el = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const btns = options.map(o => h('button', {
    type: 'button', role: 'radio', title: o.title || '', disabled: !!o.disabled, dataset: { value: o.value },
    onclick: () => { el.set(o.value); onChange?.(o.value); }
  }, o.label));
  const paint = (v) => btns.forEach(b => { const on = b.dataset.value === String(v); b.setAttribute('aria-checked', String(on)); b.setAttribute('aria-pressed', String(on)); });
  el.set = (v) => {
    if (v === el.value) return;
    const prev = btns.find(b => b.dataset.value === String(el.value));
    const next = btns.find(b => b.dataset.value === String(v));
    if (prev && next && el.isConnected && next.offsetWidth) {
      next.style.setProperty('--from-x', `${prev.offsetLeft - next.offsetLeft}px`);
      next.style.setProperty('--from-y', `${prev.offsetTop - next.offsetTop}px`);
      next.style.setProperty('--from-scale', String(prev.offsetWidth / next.offsetWidth));
      next.classList.add('glide');
    }
    el.value = v;
    paint(v);
  };
  el.addEventListener('keydown', e => {
    const enabled = btns.filter(b => !b.disabled);
    const pos = enabled.indexOf(e.target);
    if (pos < 0) return;
    const i = { ArrowRight: pos+1, ArrowDown: pos+1, ArrowLeft: pos-1, ArrowUp: pos-1, Home: 0, End: enabled.length-1 }[e.key];
    if (!Number.isInteger(i)) return;
    e.preventDefault();
    const next = enabled[(i + enabled.length) % enabled.length];
    next.focus();
    next.click();
  });
  el.append(...btns);
  el.set(value);
  return el;
}
export function spinner(size = 18) { const s = h('span', { class: 'spinner' }); s.style.width = s.style.height = `${size}px`; return s; }
/** Round avatar: the uploaded picture or the first letter of the username. */
export function avatarEl(user, size = 36) {
  const el = h('span', { class: 'avatar', style: { '--s': `${size}px` } });
  if (user?.hasAvatar) el.append(h('img', { src: `/api/me/avatar?v=${user.avatarV || 0}`, alt: '', draggable: 'false', loading: 'lazy' }));
  else el.textContent = (user?.username || '?').slice(0, 1).toUpperCase();
  return el;
}
export function field(label, input, { hint = '', error = '' } = {}) {
  return h('div', { class: 'field' }, label && h('label', null, label), input, hint && h('div', { class: 'hint' }, hint), error && h('div', { class: 'error' }, error));
}

// ───────────── toasts ─────────────
let toastHost;
export function toast(message, { type = 'info', ms = 3400 } = {}) {
  if (!toastHost || !toastHost.isConnected) { toastHost = h('div', { class: 'toast-host', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const el = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' },
    type === 'error' ? icon('alert', { size: 18 }) : type === 'success' ? icon('check-circle', { size: 18 }) : null, h('span', null, message));
  toastHost.append(el);
  const kill = () => { el.classList.add('leaving'); setTimeout(() => el.remove(), 220); };
  setTimeout(kill, ms);
  el.addEventListener('click', kill);
  return { close: kill };
}

// ───────────── popover menu ─────────────
/**
 * openMenu(anchorElement | {x, y}, items, { align: 'start'|'end', width })
 * items: [{ label, icon, sub, onClick, danger, disabled, checked }, { separator: true }, { title: 'Section' }]
 */
/**
 * Takes an overlay out of the page with its closing animation: `.leaving` starts it (css/base.css) and its `animationend` removes the
 * node. The timer is the safety net for when no animation runs (no CSS, a hidden tab, an engine that skips it) and stays under 300 ms.
 * The layer is inert from the first moment, so it neither takes clicks nor keeps focus while it fades.
 */
function leave(layer) {
  if (!layer.isConnected || layer.classList.contains('leaving')) return;
  layer.classList.add('leaving');
  layer.inert = true;
  let timer = 0;
  const done = () => { clearTimeout(timer); layer.removeEventListener('animationend', onEnd); layer.remove(); };
  const onEnd = (e) => { if (/-out$/.test(e.animationName)) done(); };         // only the closing keyframes; other animations inside may end meanwhile
  layer.addEventListener('animationend', onEnd);
  timer = setTimeout(done, 280);
}

// A downward swipe on the grip can dismiss a sheet without taking gestures from its scrollable content.
export function sheetGrip(close) {
  const grip = h('div', { class: 'sheet-grip', 'aria-hidden': 'true' });
  let start;
  grip.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    start = e.clientY;
    grip.setPointerCapture(e.pointerId);
  };
  grip.onpointerup = e => {
    if (e.isPrimary && grip.hasPointerCapture(e.pointerId) && e.clientY - start >= 44) close();
  };
  return grip;
}

export function dismissPopover(layer, trigger) {
  const restoreFocus = layer.contains(document.activeElement);
  leave(layer);
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus({ preventScroll: true });
}

export function openMenu(anchor, items, { align = 'start', minWidth } = {}) {
  const layer = h('div', { class: 'menu-layer' });
  const menu = h('div', { class: 'menu', role: 'menu', tabindex: '-1' });
  if (minWidth) menu.style.minWidth = `${minWidth}px`;
  const prevFocus = document.activeElement;
  let closed = false;
  const close = () => { if (closed) return; closed = true; leave(layer); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', close); try { prevFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ } };
  for (const it of items) {
    if (!it) continue;
    if (it.separator) { menu.append(h('div', { class: 'menu-sep', role: 'separator' })); continue; }
    if (it.title) { menu.append(h('div', { class: 'menu-title' }, it.title)); continue; }
    menu.append(h('button', {
      type: 'button', role: 'menuitem', class: ['menu-item', it.danger && 'danger'], disabled: !!it.disabled,
      onclick: (e) => { e.stopPropagation(); close(); it.onClick?.(); }
    }, it.icon && icon(it.icon, { size: 18 }), h('span', { class: 'grow' }, it.label, it.sub && h('span', { class: 'sub' }, it.sub)), it.checked && icon('check', { size: 18, cls: 'check' })));
  }
  layer.append(menu);
  overlayClose.set(layer, close);
  layer.addEventListener('pointerdown', (e) => { if (e.target === layer) { e.preventDefault(); close(); } });
  layer.addEventListener('contextmenu', (e) => { e.preventDefault(); close(); });
  document.body.append(layer);
  // position near the anchor, flipping/clamping inside the viewport
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y, width: 0, height: 0 };
  const mw = menu.offsetWidth; const mh = menu.offsetHeight; const vw = innerWidth; const vh = innerHeight; const pad = 8;
  let left = align === 'end' ? r.right - mw : r.left;
  left = Math.max(pad, Math.min(left, vw - mw - pad));
  let top = r.bottom + 6; let oy = 'top';
  if (top + mh > vh - pad) { const above = r.top - mh - 6; if (above >= pad) { top = above; oy = 'bottom'; } else top = Math.max(pad, vh - mh - pad); }
  menu.style.left = `${left}px`; menu.style.top = `${top}px`;
  menu.style.setProperty('--ox', `${align === 'end' ? 'right' : 'left'} ${oy}`);
  function onKey(e) {
    if (e.cairnBack) return;                                                                  // a Back press is closeTopLayer's business (see below)
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const els = [...menu.querySelectorAll('.menu-item:not([disabled])')];
    if (!els.length) return;
    const i = els.indexOf(document.activeElement);
    els[(i + (e.key === 'ArrowDown' ? 1 : -1) + els.length) % els.length].focus();
  }
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', close);
  menu.focus({ preventScroll: true });
  return { close, el: menu };
}

// ───────────── modal ─────────────
let modalDepth = 0;
/**
 * openModal({ title, content, footer, size: ''|'wide'|'narrow', dismissable: true, onClose })
 * content/footer: Node | array of Nodes. Returns { el, body, foot, close, setTitle }.
 */
export function openModal({ title = '', content, footer, size = '', dismissable = true, onClose } = {}) {
  const prevFocus = document.activeElement;
  const titleEl = h('h2', null, title);
  const closeBtn = dismissable ? iconButton('x', { title: t('common.close'), cls: 'sm', onclick: () => close() }) : null;
  const body = h('div', { class: 'modal-body' }, content);
  const foot = footer ? h('div', { class: 'modal-foot' }, footer) : null;
  const modal = h('div', { class: `modal ${size}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('div', { class: 'modal-head' }, titleEl, closeBtn), body, foot);
  if (dismissable) modal.prepend(sheetGrip(() => close()));
  const backdrop = h('div', { class: 'modal-backdrop' }, modal);
  overlayClose.set(backdrop, dismissable ? () => close() : null);
  let closed = false;
  function close(result) {
    if (closed) return; closed = true;
    document.removeEventListener('keydown', onKey, true);
    leave(backdrop);
    if (--modalDepth === 0) document.documentElement.classList.remove('modal-open');
    try { prevFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    onClose?.(result);
  }
  function onKey(e) {
    if (e.cairnBack) return;
    if (backdrop !== [...document.querySelectorAll('.modal-backdrop:not(.leaving)')].pop()) return;       // only the top-most modal reacts (one that is closing no longer counts)
    if (e.key === 'Escape' && dismissable) { e.stopPropagation(); close(); }
    else if (e.key === 'Tab') {                                                               // keep focus inside
      const f = [...modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])')].filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  if (dismissable) { let down = false; backdrop.addEventListener('pointerdown', (e) => { down = e.target === backdrop; }); backdrop.addEventListener('click', (e) => { if (down && e.target === backdrop) close(); down = false; }); }
  document.addEventListener('keydown', onKey, true);
  if (modalDepth++ === 0) document.documentElement.classList.add('modal-open');
  document.body.append(backdrop);
  const auto = modal.querySelector('[autofocus], input:not([type=hidden]), textarea');
  (auto || closeBtn || modal).focus?.({ preventScroll: true });
  return { el: modal, body, foot, close, setTitle: (s) => { titleEl.textContent = s; modal.setAttribute('aria-label', s); } };
}

// ───────────── the Back button ─────────────
/** What can lie over the page as a layer of its own: menus and windows (made in this file), the model picker, the file viewer, the voice screen. */
const OVERLAYS = '.menu-layer, .modal-backdrop, .mp-layer, .fv, .lv';
const overlayClose = new WeakMap();      // menu or window layer → how to close it (null: a window that cannot be dismissed, so Back leaves it alone)
const backClosers = [];                  // layers that a view keeps for itself (the project sheet, the drawer): { close, z }

/**
 * A view with a layer of its own (one that is not found by OVERLAYS) adds a closer for it. close() returns true when it closed something,
 * and false when its layer is not on screen; z is the layer's z-index, so that the top-most layer is the first to go. Returns the remover.
 */
export function onBack(close, z = 0) {
  const entry = { close, z };
  backClosers.push(entry);
  return () => { const i = backClosers.indexOf(entry); if (i >= 0) backClosers.splice(i, 1); };
}

/**
 * What the Android shell asks first when Back is pressed (`window.__cairnBack`, set in main.js): close the layer that is on top, and say so.
 * "On top" is by z-index and, among equals, the one that came last. False: nothing was there to close, and Back does its usual work.
 */
export function closeTopLayer() {
  const stack = [];
  for (const el of document.querySelectorAll(OVERLAYS)) {
    if (el.classList.contains('leaving')) continue;                                   // already on its way out
    stack.push({ z: parseInt(getComputedStyle(el).zIndex, 10) || 0, close: () => { closeOverlay(el); return true; } });
  }
  stack.push(...backClosers);
  const order = new Map(stack.map((layer, i) => [layer, i]));
  stack.sort((a, b) => b.z - a.z || order.get(b) - order.get(a));
  for (const layer of stack) if (layer.close()) return true;
  return false;
}

function closeOverlay(el) {
  if (overlayClose.has(el)) { overlayClose.get(el)?.(); return; }
  // A layer of another file: all of those answer to Escape on the document. The flag keeps the menus, windows and drawer out of it.
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  key.cairnBack = true;
  document.dispatchEvent(key);
}

/** Yes/no dialog → Promise<boolean>. */
export function confirmDialog({ title, text, confirm = t('common.ok'), cancel = t('common.cancel'), danger = false } = {}) {
  return new Promise((resolve) => {
    let m;
    const ok = button(confirm, { variant: danger ? 'danger solid' : 'primary', onclick: () => { resolve(true); m.close(true); } });
    const no = button(cancel, { onclick: () => m.close(false) });
    m = openModal({ title, size: 'narrow', content: text && h('p', { style: { margin: '4px 0 0', color: 'var(--text-2)' } }, text), footer: [no, ok], onClose: (r) => { if (r !== true) resolve(false); } });
    ok.focus();
  });
}
/** Single-line text prompt → Promise<string|null>. validate(value) may return an error string. */
export function promptDialog({ title, label = '', value = '', placeholder = '', confirm = t('common.save'), validate, maxLength = 120 } = {}) {
  return new Promise((resolve) => {
    let m;
    const input = h('input', { class: 'input', value, placeholder, maxlength: maxLength, autofocus: true, 'aria-label': label || title });
    const err = h('div', { class: 'form-error' });
    const submit = () => { const v = input.value.trim(); const bad = validate?.(v); if (bad) { err.textContent = bad; return; } resolve(v); m.close(true); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    m = openModal({
      title, size: 'narrow', content: h('div', { class: 'stack' }, label && h('label', { class: 'label' }, label), input, err),
      footer: [button(t('common.cancel'), { onclick: () => m.close(false) }), button(confirm, { variant: 'primary', onclick: submit })], onClose: (r) => { if (r !== true) resolve(null); }
    });
    input.select();
  });
}

// ───────────── utilities ─────────────
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0', top: '0' }, readonly: true });
  ta.value = text; document.body.append(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}
export const debounce = (fn, ms = 200) => { let id; const d = (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; d.cancel = () => clearTimeout(id); return d; };
export const throttle = (fn, ms = 100) => { let last = 0; let id; return (...a) => { const now = Date.now(); const rest = ms - (now - last); clearTimeout(id); if (rest <= 0) { last = now; fn(...a); } else id = setTimeout(() => { last = Date.now(); fn(...a); }, rest); }; };
/** Run fn at most once per animation frame with the latest arguments. */
export const rafThrottle = (fn) => { let id = 0; let args; const r = (...a) => { args = a; if (!id) id = requestAnimationFrame(() => { id = 0; fn(...args); }); }; r.cancel = () => { cancelAnimationFrame(id); id = 0; }; return r; };
/** Grow a <textarea> with its content up to maxPx. */
export function autosize(ta, maxPx = 220) {
  const fit = () => {
    ta.style.height = 'auto';
    const height = ta.scrollHeight;
    if (height) ta.style.height = Math.min(height,maxPx) + 'px';
    ta.style.overflowY = height > maxPx ? 'auto' : 'hidden';
  };
  ta.addEventListener('input', fit);
  requestAnimationFrame(fit);
  ta.fit = fit;
  return fit;
}
export const isTouch = () => matchMedia('(pointer: coarse)').matches;
export const isMobile = () => matchMedia('(max-width: 760px)').matches;
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));
/** Safe localStorage (private mode / blocked storage must never break the app). */
export const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
};
/** Download a Blob or URL with a filename. */
export function saveAs(blobOrUrl, filename) {
  const url = typeof blobOrUrl === 'string' ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  const a = h('a', { href: url, download: filename || '' });
  document.body.append(a); a.click(); a.remove();
  if (typeof blobOrUrl !== 'string') setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
