// Per-account, per-model message quotas. Each (user, model) pair has its own window that opens
// with the first message and closes after WINDOW_MS (5 hours). When a model's quota is spent,
// it is blocked in EVERY chat of that account until the window ends. Other models stay usable.
import path from 'node:path';
import { cfg, modelsConfig, WINDOW_MS } from '../config.js';
import { openDoc } from './store.js';
import { HttpError } from './http.js';

const doc = openDoc(path.join(cfg.dataDir, 'usage.json'), { u: {} });

// Each entry is one model *version*: id = "<family>-<version>", e.g. "opal-1.6".
// Every version has its own chain of providers and its own quota. Add a version = add one entry
// to config/models.json (see docs/MODELS.md); set "enabled": false to hide it.
export const models = modelsConfig.models.filter(m => m.enabled !== false);
export const modelById = (id) => models.find(m => m.id === id) || null;
export const displayName = (m) => `${m.name} ${m.version}`;

const vkey = (v) => String(v).split('.').map(n => n.padStart(4, '0')).join('.');
/** Map any stored id ("quartz", "quartz-1", "quartz-1.5") to a live model; a bare family name maps to its newest version. */
export function resolveModelId(id) {
  if (modelById(id)) return id;
  const fam = String(id || '').replace(/-[\d.]+$/, '');
  const inFam = models.filter(m => (m.family || m.id) === fam).sort((a, b) => vkey(b.version).localeCompare(vkey(a.version)));
  if (inFam.length) return inFam[0].id;
  return modelsConfig.defaultModel && modelById(modelsConfig.defaultModel) ? modelsConfig.defaultModel : models[0].id;
}

// The 1.6 rollout replaces 1.5 in place. Custom deployments with both versions keep separate quotas.
function predecessor(modelId) {
  const old = modelId.replace(/-1\.6$/, '-1.5');
  return old !== modelId && !modelById(old) ? old : null;
}

function slot(uid, modelId) {
  const u = (doc.data.u[uid] ||= {});
  const old = predecessor(modelId);
  if (old && u[old] && !u[modelId]) {
    u[modelId] = u[old];
    delete u[old];
    doc.save();
  }
  const s = (u[modelId] ||= { start: 0, count: 0 });
  const now = Date.now();
  if (s.start && now - s.start >= WINDOW_MS) { s.start = 0; s.count = 0; }
  return s;
}

export function limitFor(modelId) {
  const m = modelById(modelId);
  for (const id of [modelId, predecessor(modelId)]) {
    if (!id) continue;
    const env = Number(process.env[`LIMIT_${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`]);
    if (Number.isFinite(env) && env > 0) return env;
  }
  return m?.limit ?? 20;
}

export function status(uid, modelId) {
  const s = slot(uid, modelId);
  const limit = limitFor(modelId);
  return {
    model: modelId, limit, used: s.count, remaining: Math.max(0, limit - s.count),
    resetsAt: s.start ? s.start + WINDOW_MS : null, windowMs: WINDOW_MS
  };
}

export function allStatus(uid) {
  return Object.fromEntries(models.map(m => [m.id, status(uid, m.id)]));
}

/** Reserve one message. Throws 429 `limit` when the model's quota is exhausted. */
export function reserve(uid, modelId) {
  const s = slot(uid, modelId);
  const limit = limitFor(modelId);
  if (s.count >= limit) {
    throw new HttpError(429, 'limit', 'Message limit for this model is reached', { model: modelId, resetsAt: s.start + WINDOW_MS, limit });
  }
  if (!s.start) s.start = Date.now();
  s.count++;
  doc.save();
  return { model: modelId };
}

/** Give the message back (the request failed before producing anything). */
export function refund(uid, modelId) {
  const s = slot(uid, modelId);
  if (s.count > 0) s.count--;
  if (s.count === 0) s.start = 0;
  doc.save();
}

export function resetUser(uid, modelId = null) {
  if (modelId) {
    const u = doc.data.u[uid] || {};
    delete u[modelId];
    const old = predecessor(modelId);
    if (old) delete u[old];
  } else delete doc.data.u[uid];
  doc.save();
}
export function dropUser(uid) { delete doc.data.u[uid]; doc.save(); }
export const flushLimits = () => doc.flush();
