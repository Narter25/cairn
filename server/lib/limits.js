// Five-hour message windows are shared by all generations of the same family
// on one account. Routing and message history keep the exact version ID.
import path from 'node:path';
import { cfg, modelsConfig, generationProfiles, WINDOW_MS } from '../config.js';
import { openDoc } from './store.js';
import { HttpError } from './http.js';

const doc = openDoc(path.join(cfg.dataDir, 'usage.json'), { u: {} });

// Each entry is one model *version*: id = "<family>-<version>", e.g. "opal-1.7".
// Every version has its own chain of providers. Add a version = add one entry
// to config/models.json (see docs/MODELS.md); set "enabled": false to hide it.
export const models = modelsConfig.models.filter(m => m.enabled !== false);
// Archive profiles are only selected by exact ID. Never revive a disabled family or
// replace an operator's own entry, and never change the default for unversioned IDs.
export const previousModels = generationProfiles.filter(m =>
  m.enabled !== false && modelsConfig.previousGenerations.includes(m.version) &&
  models.some(active => active.family === m.family) && !modelsConfig.models.some(active => active.id === m.id));
const catalog = new Map([...models, ...previousModels].map(m => [m.id, m]));
export const modelById = (id) => catalog.get(id) || null;
export const displayName = (m) => `${m.name} ${m.version}`;

const vkey = (v) => String(v).split('.').map(n => n.padStart(4, '0')).join('.');
/** Map any stored id ("quartz", "quartz-1", "quartz-1.6") to a live model; a bare family name maps to its newest version. */
export function resolveModelId(id) {
  if (modelById(id)) return id;
  const fam = String(id || '').replace(/-[\d.]+$/, '');
  const inFam = models.filter(m => (m.family || m.id) === fam).sort((a, b) => vkey(b.version).localeCompare(vkey(a.version)));
  if (inFam.length) return inFam[0].id;
  return modelsConfig.defaultModel && modelById(modelsConfig.defaultModel) ? modelsConfig.defaultModel : models[0].id;
}

// Keep the newest current ID as the storage key for compatibility with existing
// accounts. Never resolve an unknown ID to the default family when counting usage.
const owners = new Map();
for (const m of models) {
  const family = m.family || m.id;
  const prev = owners.get(family);
  if (!prev || vkey(m.version) > vkey(prev.version)) owners.set(family,m);
}
function owner(id) {
  const family = modelById(id)?.family || String(id).replace(/-\d+(?:\.\d+)*$/, '');
  return owners.get(family);
}
const keyOf = id => owner(id)?.id || id;

// Older builds recorded one window per version. Combine only live windows, even
// for disabled archives. A charge may occur twice after recovery or an import.
// Use the last real start, never the upgrade time. This cannot grant extra turns
// early or extend a single existing window.
function mergeWindows(a, b) {
  if (!a) return b;
  const charges = [...new Set([...(a.charges || []), ...(b.charges || [])])];
  const untracked = s => Math.max(0, s.count - (s.charges?.length || 0));
  return { start: Math.max(a.start, b.start), count: untracked(a)+untracked(b)+charges.length,
    ...(charges.length ? { charges } : {}) };
}
const live = (s, now) => s?.count > 0 && s.start > 0 && now - s.start < WINDOW_MS;
function migrateWindows() {
  const now = Date.now();
  let changed = false;
  for (const usage of Object.values(doc.data.u)) {
    for (const [id, old] of Object.entries(usage)) {
      const key = keyOf(id);
      if (key === id) continue;
      const current = usage[key];
      if (live(old,now)) usage[key] = mergeWindows(live(current,now) ? current : null,old);
      delete usage[id];
      changed = true;
    }
  }
  if (changed) doc.save();
}
migrateWindows();

function slot(uid, modelId, create = false) {
  const key = keyOf(modelId);
  const u = doc.data.u[uid];
  const existing = u?.[key];
  if (live(existing,Date.now())) return existing;
  if (existing) { delete u[key]; doc.save(); }
  const fresh = { start: 0, count: 0 };
  if (create) (doc.data.u[uid] ||= {})[key] = fresh;
  return fresh;
}

export function limitFor(modelId) {
  const m = owner(modelId) || modelById(modelId);
  const current = m?.id || modelId;
  // Accept earlier limit variables after upgrades. Archive-specific overrides
  // cannot expand the allowance by switching the selected version.
  for (const id of new Set([current, current.replace(/-1\.8$/, '-1.7'), current.replace(/-1\.[78]$/, '-1.6')])) {
    const env = Number(process.env['LIMIT_' + id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')]);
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
  return Object.fromEntries([...catalog.keys()].map(id => [id, status(uid, id)]));
}

/** Reserve one message. Throws 429 `limit` when the model's quota is exhausted. */
export function reserve(uid, modelId, charge) {
  const s = slot(uid, modelId, true);
  if (charge && s.charges?.includes(charge)) return { model: modelId };
  const limit = limitFor(modelId);
  if (s.count >= limit) {
    throw new HttpError(429, 'limit', 'Message limit for this model is reached', { model: modelId, resetsAt: s.start + WINDOW_MS, limit });
  }
  if (!s.start) s.start = Date.now();
  if (charge) (s.charges ||= []).push(charge);
  s.count++;
  doc.save();
  return { model: modelId };
}

/** Give the message back (the request failed before producing anything). */
export function refund(uid, modelId, charge) {
  const s = slot(uid, modelId);
  if (charge) {
    if (!s.charges?.includes(charge)) return;
    s.charges.splice(s.charges.indexOf(charge),1);
  }
  if (s.count > 0) s.count--;
  if (s.count === 0) s.start = 0;
  doc.save();
}

export function resetUser(uid, modelId = null) {
  if (modelId) {
    const u = doc.data.u[uid] || {};
    delete u[keyOf(modelId)];
  } else delete doc.data.u[uid];
  doc.save();
}
export function dropUser(uid) { delete doc.data.u[uid]; doc.save(); }
export const flushLimits = () => doc.flush({strict:true});
