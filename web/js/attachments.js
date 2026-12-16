// Attachments: pick / drop / paste → prepare in the browser → upload with progress → tiles in the composer,
// chips inside sent messages and a full-screen viewer.
//   images  are re-encoded when large (long side ≤ 2048, EXIF orientation applied)
//   videos  become ≤ 12 scene-aware frames (JPEG) + the sound as a 16 kHz mono WAV that the server transcribes (+ the original, if it fits)
//   audio   is transcribed by the server (converted to a small WAV first when it is too big)
//   others  are uploaded as they are
import { h, icon, iconButton, fileIcon, toast, saveAs } from './ui.js';
import { t, register, onLang, fmtBytes, errorText } from './i18n.js';
import { api, upload, urls } from './api.js';
import { S } from './state.js';
import { highlight, normLang, canHighlight } from './highlight.js';
import { langOf } from './shared/protocol.js';
import { encodeWav } from './audio.js';

register({
  en: {
    'attach.drop': 'Drop files to attach', 'attach.remove': 'Remove', 'attach.retry': 'Try again', 'attach.preparing': 'Preparing…', 'attach.uploading': 'Uploading…',
    'err.too_many_parts': 'Too many attachments or video frames. Send fewer files at once.',
    'attach.reading_video': 'Reading video {n}/{total}', 'attach.audio_track': 'Extracting sound…', 'attach.video': 'Video', 'attach.audio': 'Audio', 'attach.frames': '{n} frames',
    'attach.too_many': 'One message can carry up to {n} files.', 'attach.too_large': '“{name}” is larger than {mb} MB.',
    'attach.video_unreadable': 'This browser cannot read this video (unsupported format).', 'attach.audio_trimmed': 'Only the first {min} min of the sound will be transcribed.',
    'attach.transcript': 'Transcript', 'attach.no_transcript': 'No transcript for this recording.', 'attach.download': 'Download', 'attach.open_new': 'Open in a new tab',
    'attach.prev': 'Previous', 'attach.next': 'Next', 'attach.pdf_hint': 'If the document does not show here, open it in a new tab.', 'attach.truncated': 'Only the beginning of the file is shown.',
    'attach.loading': 'Loading…', 'attach.failed': 'The file could not be loaded.', 'attach.pages': '{n} pages', 'attach.view_text': 'Extracted text', 'attach.view_original': 'Original',
    'attach.close': 'Close', 'attach.empty_file': '“{name}” is empty.', 'attach.no_preview': 'No preview for this type of file.'
  },
  ru: {
    'attach.drop': 'Отпустите файлы, чтобы прикрепить', 'attach.remove': 'Убрать', 'attach.retry': 'Повторить', 'attach.preparing': 'Подготовка…', 'attach.uploading': 'Загрузка…',
    'err.too_many_parts': 'Слишком много вложений или кадров видео. Отправьте файлы частями.',
    'attach.reading_video': 'Чтение видео {n}/{total}', 'attach.audio_track': 'Извлечение звука…', 'attach.video': 'Видео', 'attach.audio': 'Аудио', 'attach.frames': 'Кадров: {n}',
    'attach.too_many': 'К одному сообщению можно приложить до {n} файлов.', 'attach.too_large': 'Файл «{name}» больше {mb} МБ.',
    'attach.video_unreadable': 'Браузер не может прочитать это видео (неподдерживаемый формат).', 'attach.audio_trimmed': 'Будут расшифрованы только первые {min} мин звука.',
    'attach.transcript': 'Расшифровка', 'attach.no_transcript': 'Для этой записи нет расшифровки.', 'attach.download': 'Скачать', 'attach.open_new': 'Открыть в новой вкладке',
    'attach.prev': 'Назад', 'attach.next': 'Вперёд', 'attach.pdf_hint': 'Если документ не отображается здесь, откройте его в новой вкладке.', 'attach.truncated': 'Показано только начало файла.',
    'attach.loading': 'Загрузка…', 'attach.failed': 'Не удалось загрузить файл.', 'attach.pages': 'Страниц: {n}', 'attach.view_text': 'Извлечённый текст', 'attach.view_original': 'Оригинал',
    'attach.close': 'Закрыть', 'attach.empty_file': 'Файл «{name}» пуст.', 'attach.no_preview': 'Для этого типа файлов нет предпросмотра.'
  }
});

