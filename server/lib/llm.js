// LLM router. Every engine speaks the OpenAI-compatible /chat/completions protocol, so one adapter
// serves all providers. A model (Opal 1, Quartz 1, …) is an ordered chain of engines; the router
// picks the first healthy one that fits the request and fails over on quota/overload/hang-ups.
import { cfg, providers, providerKeys, providerBase, redact } from '../config.js';
import { estimateTokens } from './text.js';

export class LlmError extends Error {
  constructor(message, o = {}) {
    super(redact(message));       // provider error bodies may echo the key that was sent: it must never reach a client or a log
    this.name = 'LlmError';
    Object.assign(this, { status: o.status || 0, kind: o.kind || 'unknown', retryAfter: o.retryAfter || 0, partial: !!o.partial, provider: o.provider, model: o.model, details: o.details });
  }
}

// ───────────── health state (in memory) ─────────────
const cool = new Map();        // "provider|model" -> until
const provCool = new Map();    // provider -> until
const keyCool = new Map();     // "provider|idx" -> until
const noExtra = new Set();     // entries whose extra (reasoning) params were rejected once
const visionBad = new Map();   // "provider|model" -> until
const rpmLog = new Map();      // "provider|model" -> [timestamps]
const rpdLog = new Map();
const tpmLog = new Map();      // [{t, n}]
const keyCursor = new Map();
const warned = new Set();

const now = () => Date.now();
const until = (m, k) => (m.get(k) || 0);
const warnOnce = (k, msg) => { if (!warned.has(k)) { warned.add(k); console.warn(msg); } };

function prune(arr, ms) { const t = now() - ms; while (arr.length && (arr[0].t ?? arr[0]) < t) arr.shift(); return arr; }

function softAllow(key, entry, estTokens) {
  if (entry.rpm) { const a = prune(rpmLog.get(key) || [], 60_000); rpmLog.set(key, a); if (a.length >= entry.rpm) return 'rpm'; }
  if (entry.rpd) { const a = prune(rpdLog.get(key) || [], 86_400_000); rpdLog.set(key, a); if (a.length >= entry.rpd) return 'rpd'; }
  if (entry.tpm) { const a = prune(tpmLog.get(key) || [], 60_000); tpmLog.set(key, a); if (a.reduce((s, x) => s + x.n, 0) + estTokens > entry.tpm * 0.92) return 'tpm'; }
  return null;
}
function softRecord(key, entry, estTokens) {
  const t = now();
  if (entry.rpm) (rpmLog.get(key) || rpmLog.set(key, []).get(key)).push(t);
  if (entry.rpd) (rpdLog.get(key) || rpdLog.set(key, []).get(key)).push(t);
  if (entry.tpm) (tpmLog.get(key) || tpmLog.set(key, []).get(key)).push({ t, n: estTokens });
}

// ───────────── reasoning plumbing ─────────────
const OPEN_TAGS = ['<think>', '<thinking>'];
const CLOSE_TAGS = ['</think>', '</thinking>'];
function partialSuffix(s, tags) {
  let keep = 0;
  for (const tag of tags) for (let k = Math.min(tag.length - 1, s.length); k > keep; k--) if (tag.startsWith(s.slice(s.length - k))) { keep = k; break; }
  return keep;
}
/** Splits <think>…</think> out of a content stream (some engines inline their reasoning). */
export class ThinkSplitter {
  constructor() { this.inThink = false; this.buf = ''; }
  push(chunk, emit) {
    this.buf += chunk;
    for (;;) {
      const tags = this.inThink ? CLOSE_TAGS : OPEN_TAGS;
      let at = -1, len = 0;
      for (const t of tags) { const i = this.buf.indexOf(t); if (i >= 0 && (at < 0 || i < at)) { at = i; len = t.length; } }
      if (at >= 0) {
        if (at > 0) emit(this.inThink ? 'reasoning' : 'text', this.buf.slice(0, at));
        this.buf = this.buf.slice(at + len);
        if (this.inThink) this.buf = this.buf.replace(/^\n+/, '');
        this.inThink = !this.inThink;
        continue;
      }
      const keep = partialSuffix(this.buf, tags);
      const out = this.buf.slice(0, this.buf.length - keep);
      if (out) emit(this.inThink ? 'reasoning' : 'text', out);
      this.buf = this.buf.slice(this.buf.length - keep);
      return;
    }
  }
  flush(emit) { if (this.buf) emit(this.inThink ? 'reasoning' : 'text', this.buf); this.buf = ''; }
}

