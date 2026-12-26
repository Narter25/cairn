// Network layer. Every request carries X-Cairn: 1 (the server's CSRF check); the session itself is an
// HttpOnly cookie the browser sends on its own, so no secret ever touches JavaScript.
import { t } from './i18n.js';

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;       // HTTP status; 0 = no connection
    this.code = code;           // machine-readable ("limit", "busy", "bad_credentials", "network", ...)
    this.extra = extra;         // extra fields of the error payload (resetsAt, retryAfter, model ...)
  }
}

let unauthorizedHandler = null;
/** main.js registers what happens when the session has expired (show the sign-in screen). */
export const onUnauthorized = (fn) => { unauthorizedHandler = fn; };

async function parseError(res) {
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  const e = data?.error || {};
  const { code, message, ...extra } = e;
  return new ApiError(res.status, code || `http_${res.status}`, message || res.statusText || 'Request failed', extra);
}

/**
 * request('POST', '/api/x', { body, signal, silent401, raw, headers, keepalive })
 *  - body: object → JSON; Blob/ArrayBuffer/typed array/string with explicit headers → sent as is
 *  - raw: true → resolves to the Response (for blobs, downloads); otherwise to parsed JSON (or null for 204)
 */
/** The answer to a call early.js has already started (see there), once; anything older than 15 s is forgotten. */
function takeEarly(method, url, signal) {
  if (method !== 'GET' || signal || !window.__cairnEarly) return null;
  const e = window.__cairnEarly[url];
  if (!e) return null;
  delete window.__cairnEarly[url];
  return Date.now() - e.at < 15_000 ? e.p : null;
}

export async function request(method, url, { body, signal, silent401 = false, raw = false, headers = {}, keepalive = false } = {}) {
  const h = { 'X-Cairn': '1', Accept: 'application/json', ...headers };
  let payload;
  if (body !== undefined && body !== null) {
    const binary = body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body) || typeof body === 'string';
    if (binary) payload = body;
    else { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  }
  let res;
  try {
    res = await (takeEarly(method, url, signal) || fetch(url, { method, headers: h, body: payload, signal, credentials: 'same-origin', keepalive }));
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', t('err.network'));
  }
  if (!res.ok) {
    const err = await parseError(res);
    if (res.status === 401 && !silent401 && unauthorizedHandler) { try { unauthorizedHandler(err); } catch (x) { console.error(x); } }
    throw err;
  }
  if (raw) return res;
  if (res.status === 204) return null;
  const type = res.headers.get('content-type') || '';
  return type.includes('json') ? res.json() : res.text();
}