// ───────────── helpers ─────────────
const MAX_FILES = 20;
const IMG_SIDE = 2048;
const FRAME_SIDE = 1024;
const MAX_FRAMES = 12;
const maxBytes = () => (S.features?.maxUploadMb || 25) * 1024 * 1024;
const uid = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : Math.random().toString(36).slice(2, 12) + Date.now().toString(36));
const mmss = (s) => { s = Math.max(0, Math.round(s)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const extOf = (n) => ((/\.([a-z0-9]{1,8})$/i.exec(n || '') || [])[1] || '').toLowerCase();
const baseOf = (n) => String(n || 'file').replace(/\.[^.]+$/, '') || 'file';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv' };
const mimeOf = (f) => f.type || MIME_BY_EXT[extOf(f.name)] || 'application/octet-stream';

function kindOf(file) {
  const m = (file.type || '').toLowerCase(); const e = extOf(file.name);
  if (m.startsWith('image/') || /^(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/.test(e)) return 'image';
  if (m.startsWith('video/') || /^(mp4|m4v|mov|webm|mkv|avi|ogv|3gp)$/.test(e)) return 'video';
  if (m.startsWith('audio/') || /^(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/.test(e)) return 'audio';
  return 'file';
}
const localError = (message, code = 'local') => Object.assign(new Error(message), { code, local: message });
const isSvg = (m) => /svg/.test(m?.mime || '') || extOf(m?.name) === 'svg';
const fileUrl = (m, o) => urls.file(m.id, isSvg(m) ? { as: 'img', ...o } : o);

/** Small pool: run `fn` over `items` with at most `n` in flight; the first failure rejects. */
async function pool(items, n, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

// ───────────── image preparation ─────────────
const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));
async function decodeImage(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.decoding = 'async'; img.src = url; await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}
/** Downscale / re-encode when it pays off. Returns { blob, name, mime, w, h }. Never throws: on any failure the original goes up. */
async function prepareImage(file) {
  const keep = { blob: file, name: file.name, mime: mimeOf(file) };
  if (/gif|svg/.test(file.type) || extOf(file.name) === 'svg' || extOf(file.name) === 'gif') return keep;
  let src;
  try { src = await decodeImage(file); } catch { return keep; }
  const w = src.width || src.naturalWidth; const hh = src.height || src.naturalHeight;
  if (!w || !hh) { src.close?.(); return keep; }
  const scale = Math.min(1, IMG_SIDE / Math.max(w, hh));
  const jpeg = file.type === 'image/jpeg';
  const heavy = file.size > (jpeg ? 400 : 1700) * 1024;             // phone JPEGs may carry an EXIF rotation → always re-encode them
  const png = file.type === 'image/png';
  if (scale === 1 && !heavy && !jpeg) { src.close?.(); return { ...keep, w, h: hh }; }
  if (scale === 1 && png && file.size <= 4 * 1024 * 1024) { src.close?.(); return { ...keep, w, h: hh }; }
  const tw = Math.max(1, Math.round(w * scale)); const th = Math.max(1, Math.round(hh * scale));
  const c = document.createElement('canvas'); c.width = tw; c.height = th;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, tw, th);               // flatten transparency for JPEG
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, tw, th);
  src.close?.();
  const blob = await toBlob(c, 'image/jpeg', 0.86);
  c.width = c.height = 0;
  if (!blob || (scale === 1 && blob.size >= file.size)) return { ...keep, w, h: hh };
  return { blob, name: `${baseOf(file.name)}.jpg`, mime: 'image/jpeg', w: tw, h: th };
}

// ───────────── video: frames + sound ─────────────
const waitEvent = (el, ok, ms = 8000) => new Promise((res, rej) => {
  const done = (fn, v) => { clearTimeout(tm); el.removeEventListener(ok, onOk); el.removeEventListener('error', onErr); fn(v); };
  const onOk = () => done(res); const onErr = () => done(rej, new Error('media'));
  const tm = setTimeout(() => done(rej, new Error('timeout')), ms);
  el.addEventListener(ok, onOk, { once: true }); el.addEventListener('error', onErr, { once: true });
});
async function openVideo(file) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  const dispose = () => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } URL.revokeObjectURL(url); };
  try {
    await waitEvent(v, 'loadedmetadata', 10000);
    if (!Number.isFinite(v.duration)) {                              // some webm files report Infinity until the end is reached
      v.currentTime = 1e9; await waitEvent(v, 'durationchange', 3000).catch(() => {}); v.currentTime = 0;
    }
    if (!v.videoWidth || !v.videoHeight || !Number.isFinite(v.duration) || v.duration <= 0) throw new Error('empty');
  } catch (e) { dispose(); throw localError(t('attach.video_unreadable'), 'video_unreadable'); }
  return { v, dur: v.duration, w: v.videoWidth, h: v.videoHeight, dispose };
}
const seek = (v, at) => new Promise((res) => {
  let tm;
  const done = () => { clearTimeout(tm); v.removeEventListener('seeked', done); res(); };
  tm = setTimeout(done, 5000);
  v.addEventListener('seeked', done, { once: true });
  v.currentTime = Math.min(Math.max(0, at), Math.max(0, v.duration - 0.05));
});
const settle = () => new Promise((r) => requestAnimationFrame(() => r()));
function grab(v, canvas, side) {
  const k = Math.min(1, side / Math.max(v.videoWidth, v.videoHeight));
  canvas.width = Math.max(1, Math.round(v.videoWidth * k)); canvas.height = Math.max(1, Math.round(v.videoHeight * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: canvas.width <= 64 });
  ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
  return ctx;
}
/** Scene-aware sampling: look at 2 candidates per wanted frame, keep the one that differs most from its predecessor in each segment. */
async function sampleFrames(vid, { signal, onStep }) {
  const { v, dur } = vid;
  const want = dur < 3 ? 3 : Math.min(MAX_FRAMES, Math.max(4, Math.round(dur / 4)));
  const K = want * 2;
  const times = Array.from({ length: K }, (_, i) => dur * (i + 0.5) / K);
  const tiny = document.createElement('canvas'); const scores = []; let prev = null;
  for (let i = 0; i < K; i++) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    await seek(v, times[i]); await settle();
    const ctx = grab(v, tiny, 48);
    const px = ctx.getImageData(0, 0, tiny.width, tiny.height).data;
    const g = new Uint8Array(px.length / 4);
    for (let j = 0, k = 0; j < px.length; j += 4, k++) g[k] = (px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114) | 0;
    let d = 0; if (prev && prev.length === g.length) { for (let k = 0; k < g.length; k++) d += Math.abs(g[k] - prev[k]); d /= g.length; }
    scores.push(prev ? d : 0); prev = g;
    onStep?.(i + 1, K + want);
  }
  const picks = [];
  for (let s = 0; s < want; s++) {
    const a = s * 2; const b = a + 1;
    picks.push(scores[b] > scores[a] ? b : a);
  }
  const frames = []; const canvas = document.createElement('canvas');
  for (let n = 0; n < picks.length; n++) {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    const at = times[picks[n]];
    await seek(v, at); await settle();
    grab(v, canvas, FRAME_SIDE);
    const blob = await toBlob(canvas, 'image/jpeg', 0.82);
    if (blob) frames.push({ at, blob });
    onStep?.(K + n + 1, K + want);
  }
  canvas.width = canvas.height = tiny.width = tiny.height = 0;
  return frames;
}

