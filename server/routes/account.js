// Account routes: session payload, register / login / logout, password recovery, e-mail confirmation,
// profile, settings, avatar, active sessions, account deletion.
// Until the e-mail address is confirmed an account may only do what is marked `unverified: true` here (see handleApi in index.js).
import { captchaClient, issueCaptcha, checkCaptcha } from '../lib/captcha.js';
import { vault } from '../lib/vault.js';
import { cfg, brand, modelsConfig, providers, providerKeys } from '../config.js';
import * as auth from '../lib/auth.js';
import * as limits from '../lib/limits.js';
import * as push from '../lib/push.js';
import * as billing from '../lib/billing.js';
import * as voice from '../lib/voice.js';
import { formats } from '../lib/documents.js';
import { sandboxLanguages } from '../lib/checks.js';
import { eligibleChain } from '../lib/llm.js';
import { mailConfigured } from '../lib/mail.js';
import { ensureRoom } from '../lib/disk.js';
import { json, send, readJson, readBody, clientIp, rateLimitOrThrow, bad, notFound, mimeFor } from '../lib/http.js';

export const APP_VERSION = '1.4.0';

/** `access.locked` is true for a model that needs a paid plan this account does not have; `access.plan` names the cheapest plan that opens it. */
export const publicModels = (user = null, profiles = limits.models) => profiles.map(m => {
  const family = m.family || m.id;
  const locked = Boolean(user) && !billing.hasAccess(user, family);
  const allowed = user?.settings?.providers;
  const available = eligibleChain(m, allowed).filter(e =>
    (!allowed || allowed.includes(e.provider)) && providerKeys(e.provider).length);
  return {
    id: m.id, family, name: m.name, version: m.version, label: limits.displayName(m), tier: m.tier, mohs: m.mohs,
    // Historical "about" copy contains provider-specific release notes.
    tagline: m.tagline, about: profiles === limits.previousModels && m.version !== '1.7' ? m.tagline : m.about,
    efforts: m.efforts, defaultEffort: m.defaultEffort || 'auto', limit: limits.limitFor(m.id),
    vision: available.some(e => e.vision), configured: available.length > 0,
    access: { locked, plan: locked ? billing.cheapestPlanFor(family)?.id || null : null }
  };
});

// The settings UI labels each processing channel by its stable number and public profiles.
// Keep the original permission IDs so stored allow-lists also work on older clients.
const channelIds = ['google', 'groq', 'nvidia', 'openrouter', 'mistral', 'deepseek'];
const catalog = [...limits.models, ...limits.previousModels];
const channels = [...new Set([...channelIds, ...catalog.flatMap(m => m.chain.map(e => e.provider))])]
  .map((id, i) => ({ id, number: i + 1,
    ...(providers[id]?.optIn ? { optIn: true } : {}),
    profiles: [...new Set(catalog.filter(m => m.chain.some(e => e.provider === id)).map(m => m.name))]
  })).filter(c => providers[c.id] && (!c.optIn || providerKeys(c.id).length > 0));

const modelLists = user => ({
  models: publicModels(user),
  previousModels: user ? publicModels(user, limits.previousModels) : []
});

/** Everything the browser needs at start-up. Never contains keys or provider internals. */
export function appPayload(user) {
  return {
    app: { version: APP_VERSION, assistant: brand.assistant, company: brand.company, tagline: brand.tagline },
    user: user ? auth.publicUser(user) : null,
    ...modelLists(user),
    billing: user ? billing.publicState(user) : { enabled: false },
    defaultModel: limits.resolveModelId(null),
    windowHours: modelsConfig.windowHours,
    quota: user ? limits.allStatus(user.id) : null,
    features: {
      channels: user ? channels : [],
      paidFamilies: billing.enabled() ? billing.paidFamilies() : [],
      ...(user ? { formats, sandboxLanguages } : {}),
      captcha: cfg.captcha, tts: voice.ttsAvailable(), asr: voice.asrAvailable(), mail: mailConfigured(), registration: cfg.registration, minAge: cfg.minAge,
      maxUploadMb: Math.round(cfg.maxUploadBytes / 1048576), push: true
    },
    vapidKey: user ? push.vapidPublicKey() : null
  };
}