export const api = {
  get: (url, o) => request('GET', url, o),
  post: (url, body, o) => request('POST', url, { ...o, body: body ?? {} }),
  put: (url, body, o) => request('PUT', url, { ...o, body: body ?? {} }),
  patch: (url, body, o) => request('PATCH', url, { ...o, body: body ?? {} }),
  del: (url, body, o) => request('DELETE', url, { ...o, body }),
  /** Raw body upload without progress (avatar, ASR audio). */
  raw: (method, url, blob, o = {}) => request(method, url, { ...o, body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream', ...(o.headers || {}) } })
};

/**
 * XHR upload with progress. upload('/api/files?name=a.png&mime=image/png', blob, { onProgress: (0..1) => {}, signal })
 * Resolves to the parsed JSON; rejects with ApiError (or an AbortError-like ApiError(0,'aborted')).
 */
export function upload(url, blob, { onProgress, signal, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('X-Cairn', '1');
    xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onerror = () => reject(new ApiError(0, 'network', t('err.network')));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Upload cancelled'));
    xhr.onload = () => {
      const data = xhr.response;
      if (xhr.status >= 200 && xhr.status < 300) { onProgress?.(1); return resolve(data); }
      const { code, message, ...extra } = data?.error || {};
      const err = new ApiError(xhr.status, code || `http_${xhr.status}`, message || 'Upload failed', extra);
      if (xhr.status === 401 && unauthorizedHandler) unauthorizedHandler(err);
      reject(err);
    };
    if (signal) {
      if (signal.aborted) return reject(new ApiError(0, 'aborted', 'Upload cancelled'));
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(blob);
  });
}

// ───────────── URL helpers (so views never hand-build paths) ─────────────
const q = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ''; };
export const urls = {
  file: (id, o = {}) => `/api/files/${id}${q(o)}`,                       // o: { download: 1 } | { as: 'img' }
  fileText: (id) => `/api/files/${id}/text`,
  avatar: (user) => `/api/me/avatar?v=${user?.avatarV || 0}`,
  projectFile: (chatId, path, o = {}) => `/api/chats/${chatId}/project/file${q({ path, ...o })}`,   // o: { v, raw: 1, download: 1 }
  projectZip: (chatId) => `/api/chats/${chatId}/project.zip`,
  export: (chatId) => `/api/chats/${chatId}/export`,
  shared: (token) => `/api/shared/${token}`,
  sharedFile: (token, path) => `/api/shared/${token}/file${q({ path })}`,
  chatPath: (id) => `/c/${id}`
};

// ───────────── Server-Sent Events ─────────────
/**
 * Attach to a run: openRun(runId, { snapshot, plan, phase, status, route, sources, reasoning, text, pass, done, gone, open })
 * Every handler receives the parsed payload. The stream closes itself after `done`.
 * `snapshot` arrives first on every (re)connection and carries everything produced so far, so a reconnect
 * simply replaces the local state. If the run no longer exists on the server (404), `gone()` is called once.
 * Returns { close() }.
 */
export function openRun(runId, handlers = {}) {
  let es = null; let closed = false; let finished = false; let retries = 0;
  const parse = (fn) => (ev) => { let d = null; try { d = JSON.parse(ev.data); } catch { return; } try { fn?.(d); } catch (e) { console.error('[sse handler]', e); } };
  const connect = () => {
    if (closed) return;
    es = new EventSource(`/api/runs/${runId}/events`);
    es.onopen = () => { retries = 0; handlers.open?.(); };
    for (const name of ['snapshot', 'plan', 'phase', 'status', 'route', 'sources', 'reasoning', 'text', 'pass']) es.addEventListener(name, parse(handlers[name]));
    es.addEventListener('done', parse((d) => { finished = true; close(); handlers.done?.(d); }));
    es.onerror = async () => {
      if (closed || finished) return;
      // EventSource retries by itself, but a 404/401 would loop forever: probe once to find out why it failed
      if (es.readyState === EventSource.CLOSED || ++retries >= 2) {
        es.close();
        try {                                     // read only the status line of a plain GET, then hang up
          const ctrl = new AbortController();
          const r = await fetch(`/api/runs/${runId}/events`, { credentials: 'same-origin', signal: ctrl.signal });
          ctrl.abort();
          if (r.status === 404 || r.status === 401 || r.status === 403) { closed = true; handlers.gone?.(r.status); return; }
        } catch { /* offline: try again below */ }
        if (retries > 40) { closed = true; handlers.gone?.(0); return; }
        setTimeout(connect, Math.min(8000, 700 * retries));
      }
    };
  };
  function close() { closed = true; try { es?.close(); } catch { /* ignore */ } }
  connect();
  return { close };
}

/**
 * The per-account live stream: sidebar changes, finished runs, quota counters.
 * userStream({ hello, chat, 'chat-deleted', run, quota, state }) → { close() }
 * `state('open'|'down')` reports the connection so the UI can show "reconnecting…" and refetch on recovery.
 */
export function userStream(handlers = {}) {
  let es = null; let closed = false; let wasDown = false;
  const parse = (fn) => (ev) => { let d = null; try { d = JSON.parse(ev.data); } catch { return; } try { fn?.(d); } catch (e) { console.error('[sse handler]', e); } };
  const connect = () => {
    if (closed) return;
    if (es && es.readyState!==EventSource.CLOSED) return;
    es = new EventSource('/api/stream');
    es.onopen = () => { handlers.state?.(wasDown ? 'reopened' : 'open'); wasDown = false; };
    for (const name of ['hello', 'chat', 'chat-deleted', 'run', 'quota', 'billing']) es.addEventListener(name, parse(handlers[name]));
    es.onerror = () => {
      handlers.state?.('down'); wasDown = true;
      if (es.readyState === EventSource.CLOSED) {
        es.close();
        request('GET', '/api/me').catch(() => {});          // a 401 here triggers the sign-in screen instead of a reconnect loop
        if (!closed) setTimeout(connect, 3000);
      }
    };
  };
  const resume=()=>{ if (!closed && es?.readyState!==EventSource.OPEN) { es?.close(); wasDown=true; connect(); } };
  window.addEventListener('cairn-resume',resume);
  window.addEventListener('online',resume);
  connect();
  return { close() { window.removeEventListener('online',resume); window.removeEventListener('cairn-resume',resume); closed = true; try { es?.close(); } catch { /* ignore */ } } };
}

// ───────────── presence (lets the server decide whether to send a notification) ─────────────
let presenceTimer = 0; let presenceChat = null; let presenceWired = false;
const ping = (visible) => request('POST', '/api/presence', { body: { visible, chatId: presenceChat }, silent401: true, keepalive: true }).catch(() => {});
const presenceTick = () => { if (presenceTimer) ping(document.visibilityState === 'visible'); };
/** Call once after sign-in. setPresenceChat(id) whenever the open chat changes. */
export function startPresence() {
  clearInterval(presenceTimer);
  presenceTimer = setInterval(presenceTick, 20_000);
  if (!presenceWired) {                          // listeners are registered once for the page lifetime
    presenceWired = true;
    document.addEventListener('visibilitychange', presenceTick);
    addEventListener('focus', presenceTick);
    addEventListener('pagehide', () => { if (presenceTimer) ping(false); });
  }
  presenceTick();
}
export function stopPresence() { clearInterval(presenceTimer); presenceTimer = 0; }
export function setPresenceChat(id) { presenceChat = id || null; presenceTick(); }