/** Decode any audio / video file in the browser → 16 kHz mono WAV. Returns null when there is no (audible) sound or decoding is not possible. */
export async function extractWav(file, { maxSeconds } = {}) {
  const limit = (matchMedia('(pointer: coarse)').matches ? 120 : 220) * 1024 * 1024;
  if (file.size > limit) return null;
  const AC = window.AudioContext || window.webkitAudioContext; const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!AC || !OAC) return null;
  let decoded; const ctx = new AC();
  try { decoded = await ctx.decodeAudioData(await file.arrayBuffer()); } catch { return null; } finally { try { ctx.close(); } catch { /* ignore */ } }
  if (!decoded || decoded.duration < 0.4) return null;
  const cap = maxSeconds || Infinity; const seconds = Math.min(decoded.duration, cap);
  const off = new OAC(1, Math.max(1, Math.ceil(seconds * 16000)), 16000);
  const srcNode = off.createBufferSource(); srcNode.buffer = decoded; srcNode.connect(off.destination); srcNode.start(0);
  const rendered = await off.startRendering();
  const data = rendered.getChannelData(0);
  let peak = 0; for (let i = 0; i < data.length; i += 7) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
  if (peak < 0.003) return null;                                    // silence
  return { blob: encodeWav(data, 16000), seconds, trimmed: decoded.duration > cap };
}

// ───────────── the attachment list ─────────────
/**
 * createAttachments({ getChatId, onChange }) → { el, pick(kind), add(files), ids(), items(), busy(), clear(), restore(metas), destroy() }
 * `el` is the tray that sits inside the composer card; it hides itself when empty.
 */