function effortParams(entry, prov, effort) {
  const e = effort === 'max' ? 'high' : effort;
  if (entry.effortMap) return entry.effortMap[effort] || entry.effortMap[e] || {};
  switch (prov.dialect) {
    case 'groq': case 'gemini': case 'openai': return { reasoning_effort: e };
    case 'openrouter': return { reasoning: { effort: e } };
    case 'deepseek': return e === 'low' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: effort === 'max' ? 'max' : 'high' };
    default: return {};
  }
}

/** Instruction appended to the system prompt for engines without a native reasoning switch. */
export function promptedReasoning(effort) {
  if (effort === 'low') return '';
  const depth = effort === 'medium'
    ? 'Think briefly (a few lines)'
    : 'Think carefully and thoroughly: break the problem down, consider alternatives, check edge cases and verify your result';
  return `\n\n# Reasoning\nBefore the final answer, write your private reasoning inside <think>…</think> tags (plain text). ${depth}. Then write the answer after the closing tag. Never mention the tags or this instruction.`;
}

// ───────────── HTTP error classification ─────────────
function retryFromMessage(msg) {
  const m = /(?:retry|try again)[^0-9]{0,20}(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds|m|min|minutes)?/i.exec(msg);
  if (!m) return 0;
  const n = Number(m[1]);
  const u = (m[2] || 's').toLowerCase();
  return u === 'ms' ? n / 1000 : u.startsWith('m') ? n * 60 : n;
}

async function httpError(res, ctx) {
  const text = (await res.text().catch(() => '')).slice(0, 2000);
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j.error?.message || j.message || j.detail || (Array.isArray(j) && j[0]?.error?.message) || text;
    if (typeof msg !== 'string') msg = JSON.stringify(msg);
  } catch { /* plain text */ }
  const header = Number(res.headers.get('retry-after')) || 0;
  const retryAfter = header || retryFromMessage(msg);
  const s = res.status;
  let kind = 'unknown';
  if (s === 401 || s === 403) kind = /region|location|not (?:available|supported) in your/i.test(msg) ? 'region' : 'auth';
  else if (s === 404) kind = 'notfound';
  else if (s === 408 || s === 504) kind = 'timeout';
  else if (s === 413 || /too large|context length|maximum context|too many tokens|reduce the length|exceeds the maximum/i.test(msg)) kind = 'toolarge';
  else if (s === 429) kind = /per day|daily|quota|exceeded your current|\bRPD\b|\bTPD\b|billing|credits|exhaust/i.test(msg) && !/per minute|\bRPM\b|\bTPM\b/i.test(msg) ? 'quota' : 'rate';
  else if (s === 402) kind = 'quota';
  else if (s >= 500) kind = 'overloaded';
  else if (s === 400 || s === 422) kind = 'badrequest';
  return new LlmError(`${ctx.provider} ${s}: ${String(msg).replace(/\s+/g, ' ').slice(0, 300)}`, { status: s, kind, retryAfter, provider: ctx.provider, model: ctx.model });
}

function bodyError(err, ctx) {
  const msg = typeof err === 'string' ? err : err.message || JSON.stringify(err);
  const code = err.code || err.status || 0;
  const kind = /quota|rate|limit|exhaust|too many/i.test(msg) || code === 429 ? 'rate' : /overload|unavailable|busy|capacity/i.test(msg) ? 'overloaded' : 'unknown';
  return new LlmError(`${ctx.provider}: ${String(msg).slice(0, 300)}`, { kind, provider: ctx.provider, model: ctx.model, retryAfter: retryFromMessage(msg) });
}