export function register(R) {
  R.get('/api/session', (req, res, c) => json(res, 200, appPayload(c.user)), { auth: 'optional' });
  R.get('/api/me', (req, res, c) => json(res, 200, appPayload(c.user)), { unverified: true });
  R.get('/api/models', (req, res, c) => json(res, 200, { ...modelLists(c.user), billing: billing.publicState(c.user), quota: limits.allStatus(c.user.id) }));

  // ── sign up / in / out ──
  R.post('/api/auth/captcha', async (req, res) => {
    const ip = clientIp(req);
    rateLimitOrThrow(`captcha:${ip}`, 40, 600_000);
    rateLimitOrThrow(`captcha-burst:${ip}`, 10, 60000);
    const { purpose, lang } = await readJson(req, 1024);
    const client = captchaClient(req, res);
    json(res, 200, issueCaptcha(client, purpose, lang));
  }, { auth: 'none' });
  R.post('/api/auth/register', async (req, res) => {
    rateLimitOrThrow(`reg:${clientIp(req)}`, 8, 3600_000, 'Too many sign-ups from this address. Try again later.');
    const body = await readJson(req, 20_000);
    checkCaptcha(captchaClient(req), 'register', body.captcha);
    await ensureRoom();
    const { user, codeMail } = await auth.register(body, req, res);
    json(res, 201, { ...appPayload(user), codeMail });
  }, { auth: 'none' });

  R.post('/api/auth/login', async (req, res) => {
    rateLimitOrThrow(`login:${clientIp(req)}`, 40, 600_000);
    const u = await auth.login(await readJson(req, 10_000), req, res);
    json(res, 200, appPayload(u));
  }, { auth: 'none' });

  R.post('/api/auth/logout', async (req, res, c) => {
    auth.destroySession(c.session.hash);
    await auth.flushAuth();
    auth.clearSessionCookie(res);
    json(res, 200, { ok: true });
  }, { unverified: true });

  // ── password recovery (always answers the same, so it cannot be used to probe for accounts) ──
  R.post('/api/auth/forgot', async (req, res) => {
    rateLimitOrThrow(`forgot:${clientIp(req)}`, 8, 900_000, 'Too many requests. Try again in a few minutes.');
    const b = await readJson(req, 5_000);
    checkCaptcha(captchaClient(req), 'forgot', b.captcha);
    const r = await auth.startReset(b.identifier);
    json(res, 200, { ok: true, mailReady: r.mailReady });
  }, { auth: 'none' });

  R.post('/api/auth/reset', async (req, res) => {
    rateLimitOrThrow(`reset:${clientIp(req)}`, 15, 900_000);
    await auth.finishReset(await readJson(req, 5_000));
    json(res, 200, { ok: true });
  }, { auth: 'none' });

  // ── e-mail confirmation ──
  R.post('/api/auth/verify/resend', async (req, res, c) => { await auth.resendVerification(c.user); json(res, 200, { ok: true }); }, { unverified: true });
  R.post('/api/auth/verify', async (req, res, c) => {
    rateLimitOrThrow(`verify:${c.user.id}`, 12, 900_000);
    auth.confirmEmailCode(c.user, String((await readJson(req, 2_000)).code || ''));
    json(res, 200, { user: auth.publicUser(c.user) });
  }, { unverified: true });

  R.post('/api/me/2fa/setup', async (req, res, c) => {
    rateLimitOrThrow(`setup:${c.user.id}`, 6, 900_000);
    const b = await readJson(req, 2048);
    json(res, 200, await auth.setupFactor(c.user, c.session.hash, b.password));
  });
  R.post('/api/me/2fa', async (req, res, c) => {
    rateLimitOrThrow(`factor:${c.user.id}`, 10, 900_000);
    await auth.changeFactor(c.user, c.session.hash, await readJson(req, 2048));
    json(res, 200, { user: auth.publicUser(c.user) });
  });

  // ── profile ──
  R.patch('/api/me', async (req, res, c) => {
    rateLimitOrThrow(`prof:${c.user.id}`, 30, 900_000);
    const u = await auth.updateProfile(c.user, await readJson(req, 10_000));
    json(res, 200, { user: auth.publicUser(u) });
  }, { unverified: true });
  R.put('/api/me/password', async (req, res, c) => {
    rateLimitOrThrow(`pw:${c.user.id}`, 10, 900_000);
    const b = await readJson(req, 5_000);
    await auth.changePassword(c.user, b.current, b.next, c.session.hash);
    json(res, 200, { ok: true });
  });
  R.patch('/api/me/settings', async (req, res, c) => {
    const patch=await readJson(req,40000);
    // Old clients preselect every channel on a null allow-list. A change to a
    // different switch in such a client is not consent for a new relay.
    if (Array.isArray(patch?.providers) && patch.confirmOptional !== true) {
      patch.providers=patch.providers.filter(id =>
        typeof id !== 'string' || !providers[id]?.optIn || c.user.settings?.providers?.includes(id));
    }
    const settings=auth.updateSettings(c.user,patch);
    await auth.flushAuth();
    json(res,200,{settings,...(Object.hasOwn(patch || {}, 'providers') ? modelLists(c.user) : {})});
  }, { unverified: true });

  // ── avatar (raw image body) ──
  R.post('/api/me/avatar', async (req, res, c) => {
    rateLimitOrThrow(`av:${c.user.id}`, 20, 600_000);
    await auth.setAvatar(c.user, await readBody(req, 800 * 1024));
    json(res, 200, { user: auth.publicUser(c.user) });
  });
  R.delete('/api/me/avatar', async (req, res, c) => { await auth.removeAvatar(c.user); json(res, 200, { user: auth.publicUser(c.user) }); });
  R.get('/api/me/avatar', async (req, res, c) => {
    const f = auth.avatarPath(c.user);
    if (!f) throw notFound('No avatar');
    let buf;
    try { buf = await vault().read(f); } catch { throw notFound('No avatar'); }
    send(res, 200, buf, { 'Content-Type': mimeFor(f), 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  });

  // ── devices ──
  R.get('/api/me/sessions', (req, res, c) => json(res, 200, { sessions: auth.listSessions(c.user.id, c.session.hash) }));
  R.post('/api/me/sessions/revoke-others', async (req, res, c) => { auth.destroyUserSessions(c.user.id, c.session.hash); await auth.flushAuth(); json(res, 200, { ok: true }); });

  // ── delete the account and everything in it ──
  R.delete('/api/me', async (req, res, c) => {
    rateLimitOrThrow(`del:${c.user.id}`, 5, 900_000);
    const b = await readJson(req, 2_000);
    if (typeof b.password !== 'string') throw bad('bad_credentials', 'Enter your password to delete the account');
    await auth.deleteUser(c.user, b.password);
    auth.clearSessionCookie(res);
    json(res, 200, { ok: true });
  }, { unverified: true });
}