export function createAttachments({ onChange } = {}) {
  const el = h('div', { class: 'attach-tray', hidden: true, role: 'list' });
  /** @type {Array<any>} */ let list = [];
  let alive = true; let running = 0; const queue = [];
  const fade = () => { el.classList.toggle('fl', el.scrollLeft > 4); el.classList.toggle('fr', el.scrollLeft + el.clientWidth < el.scrollWidth - 4); };
  el.addEventListener('scroll', fade, { passive: true });
  const notify = () => { if (!alive) return; el.hidden = list.length === 0; requestAnimationFrame(fade); onChange?.(); };

  const schedule = (fn) => new Promise((res) => { queue.push(() => fn().finally(res)); pump(); });
  const pump = () => { while (running < 2 && queue.length) { running++; queue.shift()().finally(() => { running--; pump(); }); } };

  // ── tiles ──
  const sigOf = (e) => `${e.status}|${e.thumb || ''}|${e.kind}|${e.error || ''}`;
  function build(e) {
    const x = iconButton('x', { cls: 'at-x', size: 14, title: t('attach.remove'), onclick: (ev) => { ev.stopPropagation(); remove(e); } });
    const retry = h('button', { type: 'button', class: 'at-retry', title: t('attach.retry'), 'aria-label': t('attach.retry'), onclick: (ev) => { ev.stopPropagation(); start(e); } }, icon('refresh', { size: 16 }));
    const bar = h('i', { class: 'at-bar' });
    const media = e.thumb && (e.kind === 'image' || e.kind === 'video');
    const body = media
      ? [h('img', { class: 'at-img', src: e.thumb, alt: '', draggable: 'false', onerror: () => { if (e.ownThumb) URL.revokeObjectURL(e.thumb); e.thumb = null; e.ownThumb = false; paint(e); } }),
        e.kind === 'video' && h('span', { class: 'at-badge' }, icon('play', { size: 11 }), e.dur ? mmss(e.dur) : ''),
        h('span', { class: 'at-veil' }, e.status === 'error' ? retry : e.status === 'busy' ? h('span', { class: 'spinner' }) : null)]
      : [h('span', { class: 'at-ico' }, e.status === 'busy' ? h('span', { class: 'spinner' }) : icon(e.status === 'error' ? 'alert' : fileIcon(e.kind === 'file' ? e.mime : e.kind, e.name), { size: 20 })),
        h('span', { class: 'at-txt' }, h('b', { title: e.name }, e.name), h('small', { class: 'at-sub' })),
        e.status === 'error' && retry];
    e.tile.className = `at-tile ${media ? 'media' : 'doc'}`;
    e.tile.replaceChildren(...[...body, x, bar].filter(Boolean));
    e.sig = sigOf(e);
  }
  function paint(e) {
    if (!e.tile) return;
    if (e.sig !== sigOf(e)) build(e);
    e.tile.dataset.state = e.status; e.tile.dataset.kind = e.kind;
    e.tile.style.setProperty('--p', String(Math.max(0, Math.min(1, e.p || 0))));
    const sub = e.tile.querySelector('.at-sub');
    if (sub) {
      sub.textContent = e.status === 'error' ? e.error
        : e.status === 'busy' ? (e.phase === 'upload' ? `${t('attach.uploading')} ${Math.round((e.p || 0) * 100)}%` : (e.label || t('attach.preparing')))
          : [fmtBytes(e.size), e.kind === 'video' && e.dur ? mmss(e.dur) : ''].filter(Boolean).join(' · ');
      sub.classList.toggle('err', e.status === 'error');
    }
    e.tile.title = e.status === 'error' ? `${e.name} — ${e.error}` : e.name;
  }
  function addTile(e) {
    e.tile = h('div', { class: 'at-tile', role: 'listitem' }); build(e); paint(e); el.append(e.tile);
    el.scrollTo?.({ left: el.scrollWidth, behavior: 'smooth' });
  }

  // ── pipeline ──
  function cleanupParts(parts) { for (const p of parts || []) if (p?.id) api.del(`/api/files/${p.id}`, undefined, { silent401: true }).catch(() => {}); }
  async function start(e) {
    e.status = 'busy'; e.error = ''; e.p = 0; e.phase = 'prepare'; e.label = t('attach.preparing'); e.parts = [];
    e.ctl = new AbortController(); const { signal } = e.ctl;
    paint(e); notify();
    await schedule(async () => {
      if (signal.aborted) return;
      try {
        if (e.kind === 'image') await runImage(e, signal);
        else if (e.kind === 'video') await runVideo(e, signal);
        else if (e.kind === 'audio') await runAudio(e, signal);
        else await runFile(e, signal);
        if (signal.aborted) { cleanupParts(e.parts); return; }
        e.status = 'done'; e.p = 1; e.phase = '';
      } catch (err) {
        if (signal.aborted || err?.name === 'AbortError' || err?.code === 'aborted') return;
        e.status = 'error'; e.error = err.local || errorText(err); e.phase = '';
      }
      paint(e); notify();
    });
  }
  async function uploadAll(e, jobs, signal) {
    e.phase = 'upload'; e.p = 0; paint(e);
    const total = jobs.reduce((s, j) => s + j.blob.size, 0) || 1; const sent = new Array(jobs.length).fill(0); const out = new Array(jobs.length);
    const bump = () => { e.p = sent.reduce((a, b) => a + b, 0) / total; paint(e); };
    try {
      await pool(jobs, 3, async (j, i) => {
        const qs = new URLSearchParams({ name: j.name, mime: j.mime, ...(j.query || {}) });
        const r = await upload(`/api/files?${qs}`, j.blob, { signal, onProgress: (f) => { sent[i] = f * j.blob.size; bump(); } });
        sent[i] = j.blob.size; out[i] = r.file; bump();
      });
    } catch (err) { cleanupParts(out); throw err; }
    e.parts = out;
  }
  async function runFile(e, signal) {
    if (!e.file.size) throw localError(t('attach.empty_file', { name: e.name }));
    if (e.file.size > maxBytes()) throw localError(t('attach.too_large', { name: e.name, mb: S.features.maxUploadMb || 25 }), 'too_large');
    await uploadAll(e, [{ blob: e.file, name: e.name, mime: mimeOf(e.file) }], signal);
  }
  async function runImage(e, signal) {
    const img = await prepareImage(e.file);
    if (signal.aborted) return;
    if (img.blob.size > maxBytes()) throw localError(t('attach.too_large', { name: e.name, mb: S.features.maxUploadMb || 25 }), 'too_large');
    await uploadAll(e, [{ blob: img.blob, name: img.name, mime: img.mime }], signal);
  }
  async function runAudio(e, signal) {
    let blob = e.file; let name = e.name; let mime = mimeOf(e.file);
    if (blob.size > maxBytes()) {
      e.label = t('attach.audio_track'); paint(e);
      const cap = Math.floor((maxBytes() - 4096) / 32000);
      const w = await extractWav(e.file, { maxSeconds: cap });
      if (!w) throw localError(t('attach.too_large', { name: e.name, mb: S.features.maxUploadMb || 25 }), 'too_large');
      blob = w.blob; name = `${baseOf(e.name)}.wav`; mime = 'audio/wav';
      if (w.trimmed) toast(t('attach.audio_trimmed', { min: Math.floor(cap / 60) }));
    }
    if (signal.aborted) return;
    await uploadAll(e, [{ blob, name, mime, query: { transcribe: 1 } }], signal);
  }
  async function runVideo(e, signal) {
    const gid = e.gid || (e.gid = uid());
    const vid = await openVideo(e.file);
    let frames;
    try {
      e.dur = vid.dur; e.label = t('attach.reading_video', { n: 0, total: '…' }); paint(e);
      frames = await sampleFrames(vid, { signal, onStep: (i, n) => { e.p = i / n; e.label = t('attach.reading_video', { n: i, total: n }); paint(e); } });
    } finally { vid.dispose(); }
    if (signal.aborted) return;
    if (!frames.length) throw localError(t('attach.video_unreadable'), 'video_unreadable');
    if (!e.thumb) { e.thumb = URL.createObjectURL(frames[0].blob); e.ownThumb = true; }
    e.label = t('attach.audio_track'); e.p = 0.98; paint(e);
    const cap = Math.floor((maxBytes() - 4096) / 32000);
    const wav = await extractWav(e.file, { maxSeconds: cap }).catch(() => null);
    if (wav?.trimmed) toast(t('attach.audio_trimmed', { min: Math.floor(cap / 60) }));
    if (signal.aborted) return;
    const base = baseOf(e.name);
    const jobs = frames.map((f) => ({ blob: f.blob, name: `${base}-${mmss(f.at).replace(':', 'm')}s.jpg`, mime: 'image/jpeg', query: { group: gid, at: f.at.toFixed(2), label: e.name } }));
    if (wav) jobs.push({ blob: wav.blob, name: `${base}-sound.wav`, mime: 'audio/wav', query: { group: gid, label: e.name, transcribe: 1 } });
    if (e.file.size <= maxBytes()) jobs.push({ blob: e.file, name: e.name, mime: mimeOf(e.file), query: { group: gid } });
    await uploadAll(e, jobs, signal);
  }

  // ── public API ──
  function add(fileList) {
    const files = [...(fileList || [])].filter((f) => f && typeof f.size === 'number');
    if (!files.length) return;
    let added = 0;
    for (const file of files) {
      if (list.length >= MAX_FILES) { toast(t('attach.too_many', { n: MAX_FILES }), { type: 'error' }); break; }
      const kind = kindOf(file);
      const e = { key: uid(), file, name: file.name || 'file', size: file.size, mime: mimeOf(file), kind, status: 'busy', p: 0, parts: [], thumb: kind === 'image' ? URL.createObjectURL(file) : null, ownThumb: kind === 'image' };
      list.push(e); addTile(e); start(e); added++;
    }
    if (added) notify();
  }
  function release(e) { if (e.ownThumb && e.thumb) URL.revokeObjectURL(e.thumb); e.ownThumb = false; }
  function remove(e) {
    const i = list.indexOf(e); if (i < 0) return;
    list.splice(i, 1);
    e.ctl?.abort();
    if (e.status === 'done' && !e.keep) cleanupParts(e.parts);
    release(e);
    const tile = e.tile; tile.classList.add('leaving');
    setTimeout(() => tile.remove(), 200);
    notify();
  }
  function pick(kind = 'any') {
    const input = h('input', { type: 'file', multiple: true, hidden: true, accept: kind === 'image' ? 'image/*,video/*' : kind === 'camera' ? 'image/*' : '' });
    if (kind === 'camera') input.setAttribute('capture', 'environment');
    input.addEventListener('change', () => { add(input.files); input.remove(); }, { once: true });
    input.addEventListener('cancel', () => input.remove(), { once: true });
    document.body.append(input); input.click();
  }
  return {
    el, pick, add,
    ids: () => list.filter((e) => e.status === 'done').flatMap((e) => e.parts.map((p) => p.id)),
    items: () => list.map((e) => ({ name: e.name, size: e.size, kind: e.kind, status: e.status, parts: e.parts })),
    busy: () => list.some((e) => e.status === 'busy'),
    clear() {                                                        // after sending: the files now belong to the message
      for (const e of list) { e.ctl?.abort(); release(e); e.tile?.remove(); }
      list = []; notify();
    },
    restore(metas = []) {
      const groups = new Map();
      for (const m of metas) { const k = m.group || m.id; (groups.get(k) || groups.set(k, []).get(k)).push(m); }
      for (const parts of groups.values()) {
        const main = parts.find((p) => p.kind === 'video') || parts.find((p) => !p.group) || parts[0];
        const frame = parts.filter((p) => p.kind === 'image').sort((a, b) => (a.at ?? 0) - (b.at ?? 0))[0];
        const thumbMeta = main.kind === 'image' ? main : frame;
        const e = { key: uid(), name: main.name, size: parts.reduce((s, p) => s + (p.size || 0), 0), mime: main.mime, kind: main.group ? 'video' : (main.kind === 'image' ? 'image' : main.kind === 'audio' ? 'audio' : 'file'), status: 'done', p: 1, parts, thumb: thumbMeta ? fileUrl(thumbMeta) : null, keep: true };
        list.push(e); addTile(e);
      }
      notify();
    },
    destroy() { alive = false; for (const e of list) { e.ctl?.abort(); release(e); } list = []; el.remove(); }
  };
}