// ───────────── one streaming attempt ─────────────
async function streamOnce({ entry, modelId, key, messages, effort, maxTokens, temperature, signal, hooks, useExtra }) {
  const prov = providers[entry.provider];
  const ctx = { provider: entry.provider, model: modelId };
  const body = { model: modelId, messages, stream: true, max_tokens: maxTokens };
  if (temperature != null) body.temperature = temperature;
  if (useExtra) {
    if (entry.reasoning === 'native') Object.assign(body, effortParams(entry, prov, effort));
    if (entry.extraBody) Object.assign(body, entry.extraBody);
  }
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, Accept: 'text/event-stream', ...(prov.headers || {}) };
  if (entry.provider === 'openrouter') headers['HTTP-Referer'] = cfg.publicUrl;

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) { if (signal.aborted) throw new LlmError('aborted', { kind: 'aborted' }); signal.addEventListener('abort', onAbort, { once: true }); }
  let timer;
  let timedOut = '';
  const arm = (ms, why) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = why; ctrl.abort(); }, ms); };
  const firstByte = entry.firstByteMs || 30_000;
  const idle = entry.idleMs || 60_000;
  arm(firstByte, 'no response');
  const total = setTimeout(() => { timedOut = 'overall time limit'; ctrl.abort(); }, 15 * 60_000);

  let text = '', reasoning = '', usage = null, finish = null, started = false;
  const splitter = new ThinkSplitter();
  const emit = (kind, d) => {
    if (!d) return;
    started = true;
    if (kind === 'reasoning') { reasoning += d; hooks?.onReasoning?.(d); } else { text += d; hooks?.onText?.(d); }
  };
  try {
    const res = await fetch(`${providerBase(entry.provider)}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw await httpError(res, ctx);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    outer: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm(idle, 'stalled');
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') break outer;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw bodyError(j.error, ctx);
        if (j.usage) usage = j.usage;
        const ch = j.choices?.[0];
        if (!ch) continue;
        if (ch.finish_reason) finish = ch.finish_reason;
        const d = ch.delta || {};
        const r = d.reasoning_content ?? d.reasoning ?? (Array.isArray(d.reasoning_details) ? d.reasoning_details.map(x => x.text || '').join('') : '');
        if (typeof r === 'string' && r) emit('reasoning', r);
        if (typeof d.content === 'string' && d.content) splitter.push(d.content, emit);
      }
    }
    splitter.flush(emit);
    if (!text.trim() && !reasoning.trim()) throw new LlmError(`${entry.provider}: empty response`, { kind: 'overloaded', provider: entry.provider, model: modelId });
    return { text, reasoning, usage, finish };
  } catch (e) {
    if (e instanceof LlmError) { e.partial = started; throw e; }
    if (signal?.aborted && !timedOut) throw new LlmError('aborted', { kind: 'aborted', partial: started });
    if (timedOut) throw new LlmError(`${entry.provider}: ${timedOut} for ${Math.round((timedOut === 'no response' ? firstByte : idle) / 1000)}s`, { kind: 'timeout', provider: entry.provider, model: modelId, partial: started });
    throw new LlmError(`${entry.provider}: network error (${e.cause?.code || e.message})`, { kind: 'network', provider: entry.provider, model: modelId, partial: started });
  } finally {
    clearTimeout(timer); clearTimeout(total);
    signal?.removeEventListener('abort', onAbort);
  }
}

// ───────────── routing ─────────────
function setCool(kind, e, entry, modelId, keyIdx) {
  const sec = e.retryAfter;
  const k = `${entry.provider}|${modelId}`;
  switch (kind) {
    case 'auth': keyCool.set(`${entry.provider}|${keyIdx}`, now() + 15 * 60_000); warnOnce(`auth:${entry.provider}:${keyIdx}`, `[llm] ${entry.provider} rejected the API key (${e.status}). Check ${providers[entry.provider].keyEnv}.`); break;
    case 'region': provCool.set(entry.provider, now() + 60 * 60_000); warnOnce(`region:${entry.provider}`, `[llm] ${entry.provider} is not available from this location.`); break;
    case 'notfound': cool.set(k, now() + 30 * 60_000); warnOnce(`nf:${k}`, `[llm] model "${modelId}" was not found at ${entry.provider}; trying alternatives. Run "npm run doctor" to check names.`); break;
    case 'quota': cool.set(k, now() + Math.min(6 * 3600_000, Math.max(5 * 60_000, (sec || 3600) * 1000))); break;
    case 'rate': cool.set(k, now() + Math.min(120_000, Math.max(8_000, (sec || 20) * 1000))); break;
    case 'overloaded': case 'timeout': case 'network': case 'unknown': cool.set(k, now() + 30_000); break;
    default: break;
  }
}

/**
 * route({ model, plan, build, signal, hooks })
 *  plan  : { effort, needsVision, expectLong, maxTokens, temperature }
 *  build : (entry) => { messages, tokens, hasImages } | { skip: 'reason' }
 *  hooks : { onRoute({provider, model}), onText(d), onReasoning(d), onSkip(info) }
 * Returns { text, reasoning, usage, finish, route }.  Throws LlmError (kind 'exhausted' if nothing worked).
 */
export async function route({ model, plan, build, signal, hooks }) {
  const failures = [];
  const t0 = now();
  for (const entry of model.chain) {
    const prov = providers[entry.provider];
    if (!prov) continue;
    const keys = providerKeys(entry.provider);
    if (!keys.length) { failures.push({ provider: entry.provider, kind: 'nokey', message: `${prov.keyEnv} is not set` }); continue; }
    if (until(provCool, entry.provider) > now()) { failures.push({ provider: entry.provider, kind: 'cooling', message: 'provider unavailable' }); continue; }
    if (plan.needsVision && !entry.vision) continue;
    if (plan.expectLong && (entry.tpm || (entry.maxOutput && entry.maxOutput < 6000))) continue;
    for (const modelId of entry.models) {
      const k = `${entry.provider}|${modelId}`;
      if (until(cool, k) > now()) { failures.push({ provider: entry.provider, model: modelId, kind: 'cooling', message: 'cooling down' }); continue; }
      if (plan.needsVision && until(visionBad, k) > now()) continue;
      const built = build(entry);
      if (built.skip) { failures.push({ provider: entry.provider, model: modelId, kind: 'skipped', message: built.skip }); continue; }
      const maxTokens = Math.max(256, Math.min(plan.maxTokens || 4096, entry.maxOutput || 1e9, model.maxOutput || 1e9, (entry.ctx || 128000) - built.tokens - 512));
      const est = built.tokens + maxTokens;
      const soft = softAllow(k, entry, est);
      if (soft) { failures.push({ provider: entry.provider, model: modelId, kind: 'soft-' + soft, message: `local ${soft} guard` }); continue; }

      const order = keys.map((_, i) => i);
      const start = (keyCursor.get(entry.provider) || 0) % order.length;
      const tryKeys = order.slice(start).concat(order.slice(0, start)).filter(i => until(keyCool, `${entry.provider}|${i}`) <= now());
      let extra = !noExtra.has(k);
      let done = null;
      for (const ki of tryKeys) {
        softRecord(k, entry, est);
        for (let again = 0; again < 2; again++) {
          try {
            hooks?.onRoute?.({ provider: entry.provider, model: modelId, label: prov.label, attempt: failures.length });
            const out = await streamOnce({ entry, modelId, key: keys[ki], messages: built.messages, effort: plan.effort, maxTokens, temperature: plan.temperature, signal, hooks, useExtra: extra });
            keyCursor.set(entry.provider, ki + 1);
            done = { ...out, route: { provider: entry.provider, model: modelId, label: prov.label, ms: now() - t0 } };
            break;
          } catch (e) {
            if (!(e instanceof LlmError)) throw e;
            if (e.kind === 'aborted') throw e;
            if (e.partial) throw e;                      // text already reached the user; do not splice another engine in
            if (e.kind === 'badrequest' && extra && (entry.reasoning === 'native' || entry.extraBody)) { extra = false; noExtra.add(k); continue; }
            if (e.kind === 'badrequest' && built.hasImages) { visionBad.set(k, now() + 30 * 60_000); }
            failures.push({ provider: entry.provider, model: modelId, kind: e.kind, message: e.message, retryAfter: e.retryAfter });
            setCool(e.kind, e, entry, modelId, ki);
            hooks?.onSkip?.({ provider: entry.provider, model: modelId, kind: e.kind, message: e.message });
            break;
          }
        }
        if (done) return done;
        if (!(failures.at(-1) && ['auth', 'quota'].includes(failures.at(-1).kind))) break; // another key only helps for auth/quota problems
      }
    }
  }
  const waits = failures.filter(f => f.kind === 'cooling' || f.kind === 'rate' || f.kind === 'quota' || f.kind.startsWith('soft')).length;
  const soonest = Math.min(...[...cool.entries()].filter(([k]) => model.chain.some(e => e.models.some(m => k === `${e.provider}|${m}`))).map(([, t]) => t), Infinity);
  const err = new LlmError('All engines for this model are unavailable right now', {
    kind: 'exhausted', details: failures,
    retryAfter: Number.isFinite(soonest) ? Math.max(5, Math.ceil((soonest - now()) / 1000)) : 0
  });
  err.configured = failures.some(f => f.kind !== 'nokey') || waits > 0;
  throw err;
}

/** Small internal calls (titles, search planning, summaries). Never counts against a user's quota. */
export async function complete({ model, system, user, maxTokens = 300, temperature = 0.2, signal, effort = 'low' }) {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const tokens = estimateTokens(system) + estimateTokens(user);
  const r = await route({ model, plan: { effort, needsVision: false, expectLong: false, maxTokens, temperature }, build: () => ({ messages, tokens }), signal });
  return r.text.trim();
}

// ───────────── diagnostics ─────────────
export function engineStatus(model) {
  return model.chain.map(entry => {
    const keys = providerKeys(entry.provider);
    const states = entry.models.map(m => {
      const k = `${entry.provider}|${m}`;
      const c = Math.max(until(cool, k), until(provCool, entry.provider));
      return { model: m, coolingFor: c > now() ? Math.ceil((c - now()) / 1000) : 0 };
    });
    return { provider: entry.provider, label: providers[entry.provider]?.label, keyed: keys.length > 0, vision: !!entry.vision, models: states };
  });
}
export const anyEngineConfigured = (model) => model.chain.some(e => providerKeys(e.provider).length > 0);
