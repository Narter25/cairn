// Voice: read-aloud, voice messages and the live conversation.
//   speak()            reads a reply aloud: sentence chunks → /api/tts with two chunks prefetched; the browser's own voice is the fallback
//   startVoiceMessage()  records inside the composer, shows a waveform, sends the clip to /api/asr and hands the text back
//   openLiveVoice()    full-screen hands-free conversation: voice-activity detection → /api/asr → the model → spoken reply, with barge-in
import { h, icon, iconButton, toast } from './ui.js';
import { t, register, getLang, errorText } from './i18n.js';
import { api, request, openRun } from './api.js';
import { S, emit, settings, setting, navigate, upsertChat, setQuota, runIdOf, modelLabel } from './state.js';
import { stripMarkers } from './markdown.js';
import { liveDisplay } from './shared/protocol.js';
import { runCommand } from './timers.js';
import { logo } from './logo.js';
import { encodeWav, resample, concat } from './audio.js';

register({
  en: {
    'voice.recording': 'Recording', 'voice.transcribing': 'Transcribing…', 'voice.cancel': 'Cancel', 'voice.finish': 'Finish recording',
    'voice.too_short': 'The recording was too short.', 'voice.nothing': 'Nothing was recognised. Try again.',
    'voice.mic_denied': 'Microphone access was blocked. Allow it for this site in the browser settings.', 'voice.mic_missing': 'No microphone was found.',
    'voice.mic_insecure': 'The microphone works only on HTTPS or on localhost.', 'voice.mic_unsupported': 'This browser cannot record audio.',
    'voice.title': 'Voice conversation', 'voice.connecting': 'Connecting…', 'voice.listening': 'Listening…', 'voice.recording_live': 'Go on, I am listening…', 'voice.transcribing_live': 'Got it…',
    'voice.thinking': 'Thinking…', 'voice.speaking': 'Speaking…', 'voice.muted': 'Microphone is off', 'voice.mute': 'Mute microphone', 'voice.unmute': 'Turn the microphone on',
    'voice.end': 'End conversation', 'voice.skip': 'Stop and listen', 'voice.see_chat': 'Done. The result is in the chat.', 'voice.you': 'You',
    'voice.sample': 'Hi! This is how I sound. I can read answers aloud and talk with you.', 'voice.limit': 'The limit for this model is used up.', 'voice.browser_voice': 'Speech service is unavailable, using the browser voice.'
  },
  ru: {
    'voice.recording': 'Запись', 'voice.transcribing': 'Расшифровка…', 'voice.cancel': 'Отмена', 'voice.finish': 'Закончить запись',
    'voice.too_short': 'Запись слишком короткая.', 'voice.nothing': 'Речь не распознана. Попробуйте ещё раз.',
    'voice.mic_denied': 'Доступ к микрофону заблокирован. Разрешите его для этого сайта в настройках браузера.', 'voice.mic_missing': 'Микрофон не найден.',
    'voice.mic_insecure': 'Микрофон работает только по HTTPS или на localhost.', 'voice.mic_unsupported': 'Этот браузер не умеет записывать звук.',
    'voice.title': 'Голосовой разговор', 'voice.connecting': 'Подключение…', 'voice.listening': 'Слушаю…', 'voice.recording_live': 'Продолжайте, я слушаю…', 'voice.transcribing_live': 'Понял…',
    'voice.thinking': 'Думаю…', 'voice.speaking': 'Говорю…', 'voice.muted': 'Микрофон выключен', 'voice.mute': 'Выключить микрофон', 'voice.unmute': 'Включить микрофон',
    'voice.end': 'Завершить разговор', 'voice.skip': 'Остановить и слушать', 'voice.see_chat': 'Готово. Результат — в чате.', 'voice.you': 'Вы',
    'voice.sample': 'Привет! Так звучит мой голос. Я могу читать ответы вслух и разговаривать с вами.', 'voice.limit': 'Лимит для этой модели исчерпан.', 'voice.browser_voice': 'Сервис речи недоступен, использую голос браузера.'
  }
});

const localError = (message) => Object.assign(new Error(message), { local: message });
const fmtClock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const guessLang = (text) => { const letters = (text.match(/[A-Za-zА-Яа-яЁё]/g) || []).length || 1; return (text.match(/[А-Яа-яЁё]/g) || []).length / letters > 0.3 ? 'ru' : 'en'; };