// ───────────── drag & drop, paste ─────────────
export function installDropZone(target, att) {
  if (!target || !att) return () => {};
  if (getComputedStyle(target).position === 'static') target.style.position = 'relative';
  const label = h('b', null, t('attach.drop'));
  const veil = h('div', { class: 'drop-veil', 'aria-hidden': 'true' }, h('div', { class: 'drop-card' }, icon('upload', { size: 26 }), label));
  target.append(veil);
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const enter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; target.classList.add('dropping'); };
  const over = (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; };
  const leave = (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; target.classList.remove('dropping'); } };
  const drop = (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; target.classList.remove('dropping'); att.add(e.dataTransfer.files); };
  const paste = (e) => {
    const fs = [...(e.clipboardData?.files || [])];
    if (!fs.length) return;
    e.preventDefault();
    att.add(fs.map((f) => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now().toString(36)}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`, { type: f.type }))));
  };
  target.addEventListener('dragenter', enter); target.addEventListener('dragover', over); target.addEventListener('dragleave', leave); target.addEventListener('drop', drop); target.addEventListener('paste', paste);
  const offLang = onLang(() => { label.textContent = t('attach.drop'); });
  return () => {
    target.removeEventListener('dragenter', enter); target.removeEventListener('dragover', over); target.removeEventListener('dragleave', leave); target.removeEventListener('drop', drop); target.removeEventListener('paste', paste);
    offLang?.(); veil.remove();
  };
}

// ───────────── chips inside a sent message ─────────────
const groupsOf = (metas) => {
  const loose = []; const groups = new Map();
  for (const m of metas || []) { if (m.group) (groups.get(m.group) || groups.set(m.group, []).get(m.group)).push(m); else loose.push(m); }
  return { loose, groups };
};
const kindLabel = (m) => (extOf(m.name) || m.kind || '').toUpperCase().slice(0, 5);

/** Thumbnails for images, one chip per video / file. Frames and sound tracks that belong to a video are hidden. */
export function attachmentChips(metas = [], { chatId } = {}) {
  const { loose, groups } = groupsOf(metas);
  const wrap = h('div', { class: 'msg-atts' });
  const images = loose.filter((m) => m.kind === 'image');
  const single = images.length === 1 && loose.length === 1 && !groups.size;
  for (const m of loose) {
    if (m.kind === 'image') {
      wrap.append(h('button', { type: 'button', class: `ma-img${single ? ' single' : ''}`, title: m.name, 'aria-label': m.name, onclick: () => openFilePreview(m, { chatId, siblings: images, index: images.indexOf(m) }) },
        h('img', { src: fileUrl(m), alt: m.name, loading: 'lazy', draggable: 'false', onerror: (ev) => ev.target.replaceWith(icon('image', { size: 22 })) })));
    } else {
      const sub = [kindLabel(m), fmtBytes(m.size), m.pages > 1 ? t('attach.pages', { n: m.pages }) : ''].filter(Boolean).join(' · ');
      wrap.append(h('button', { type: 'button', class: 'ma-file', title: m.name, onclick: () => openFilePreview(m, { chatId }) },
        h('span', { class: 'ma-ico' }, icon(fileIcon(m.kind === 'binary' ? m.mime : m.kind, m.name), { size: 20 })),
        h('span', { class: 'ma-txt' }, h('b', null, m.name), h('small', null, sub))));
    }
  }
  for (const parts of groups.values()) {
    const frames = parts.filter((p) => p.kind === 'image').sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const video = parts.find((p) => p.kind === 'video');
    const sound = parts.find((p) => p.kind === 'audio');
    const poster = frames[0];
    if (!poster && !video) continue;
    const title = video?.name || sound?.name?.replace(/-sound\.wav$/, '') || poster.name;
    const open = () => (video ? openFilePreview(video, { chatId, frames, sound }) : openFilePreview(frames[0], { chatId, siblings: frames, index: 0 }));
    wrap.append(h('button', { type: 'button', class: 'ma-img video', title, 'aria-label': title, onclick: open },
      poster && h('img', { src: fileUrl(poster), alt: '', loading: 'lazy', draggable: 'false' }),
      h('span', { class: 'ma-play' }, icon('play', { size: 18 })),
      h('span', { class: 'at-badge' }, icon('video', { size: 11 }), frames.length ? t('attach.frames', { n: frames.length }) : t('attach.video'))));
  }
  return wrap;
}

// ───────────── viewer ─────────────
let openViewer = null;
/**
 * openFilePreview(meta, { chatId, siblings, index, frames, sound }) — full-screen viewer.
 * Images get zoom and ←/→ through `siblings`; video/audio play; PDFs show in the browser's reader (with a fallback);
 * text, code, tables and office documents show the text the model was given.
 */
export function openFilePreview(meta, { siblings, index, frames, sound } = {}) {
  openViewer?.close();
  const gallery = siblings && siblings.length > 1 ? siblings : null;
  let i = gallery ? Math.max(0, index ?? gallery.indexOf(meta)) : 0;
  const prevFocus = document.activeElement;
  const title = h('div', { class: 'fv-title' });
  const stage = h('div', { class: 'fv-stage' });
  const caption = h('div', { class: 'fv-cap' });
  const dl = iconButton('download', { cls: 'fv-btn', title: t('attach.download') });
  const ext = h('a', { class: 'icon-btn fv-btn', target: '_blank', rel: 'noopener', title: t('attach.open_new'), 'aria-label': t('attach.open_new') }, icon('external-link', { size: 20 }));
  const closeBtn = iconButton('x', { cls: 'fv-btn', title: t('attach.close'), onclick: () => close() });
  const prev = gallery && iconButton('chevron-down', { cls: 'fv-nav prev', title: t('attach.prev'), onclick: () => go(-1) });
  const next = gallery && iconButton('chevron-down', { cls: 'fv-nav next', title: t('attach.next'), onclick: () => go(1) });
  const root = h('div', { class: 'fv', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'fv-top' }, title, h('span', { class: 'grow' }), dl, ext, closeBtn), stage, prev, next, caption);
  let token = 0;

  const current = () => (gallery ? gallery[i] : meta);
  function go(d) { i = (i + d + gallery.length) % gallery.length; show(); }
  function note(text, cls = '') { return h('div', { class: `fv-note ${cls}` }, text); }
  async function show() {
    const m = current(); const my = ++token;
    title.replaceChildren(h('b', null, m.name), h('small', null, [kindLabel(m), fmtBytes(m.size), m.pages > 1 ? t('attach.pages', { n: m.pages }) : ''].filter(Boolean).join(' · ')));
    dl.onclick = () => saveAs(urls.file(m.id, { download: 1 }), m.name);
    ext.href = fileUrl(m);
    caption.textContent = gallery ? `${i + 1} / ${gallery.length}${m.label ? ` · ${m.label}` : ''}` : (m.label || '');
    caption.hidden = !caption.textContent;
    stage.replaceChildren(note(t('attach.loading'), 'loading')); stage.scrollTo?.(0, 0);
    const set = (...kids) => { if (my === token) stage.replaceChildren(...kids.filter(Boolean)); };
    try {
      if (m.kind === 'image') {
        const img = h('img', { class: 'fv-img', src: fileUrl(m), alt: m.name, draggable: 'false' });
        img.addEventListener('click', () => stage.classList.toggle('zoom'));
        await img.decode().catch(() => {});
        stage.classList.remove('zoom'); set(img);
      } else if (m.kind === 'video') {
        const v = h('video', { class: 'fv-media', src: fileUrl(m), controls: true, playsinline: true, preload: 'metadata' });
        const list = frames?.length ? h('div', { class: 'fv-frames' }, frames.map((f) => h('button', { type: 'button', title: mmss(f.at), onclick: () => { v.currentTime = f.at || 0; v.play().catch(() => {}); } }, h('img', { src: fileUrl(f), alt: '', loading: 'lazy' }), h('small', null, mmss(f.at))))) : null;
        stage.classList.remove('zoom'); set(v, list, sound?.transcript ? await transcriptBox(sound) : null);
      } else if (m.kind === 'audio') {
        const a = h('audio', { class: 'fv-audio', src: fileUrl(m), controls: true, preload: 'metadata' });
        set(h('div', { class: 'fv-audio-card' }, h('span', { class: 'ma-ico big' }, icon('music', { size: 30 })), a), m.transcript ? await transcriptBox(m) : note(t('attach.no_transcript')));
      } else if (m.kind === 'pdf' || /pdf/.test(m.mime || '')) {
        const frame = h('iframe', { class: 'fv-pdf', src: fileUrl(m), title: m.name });
        const mode = h('div', { class: 'segmented fv-mode' }); let textBox = null;
        const bSrc = h('button', { type: 'button', 'aria-pressed': 'true', onclick: () => flip(false) }, t('attach.view_original'));
        const bTxt = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => flip(true) }, t('attach.view_text'));
        mode.append(bSrc, bTxt);
        const flip = async (txt) => {
          bSrc.setAttribute('aria-pressed', String(!txt)); bTxt.setAttribute('aria-pressed', String(txt));
          if (!txt) return set(mode, frame, note(t('attach.pdf_hint'), 'hint'));
          textBox ||= await textView(m); set(mode, textBox);
        };
        set(mode, frame, note(t('attach.pdf_hint'), 'hint'));
      } else if (['text', 'code', 'table', 'document'].includes(m.kind) || /^text\//.test(m.mime || '')) {
        set(await textView(m));
      } else set(h('div', { class: 'fv-other' }, h('span', { class: 'ma-ico big' }, icon(fileIcon(m.kind, m.name), { size: 30 })), h('b', null, m.name), h('small', null, [m.mime, fmtBytes(m.size)].filter(Boolean).join(' · ')), note(t('attach.no_preview'))));
    } catch { set(note(t('attach.failed'), 'err')); }
  }
  async function textView(m) {
    const r = await api.get(urls.fileText(m.id));
    const lang = normLang(m.kind === 'code' ? langOf(m.name) : extOf(m.name));
    const code = h('code'); if (canHighlight(lang) && r.text.length < 200000) code.innerHTML = highlight(r.text, lang); else code.textContent = r.text;
    return h('div', { class: 'fv-text' }, h('pre', null, code), r.truncated ? note(t('attach.truncated'), 'hint') : null);
  }
  async function transcriptBox(m) {
    try { const r = await api.get(urls.fileText(m.id)); return h('div', { class: 'fv-transcript' }, h('b', null, t('attach.transcript')), h('p', null, r.text || t('attach.no_transcript'))); }
    catch { return null; }
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (gallery && e.key === 'ArrowLeft') go(-1);
    else if (gallery && e.key === 'ArrowRight') go(1);
  }
  function close() {
    if (!root.isConnected) return;
    document.removeEventListener('keydown', onKey, true);
    root.classList.add('leaving');
    setTimeout(() => root.remove(), 160);
    document.documentElement.classList.remove('modal-open');
    try { prevFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    if (openViewer?.close === close) openViewer = null;
  }
  root.addEventListener('click', (e) => { if (e.target === root || e.target === stage) close(); });
  document.addEventListener('keydown', onKey, true);
  document.documentElement.classList.add('modal-open');
  document.body.append(root);
  closeBtn.focus({ preventScroll: true });
  show();
  openViewer = { close };
  return { close };
}