// ───────────── text → speakable chunks ─────────────
/** Markdown / markers / code → plain sentences for the voice. Code blocks are never read out. */
export function speechText(raw) {
  let s = stripMarkers(String(raw || ''));
  s = s.replace(/```[\s\S]*?(```|$)/g, ' ');                       // fenced code (also an unfinished one while streaming)
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, ' ');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/^\s*>\s?/gm, '').replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+[.)]\s+/gm, '');
  s = s.replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, '').replace(/\|/g, ', ');
  s = s.replace(/`([^`]+)`/g, '$1').replace(/(\w)_(\w)/g, '$1 $2').replace(/(\*\*|__|\*|_|~~)/g, '').replace(/<[^>]+>/g, ' ');
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '.\n').replace(/\n/g, ' ');
  return s.replace(/\s+([.,;:!?])/g, '$1').replace(/\.{2,}\s*/g, '. ').trim();
}

/** Sentence-aware chunks: a short first one (fast start), then bigger ones. */
export function chunkText(text, first = 150, max = 360) {
  const sentences = String(text).match(/[^\n]*?(?:[.!?…]+["'»”)\]]*(?=\s|$)|\n|$)\s*/g) || [];
  const out = []; let cur = '';
  const limit = () => (out.length === 0 ? first : max);
  for (let s of sentences) {
    s = s.replace(/\s+/g, ' ').trim(); if (!s) continue;
    while (s.length > max) {                                          // a very long sentence: cut at a comma or a space
      let cut = s.lastIndexOf(', ', max); if (cut < max * 0.4) cut = s.lastIndexOf(' ', max); if (cut < 1) cut = max;
      if (cur) { out.push(cur); cur = ''; }
      out.push(s.slice(0, cut + 1).trim()); s = s.slice(cut + 1).trim();
    }
    if (cur && cur.length + 1 + s.length > limit()) { out.push(cur); cur = s; } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** Streaming splitter: feed text as it arrives, get complete sentences back. */
class SentenceStream {
  constructor() { this.buf = ''; }
  push(s) { this.buf += s; return this.take(false); }
  flush() { return this.take(true); }
  take(all) {
    const out = [];
    for (;;) {
      const m = /[.!?…]+["'»”)\]]*(?=\s)|\n/.exec(this.buf);
      let cut = m ? m.index + m[0].length : -1;
      if (cut < 0 && this.buf.length > 240) cut = (this.buf.lastIndexOf(', ', 240) + 1) || this.buf.lastIndexOf(' ', 240);
      if (cut < 1) break;
      const piece = this.buf.slice(0, cut).trim(); this.buf = this.buf.slice(cut);
      if (piece) out.push(piece);
    }
    if (all) { const rest = this.buf.trim(); this.buf = ''; if (rest) out.push(rest); }
    return out;
  }
}

// ───────────── audio plumbing ─────────────
let audioEl = null; let unlocked = false; let outCtx = null; let outAnalyser = null;
function getAudio() {
  if (!audioEl) { audioEl = new Audio(); audioEl.preload = 'auto'; audioEl.setAttribute('playsinline', ''); }
  return audioEl;
}
/** Call from a click handler: phones only allow sound from an element that was started by a gesture. */
export function unlockAudio() {
  const a = getAudio();
  if (!unlocked) {
    unlocked = true;
    try { const u = URL.createObjectURL(encodeWav(new Float32Array(800), 16000)); a.src = u; a.play().catch(() => {}); setTimeout(() => URL.revokeObjectURL(u), 3000); } catch { /* ignore */ }
  }
  try { outCtx?.resume?.(); } catch { /* ignore */ }
}
/** Level meter on the speaker side (live mode only: once attached, the element's sound goes through the graph). */
function outputProbe() {
  if (outAnalyser) return outAnalyser;
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
  try {
    outCtx = new AC(); const src = outCtx.createMediaElementSource(getAudio());
    outAnalyser = outCtx.createAnalyser(); outAnalyser.fftSize = 512;
    src.connect(outAnalyser); outAnalyser.connect(outCtx.destination); outCtx.resume?.();
  } catch { outAnalyser = null; }
  return outAnalyser;
}
const readLevel = (an, buf) => { an.getByteTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; s += v * v; } return Math.sqrt(s / buf.length); };

async function ttsUrl(text, { voiceId, speed, signal }) {
  const res = await request('POST', '/api/tts', { body: { text, ...(voiceId ? { voiceId } : {}), speed }, raw: true, signal, headers: { Accept: 'audio/*' } });
  const blob = await res.blob();
  if (!blob.size) throw new Error('empty audio');
  return URL.createObjectURL(blob);
}
function browserVoice(lang) {
  const all = (typeof speechSynthesis !== 'undefined' && speechSynthesis.getVoices()) || [];
  const mine = all.filter((v) => v.lang?.toLowerCase().startsWith(lang));
  return mine.find((v) => /google|natural|enhanced|premium/i.test(v.name)) || mine.find((v) => v.localService) || mine[0] || null;
}

/** Plays queued chunks one after another. enqueue() while it runs, finish() when no more text is coming, stop() any time. */
class Speaker {
  constructor({ lang, voiceId, speed, onPlaying } = {}) {
    this.chunks = []; this.finished = false; this.stopped = false; this.waiters = []; this.fetches = new Map(); this.ctl = new AbortController();
    this.lang = lang || null; this.voiceId = voiceId === undefined ? settings().voiceId : voiceId; this.speed = speed || settings().voiceSpeed || 1;
    this.fallback = S.features?.tts === false; this.errors = 0; this.told = false; this.onPlaying = onPlaying; this.playing = false; this.cancelPlay = null;
    this.done = this.run().catch(() => {});
  }
  enqueue(text) { if (this.stopped || this.finished || !text) return; this.chunks.push(text); this.wake(); }
  finish() { this.finished = true; this.wake(); }
  stop() {
    if (this.stopped) return;
    this.stopped = true; this.ctl.abort();
    try { getAudio().pause(); } catch { /* ignore */ }
    try { speechSynthesis?.cancel(); } catch { /* ignore */ }
    this.cancelPlay?.(); this.wake();
  }
  wake() { const w = this.waiters; this.waiters = []; for (const f of w) f(); }
  idle() { return new Promise((r) => this.waiters.push(r)); }
  prefetch(i) {
    if (this.fallback || i >= this.chunks.length || this.fetches.has(i)) return;
    this.fetches.set(i, ttsUrl(this.chunks[i], { voiceId: this.voiceId, speed: this.speed, signal: this.ctl.signal }).catch((e) => { this.failed(e); return null; }));
  }
  failed(e) {
    if (e?.name === 'AbortError' || this.stopped) return;
    this.errors++;
    if (e?.code === 'tts_unavailable' || e?.code === 'unauthorized' || this.errors >= 2) this.fallback = true;
    if (!this.told && 'speechSynthesis' in window) { this.told = true; if (e?.code !== 'tts_unavailable') toast(t('voice.browser_voice')); }
  }
  async run() {
    let i = 0;
    try {
      for (;;) {
        while (i >= this.chunks.length && !this.finished && !this.stopped) await this.idle();
        if (this.stopped || i >= this.chunks.length) break;
        this.prefetch(i); this.prefetch(i + 1); this.prefetch(i + 2);
        const url = this.fallback ? null : await this.fetches.get(i);
        if (this.stopped) { if (url) URL.revokeObjectURL(url); break; }
        if (!this.playing) { this.playing = true; this.onPlaying?.(); }
        if (url) await this.playUrl(url); else await this.playBrowser(this.chunks[i]);
        this.fetches.delete(i); i++;
      }
    } finally {
      for (const p of this.fetches.values()) p.then((u) => u && URL.revokeObjectURL(u));
      this.fetches.clear();
    }
  }
  playUrl(url) {
    return new Promise((resolve) => {
      const a = getAudio();
      const done = () => { a.onended = a.onerror = null; this.cancelPlay = null; URL.revokeObjectURL(url); resolve(); };
      this.cancelPlay = done; a.onended = done; a.onerror = done;
      a.src = url;
      a.play().catch(done);
    });
  }
  playBrowser(text) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      const lang = this.lang || guessLang(text); u.lang = lang === 'ru' ? 'ru-RU' : 'en-US';
      const v = browserVoice(lang); if (v) u.voice = v;
      u.rate = Math.min(2, Math.max(0.5, this.speed || 1));
      let started = false; let guard = 0; let hard = 0;
      const done = () => { clearTimeout(guard); clearTimeout(hard); this.cancelPlay = null; resolve(); };
      const est = Math.max(1200, (text.length * 95) / (this.speed || 1));
      guard = setTimeout(() => { if (!started) done(); }, 1800);       // the engine never started (no voices installed)
      u.onstart = () => { started = true; clearTimeout(guard); hard = setTimeout(done, est * 2 + 5000); };
      this.cancelPlay = done; u.onend = u.onerror = done;
      speechSynthesis.speak(u);
    });
  }
}

// ───────────── read aloud ─────────────
let active = null;                                                    // { id, speaker, onState }
export const speakingId = () => active?.id || null;
export function stopSpeaking() {
  if (!active) return;
  const a = active; active = null;
  a.speaker.stop(); emit('voice:speaking', { id: null }); a.onState?.('stopped');
}
/** speak({ id, text, lang?, voiceId?, speed? }, { onState }) — a second call with the same id stops it. Never rejects. */
export async function speak({ id, text, lang, voiceId, speed } = {}, { onState } = {}) {
  unlockAudio();
  if (active && active.id === id) { stopSpeaking(); return; }
  stopSpeaking();
  const chunks = chunkText(speechText(text));
  if (!chunks.length) return;
  const speaker = new Speaker({ lang, voiceId, speed, onPlaying: () => { if (active?.speaker === speaker) onState?.('playing'); } });
  active = { id, speaker, onState };
  emit('voice:speaking', { id }); onState?.('loading');
  for (const c of chunks) speaker.enqueue(c);
  speaker.finish();
  await speaker.done;
  if (active?.speaker === speaker) { active = null; emit('voice:speaking', { id: null }); onState?.('stopped'); }
}

// ───────────── microphone ─────────────
async function getMic() {
  if (!navigator.mediaDevices?.getUserMedia) throw localError(window.isSecureContext ? t('voice.mic_unsupported') : t('voice.mic_insecure'));
  try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); } catch (e) {
    const n = e?.name;
    throw localError(n === 'NotAllowedError' || n === 'SecurityError' ? t('voice.mic_denied') : n === 'NotFoundError' || n === 'OverconstrainedError' ? t('voice.mic_missing') : t('voice.mic_unsupported'));
  }
}
const pickMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || '';

// ───────────── voice message (inside the composer) ─────────────
/**
 * startVoiceMessage({ host, onText(text, { auto }), onClose }) → { stop(), cancel() }
 * Replaces the content of `host` with a recorder: ✕  ● 0:07  ~~waveform~~  ✓. ✓ sends the clip for transcription.
 */
export function startVoiceMessage({ host, onText, onClose } = {}) {
  let stream = null; let rec = null; let actx = null; let analyser = null; let raf = 0; let tick = 0; let t0 = 0;
  let state = 'starting'; let finished = false; let cancelled = false; const chunks = []; const ctl = new AbortController(); const hist = [];
  const time = h('span', { class: 'vm-time' }, '0:00');
  const canvas = h('canvas', { class: 'vm-wave' });
  const text = h('span', { class: 'vm-text' }, t('voice.transcribing'));
  const cancelBtn = iconButton('x', { cls: 'vm-cancel', title: t('voice.cancel'), onclick: () => cancel() });
  const doneBtn = h('button', { type: 'button', class: 'vm-done', title: t('voice.finish'), 'aria-label': t('voice.finish'), onclick: () => stop() }, icon('check', { size: 20 }), h('span', { class: 'spinner' }));
  const root = h('div', { class: 'vm', dataset: { state }, role: 'group', 'aria-label': t('voice.recording') }, cancelBtn, h('span', { class: 'vm-dot' }), time, canvas, text, doneBtn);
  host?.replaceChildren(root);
  const setState = (s) => { state = s; root.dataset.state = s; };

  // waveform: the last ~3 s of loudness as rounded bars
  const g = canvas.getContext('2d'); let W = 0; let H = 0; let accent = '#e39a0b'; let lastPush = 0; let buf = null;
  const fit = () => { const r = canvas.getBoundingClientRect(); const dpr = Math.min(2, devicePixelRatio || 1); W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height)); canvas.width = W * dpr; canvas.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); accent = getComputedStyle(root).getPropertyValue('--accent').trim() || accent; };
  const draw = (now) => {
    raf = requestAnimationFrame(draw);
    if (state !== 'recording' || !analyser) return;
    if (!W) fit();
    if (now - lastPush > 55) {
      lastPush = now; analyser.getByteTimeDomainData(buf);
      let s = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; s += v * v; }
      hist.push(Math.min(1, Math.sqrt(s / buf.length) * 5)); if (hist.length > 300) hist.shift();
    }
    const step = 5; const n = Math.floor(W / step);
    g.clearRect(0, 0, W, H); g.fillStyle = accent;
    for (let i = 0; i < n; i++) {
      const v = hist[hist.length - n + i] ?? 0; const bh = Math.max(3, v * H * 0.95); const x = i * step;
      g.globalAlpha = 0.35 + 0.65 * (i / n); g.beginPath(); g.roundRect?.(x, (H - bh) / 2, 3, bh, 1.5); if (!g.roundRect) g.rect(x, (H - bh) / 2, 3, bh); g.fill();
    }
    g.globalAlpha = 1;
  };

  const release = () => {
    cancelAnimationFrame(raf); clearInterval(tick);
    try { stream?.getTracks().forEach((tr) => tr.stop()); } catch { /* ignore */ }
    try { actx?.close(); } catch { /* ignore */ }
    stream = null; actx = null; analyser = null;
  };
  const close = () => { if (finished) return; finished = true; release(); try { host?.replaceChildren(); } catch { /* ignore */ } onClose?.(); };

  function stop() {                                                    // ✓
    if (state !== 'recording' || !rec) return;
    setState('stopping'); try { rec.stop(); } catch { close(); }
  }
  function cancel() {                                                  // ✕
    cancelled = true; ctl.abort();
    if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch { close(); } } else close();
  }
  async function transcribe(blob, ms) {
    if (ms < 600 || blob.size < 1000) { toast(t('voice.too_short')); return close(); }
    setState('transcribing'); root.setAttribute('aria-busy', 'true');
    try {
      const r = await api.raw('POST', '/api/asr?lang='+encodeURIComponent(getLang()), blob, { signal: ctl.signal });
      const out = (r?.text || '').trim();
      if (!out) { toast(t('voice.nothing')); return close(); }
      const auto = setting('voiceAutoSend') !== false;
      finished = true; release(); host?.replaceChildren();          // the composer takes over from here
      onText?.(out, { auto }); onClose?.();
    } catch (e) {
      if (e?.name !== 'AbortError') toast(e?.local || errorText(e), { type: 'error' });
      close();
    }
  }

  (async () => {
    try {
      stream = await getMic();
      if (cancelled) return close();
      const mime = pickMime();
      rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined);
      const interim=setting('interimVoice')===true ? [5000,12000,22000] : [];
      let recognizing=false;
      rec.ondataavailable=async e=>{
        if (!e.data?.size) return;
        chunks.push(e.data);
        if (state!=='recording' || recognizing || !interim.length || performance.now()-t0<interim[0]) return;
        recognizing=true; interim.shift();
        try {
          const blob=new Blob(chunks,{type:rec.mimeType || mime || 'audio/webm'});
          const result=await api.raw('POST','/api/asr?lang='+encodeURIComponent(getLang()),blob,{signal:ctl.signal});
          if (state==='recording' && !finished && !cancelled && result?.text) {
            text.textContent=result.text; root.dataset.interim='1';
          }
        } catch { /* some formats require the final media chunk */ }
        finally { recognizing=false; }
      };
      rec.onstop = () => {
        const ms = performance.now() - t0; const type = rec.mimeType || mime || 'audio/webm';
        release();
        if (cancelled) return close();
        transcribe(new Blob(chunks, { type }), ms);
      };
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { actx = new AC(); const src = actx.createMediaStreamSource(stream); analyser = actx.createAnalyser(); analyser.fftSize = 512; buf = new Uint8Array(analyser.fftSize); src.connect(analyser); }
      rec.start(250); t0 = performance.now(); setState('recording');
      tick = setInterval(() => { const ms = performance.now() - t0; time.textContent = fmtClock(ms); if (ms > 5 * 60_000) stop(); }, 250);
      raf = requestAnimationFrame(draw);
    } catch (e) { toast(e?.local || errorText(e), { type: 'error' }); close(); }
  })();

  return { stop, cancel };
}

// ───────────── live conversation ─────────────
const RING_MS = 500;          // audio kept from before speech was noticed, so the first word is not clipped
const END_SILENCE = 1100;     // this much quiet ends an utterance
const MAX_UTTERANCE = 45_000;

/**
 * openLiveVoice({ chatId, model, effort, onClose }) → { close() }
 * chatId may be null (opened from the home screen): the chat is created with the first utterance and opened when the call ends.
 */
export function openLiveVoice({ chatId = null, model, effort, onClose } = {}) {
  unlockAudio(); const probe = outputProbe(); const probeBuf = probe ? new Uint8Array(probe.fftSize) : null;
  let cid = chatId; let created = false; let state = 'connecting'; let muted = false; let closed = false;
  let stream = null; let ctx = null; let srcNode = null; let node = null; let proc = null; let pcmOk = false;
  let ring = []; let collect = null; let voiced = 0; let silenceMs = 0; let speechMs = 0; let maxRms = 0; let floor = 0.008; let micLevel = 0; let outLevel = 0;
  let speaker = null; let runHandle = null; let runId = null; let asrCtl = null; let uiTimer = 0; let sending = 0;

  // ── UI ──
  const mark = logo({ size: 112, animated: true });
  const orb = h('div', { class: 'lv-orb' }, h('span', { class: 'lv-ring r1' }), h('span', { class: 'lv-ring r2' }), mark);
  const status = h('p', { class: 'lv-status', 'aria-live': 'polite' }, t('voice.connecting'));
  const you = h('p', { class: 'lv-you' });
  const ai = h('p', { class: 'lv-ai' });
  const muteBtn = h('button', { type: 'button', class: 'lv-btn', 'aria-pressed': 'false', onclick: () => toggleMute() }, icon('mic', { size: 24 }));
  const skipBtn = h('button', { type: 'button', class: 'lv-btn', onclick: () => skip() }, icon('stop', { size: 22 }));
  const endBtn = h('button', { type: 'button', class: 'lv-btn end', onclick: () => close() }, icon('x', { size: 28 }));
  const lab = (btn, text) => h('div', { class: 'lv-ctl' }, btn, h('span', null, text));
  const muteLab = h('span', null, t('voice.mute')); const skipLab = h('span', null, t('voice.skip')); const endLab = h('span', null, t('voice.end'));
  const root = h('div', { class: 'lv', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('voice.title'), dataset: { state } },
    h('div', { class: 'lv-top' }, h('span', { class: 'lv-title' }, t('voice.title')), model ? h('span', { class: 'lv-model' }, modelLabel(model)) : null, h('span', { class: 'grow' }),
      iconButton('chevron-down', { cls: 'lv-min', title: t('voice.end'), onclick: () => close() })),
    h('div', { class: 'lv-stage' }, orb, status, h('div', { class: 'lv-cap' }, you, ai)),
    h('div', { class: 'lv-bar' }, h('div', { class: 'lv-ctl' }, muteBtn, muteLab), h('div', { class: 'lv-ctl lv-skip' }, skipBtn, skipLab), h('div', { class: 'lv-ctl' }, endBtn, endLab)));

  const LABEL = { connecting: 'voice.connecting', listening: 'voice.listening', recording: 'voice.recording_live', transcribing: 'voice.transcribing_live', thinking: 'voice.thinking', speaking: 'voice.speaking' };
  function set(s) {
    if (closed || state === s) return;
    state = s; root.dataset.state = s;
    status.textContent = muted && (s === 'listening') ? t('voice.muted') : t(LABEL[s] || 'voice.listening');
    mark.setThinking?.(s === 'thinking' || s === 'transcribing' || s === 'connecting');
    mark.classList.toggle('calm', s !== 'thinking' && s !== 'transcribing' && s !== 'connecting');
  }
  function toggleMute() {
    muted = !muted;
    stream?.getAudioTracks().forEach((tr) => { tr.enabled = !muted; });
    muteBtn.setAttribute('aria-pressed', String(muted)); muteBtn.replaceChildren(icon(muted ? 'mic-off' : 'mic', { size: 24 }));
    muteLab.textContent = t(muted ? 'voice.unmute' : 'voice.mute'); root.classList.toggle('muted', muted);
    if (state === 'listening') status.textContent = muted ? t('voice.muted') : t('voice.listening');
    if (muted && state === 'recording') { collect = null; set('listening'); }
  }

  // ── capture: raw PCM → VAD ──
  const pushRing = (b) => { ring.push(b); const max = Math.ceil((RING_MS / 1000) * ctx.sampleRate / b.length); while (ring.length > max) ring.shift(); };
  function onPcm(block) {
    if (closed || !ctx) return;
    const n = block.length; let sum = 0; for (let i = 0; i < n; i++) sum += block[i] * block[i];
    const rms = Math.sqrt(sum / n); const dt = (n / ctx.sampleRate) * 1000;
    micLevel = micLevel * 0.6 + Math.min(1, rms * 7) * 0.4;
    const busyAssistant = state === 'speaking' || state === 'thinking';
    const thr = Math.max(0.018, floor * 3.2) * (busyAssistant ? 1.9 : 1);
    if (rms < thr) floor = Math.min(0.05, Math.max(0.003, floor * 0.97 + rms * 0.03));
    const deaf = muted || state === 'connecting' || state === 'transcribing';
    if (deaf) { pushRing(block); return; }
    const loud = rms > thr;
    if (state === 'recording') {
      collect.push(block);
      if (loud) { silenceMs = 0; speechMs += dt; if (rms > maxRms) maxRms = rms; } else silenceMs += dt;
      if (silenceMs >= END_SILENCE && speechMs >= 280) endUtterance();
      else if (speechMs + silenceMs > MAX_UTTERANCE) endUtterance();
      else if (speechMs < 280 && silenceMs > 900) { collect = null; set(speaker || runHandle ? 'thinking' : 'listening'); }   // a click or a cough
      return;
    }
    pushRing(block);
    voiced = loud ? voiced + dt : Math.max(0, voiced - dt * 0.5);
    if (voiced >= (busyAssistant ? 380 : 140)) beginUtterance(rms);
  }
  function beginUtterance(rms) {
    if (state === 'speaking' || state === 'thinking') interrupt();   // barge-in
    collect = ring.slice(); ring = []; silenceMs = 0; speechMs = voiced; maxRms = rms; voiced = 0;
    set('recording');
  }
  function endUtterance() {
    const blocks = collect; collect = null;
    if (!blocks?.length || maxRms < 0.02) { set('listening'); return; }
    set('transcribing'); transcribe(blocks);
  }
  async function transcribe(blocks) {
    let samples = resample(concat(blocks), ctx.sampleRate, 16000);
    const tail = Math.floor(16000 * 0.45); const lead = Math.floor(16000 * 1.1);   // drop most of the trailing quiet
    if (samples.length > tail + lead + 8000) samples = samples.subarray(0, samples.length - lead + tail);
    asrCtl = new AbortController(); let text = '';
    try {
      const r = await api.raw('POST', '/api/asr?lang='+encodeURIComponent(getLang()), encodeWav(samples, 16000), { signal: asrCtl.signal });
      text = (r?.text || '').trim();
    } catch (e) {
      if (closed || e?.name === 'AbortError') return;
      if (e?.code === 'too_short') { set('listening'); return; }
      toast(e?.local || errorText(e), { type: 'error' });
      if (e?.code === 'asr_unavailable') { close(); return; }
      set('listening'); return;
    }
    if (closed) return;
    if (text.replace(/[\s.,!?…-]/g, '').length < 2) { set('listening'); return; }
    you.textContent = `${t('voice.you')}: ${text}`; ai.textContent = '';
    const local = runCommand(text, { live: true });
    if (local !== null) { ai.textContent = local; set('listening'); return; }
    await sendText(text);
  }

  // ── the model ──
  async function sendText(text) {
    set('thinking');
    try {
      if (!cid) { const r = await api.post('/api/chats', { model, effort }); cid = r.chat.id; created = true; upsertChat(r.chat); }
      const body = { text, attachments: [], model, effort, voice: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, autoSearch: setting('autoSearch') !== false };
      let r = null;
      for (let attempt = 0; attempt < 6 && !closed; attempt++) {
        try { r = await api.post(`/api/chats/${cid}/messages`, body); break; } catch (e) {
          if (e?.code !== 'busy') throw e;
          const rid = runIdOf(cid) || runId; if (rid) api.post(`/api/runs/${rid}/stop`).catch(() => {});
          await new Promise((res) => setTimeout(res, 450));
        }
      }
      if (closed || !r) return;
      upsertChat(r.chat); setQuota(r.quota);
      follow(r.runId);
    } catch (e) {
      if (closed) return;
      toast(e?.code === 'limit' ? t('voice.limit') : (e?.local || errorText(e)), { type: 'error' });
      set('listening');
    }
  }
  function follow(rid) {
    runId = rid; const sents = new SentenceStream();
    let base = ''; let raw = ''; let projectMode = false; let spoken = 0; let said = false; let finalText = null; let sp = null;
    const say = (piece) => {
      if (!sp) {
        sp = new Speaker({ lang: guessLang(piece), onPlaying: () => { if (speaker === sp) set('speaking'); } }); speaker = sp; said = true;
        sp.done.then(() => { if (speaker === sp && !closed) { speaker = null; if (!runHandle) set('listening'); } });
      }
      sp.enqueue(piece);
    };
    const shown = () => (finalText != null ? finalText : liveDisplay(base, raw, { projectMode }));
    const feed = (final) => {
      const full = shown(); let upto = full.length;
      if (!final) { const m = [...full.matchAll(/[.!?…]+["'»”)\]]*(?=\s)|\n/g)].pop(); upto = m ? m.index + m[0].length : 0; }
      const plain = speechText(full.slice(0, upto));
      if (plain.length > spoken) { const add = plain.slice(spoken); spoken = plain.length; for (const piece of sents.push(add)) say(piece); }
      const tail = speechText(full); ai.textContent = tail.length > 360 ? `…${tail.slice(-360)}` : tail;
      ai.scrollTop = ai.scrollHeight;
      if (final) {
        for (const piece of sents.flush()) say(piece);
        if (!said && /⟦cairn\|/.test(full)) say(t('voice.see_chat'));
        sp?.finish();
        if (!sp) { speaker = null; runHandle = null; if (state === 'thinking') set('listening'); }
      }
    };
    runHandle = openRun(rid, {
      snapshot: (s) => { base = s.base || ''; raw = s.raw || ''; projectMode = !!s.projectMode; feed(false); },
      plan: (p) => { projectMode = !!p.projectMode; },
      pass: (p) => { base = p.base ?? base; raw = ''; feed(false); },
      text: (d) => { raw += d.d || ''; feed(false); },
      done: (d) => {
        runHandle = null; runId = null;
        if (d?.chat) upsertChat(d.chat); if (d?.quota) setQuota(d.quota);
        const m = d?.message;
        if (m?.status === 'error' && m.error) toast(errorText(m.error), { type: 'error' });
        finalText = m?.text ?? shown(); feed(true);
      },
      gone: () => { runHandle = null; runId = null; if (state === 'thinking') set('listening'); }
    });
  }
  function interrupt() {
    const s = speaker; speaker = null; s?.stop();
    runHandle?.close(); runHandle = null;
    if (runId) { api.post(`/api/runs/${runId}/stop`).catch(() => {}); runId = null; }
    ai.textContent = '';
  }
  function skip() { interrupt(); collect = null; set('listening'); }

  // ── lifecycle ──
  function updateUi() {
    if (closed) return;
    if (probe && state === 'speaking') outLevel = outLevel * 0.55 + Math.min(1, readLevel(probe, probeBuf) * 5) * 0.45; else outLevel *= 0.7;
    const lvl = state === 'speaking' ? outLevel : (state === 'listening' || state === 'recording') && !muted ? micLevel : 0;
    orb.style.setProperty('--lvl', lvl.toFixed(3));
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  function close() {
    if (closed) return; closed = true;
    clearInterval(uiTimer); asrCtl?.abort();
    speaker?.stop(); runHandle?.close();
    try { node?.disconnect(); proc?.disconnect(); srcNode?.disconnect(); } catch { /* ignore */ }
    try { stream?.getTracks().forEach((tr) => tr.stop()); } catch { /* ignore */ }
    try { ctx?.close(); } catch { /* ignore */ }
    document.removeEventListener('keydown', onKey, true);
    root.classList.add('leaving'); setTimeout(() => root.remove(), 260);
    emit('voice:speaking', { id: null });
    if (cid) { if (!chatId) navigate(`/c/${cid}`); else emit('chat:reload', { chatId: cid }); }
    onClose?.();
  }
  document.addEventListener('keydown', onKey, true);
  document.body.append(root);
  muteBtn.focus({ preventScroll: true });
  uiTimer = setInterval(updateUi, 50);

  (async () => {
    try {
      stream = await getMic(); if (closed) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC({ latencyHint: 'interactive' }); await ctx.resume();
      srcNode = ctx.createMediaStreamSource(stream);
      try {
        await ctx.audioWorklet.addModule('/js/pcm-worklet.js');
        node = new AudioWorkletNode(ctx, 'cairn-pcm', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
        node.port.onmessage = (e) => onPcm(e.data); srcNode.connect(node); pcmOk = true;
      } catch {
        proc = ctx.createScriptProcessor(2048, 1, 1);                // older browsers
        proc.onaudioprocess = (e) => onPcm(new Float32Array(e.inputBuffer.getChannelData(0)));
        const quiet = ctx.createGain(); quiet.gain.value = 0; srcNode.connect(proc); proc.connect(quiet); quiet.connect(ctx.destination); pcmOk = true;
      }
      if (pcmOk) set('listening');
    } catch (e) { if (!closed) { toast(e?.local || errorText(e), { type: 'error' }); close(); } }
  })();

  return { close };
}
