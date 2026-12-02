// Builds the prompt for one engine within its token budget: system prompt, project snapshot, search
// results, conversation (with a rolling summary of what no longer fits), attachments and images.
import fsp from 'node:fs/promises';
import { estimateTokens, clipMiddle, terms } from './text.js';
import * as files from './files.js';
import { buildSystem } from './prompts.js';
import { promptedReasoning } from './llm.js';
import { langOf } from '../../web/js/shared/protocol.js';

const KB = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// ───────────── relevance-based excerpting for big files ─────────────
const DEF = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:function\*?|class|interface|enum|struct|trait|impl|def|fn|func|type|module|object)\s+([A-Za-z_$][\w$]*)/;

function outline(lines) {
  const out = [];
  for (let i = 0; i < lines.length && out.length < 140; i++) {
    const m = DEF.exec(lines[i]);
    if (m) out.push(`L${i + 1} ${m[1]}`);
  }
  return out.length >= 3 ? out.join(', ') : '';
}

function chunkify(lines) {
  const chunks = [];
  let cur = [];
  let start = 0;
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    cur.push(lines[i]); size += lines[i].length + 1;
    const boundary = size > 1400 && (lines[i].trim() === '' || DEF.test(lines[i + 1] || '') || size > 2600);
    if (boundary || i === lines.length - 1) { chunks.push({ start, end: i, text: cur.join('\n'), size }); cur = []; start = i + 1; size = 0; }
  }
  return chunks;
}

/** Return `text` if it fits `maxChars`; otherwise head + the chunks that best match the query + tail. */
export function excerpt(text, query, maxChars) {
  if (text.length <= maxChars) return { text, partial: false };
  const lines = text.split('\n');
  const chunks = chunkify(lines);
  const q = terms(query || '');
  const head = chunks[0];
  const tail = chunks.length > 1 ? chunks[chunks.length - 1] : null;
  const picked = new Set([0]);
  let used = head.size;
  if (tail && used + tail.size < maxChars * 0.9) { picked.add(chunks.length - 1); used += tail.size; }
  if (q.length) {
    const df = new Map();
    const tokenized = chunks.map(c => { const set = new Set(terms(c.text)); for (const t of set) df.set(t, (df.get(t) || 0) + 1); return set; });
    const N = chunks.length;
    const scored = chunks.map((c, i) => {
      let s = 0;
      for (const t of q) if (tokenized[i].has(t)) s += Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
      return { i, s };
    }).filter(x => x.s > 0 && !picked.has(x.i)).sort((a, b) => b.s - a.s);
    for (const x of scored) {
      if (used + chunks[x.i].size > maxChars) continue;
      picked.add(x.i); used += chunks[x.i].size;
      for (const n of [x.i - 1, x.i + 1]) if (chunks[n] && !picked.has(n) && used + chunks[n].size < maxChars * 0.85) { picked.add(n); used += chunks[n].size; }
    }
  }
  if (picked.size < 3) { // no query signal: spread samples through the file
    const step = Math.max(1, Math.floor(chunks.length / 6));
    for (let i = step; i < chunks.length - 1 && used < maxChars * 0.8; i += step) if (!picked.has(i) && used + chunks[i].size < maxChars) { picked.add(i); used += chunks[i].size; }
  }
  const order = [...picked].sort((a, b) => a - b);
  const parts = [];
  const ol = outline(lines);
  if (ol) parts.push(`[Outline: ${ol}]`);
  let prevEnd = -1;
  for (const i of order) {
    const c = chunks[i];
    if (c.start > prevEnd + 1) parts.push(`… [lines ${prevEnd + 2}–${c.start} not shown] …`);
    parts.push(c.text);
    prevEnd = c.end;
  }
  if (prevEnd < lines.length - 1) parts.push(`… [lines ${prevEnd + 2}–${lines.length} not shown] …`);
  return { text: parts.join('\n'), partial: true };
}

// ───────────── project snapshot ─────────────
export function renderProject(project, { query = '', capTokens = 30000, touched = new Set() } = {}) {
  if (!project || project.empty) return '';
  const list = project.list();
  const q = terms(query);
  const lowerQ = (query || '').toLowerCase();
  const scored = list.map(f => {
    let s = 0;
    if (touched.has(f.path)) s += 50;
    const base = f.path.split('/').pop().toLowerCase();
    if (lowerQ.includes(f.path.toLowerCase()) || (base.length > 3 && lowerQ.includes(base))) s += 40;
    if (!f.binary && q.length) { const t = project.text(f.path).toLowerCase(); let hit = 0; for (const w of q) if (t.includes(w)) hit++; s += Math.min(30, (hit / q.length) * 30); }
    if (/(^|\/)(index\.html|main\.\w+|app\.\w+|package\.json|readme\.md)$/i.test(f.path)) s += 8;
    s += Math.max(0, 5 - f.lines / 200);
    return { ...f, s };
  });
  const tree = list.map(f => `- ${f.path}${f.binary ? ` (binary, ${KB(f.size)})` : ` (${f.lines} lines)`}`).join('\n');
  let left = capTokens - estimateTokens(tree) - 60;
  const shown = [];
  const hidden = [];
  for (const f of scored.filter(f => !f.binary).sort((a, b) => b.s - a.s)) {
    const full = project.text(f.path);
    const tk = estimateTokens(full);
    if (tk <= left) { shown.push(`<file path="${f.path}">\n${full}\n</file>`); left -= tk + 12; continue; }
    const allow = Math.min(left, 7000);
    if (allow > 600) {
      const ex = excerpt(full, query, allow * 3.2);
      shown.push(`<file path="${f.path}" partial="true">\n${ex.text}\n</file>`); left -= estimateTokens(ex.text) + 12;
    } else hidden.push(f.path);
  }
  return `<project version="${project.version}" files="${list.length}">\nFiles:\n${tree}\n\n${shown.join('\n\n')}${hidden.length ? `\n\n(not shown here: ${hidden.join(', ')}; the user can mention a file by name to include it)` : ''}\n</project>`;
}

export function touchedPaths(project, lastN = 2) {
  const s = new Set();
  for (const h of project.d.history.slice(-lastN)) for (const c of h.changes || []) { s.add(c.path); if (c.to) s.add(c.to); }
  return s;
}

// ───────────── history helpers ─────────────
const MARK = /⟦cairn\|([a-z]+)\|([^|⟧]*)\|([^⟧]*)⟧/g;
export function markersToPlain(t) {
  return t.replace(MARK, (_, kind, p, info) => {
    const label = { created: 'created', updated: 'updated', edited: 'edited', deleted: 'deleted', moved: 'moved', failed: 'FAILED', unchanged: 'unchanged', write: 'wrote', edit: 'edited', delete: 'deleted', move: 'moved', writing: 'writing' }[kind] || kind;
    return `[${label} ${p}${info ? ` (${info})` : ''}]`;
  });
}

function mergeAlternating(msgs) {
  const out = [];
  for (const m of msgs) {
    const last = out[out.length - 1];
    if (last && last.role === m.role && typeof last.content === 'string' && typeof m.content === 'string') last.content += `\n\n${m.content}`;
    else out.push({ ...m });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

// ───────────── loading attachments (async part) ─────────────
async function loadAttachment(uid, meta, { withImages }) {
  const out = { meta, text: '', images: [] };
  if (meta.kind === 'image' && withImages) {
    if (meta.size <= 6 * 1024 * 1024 && !/svg/.test(meta.mime)) {
      try { const buf = await files.readBuffer(uid, meta.id); out.images.push({ mime: /^image\/(png|jpe?g|webp|gif)$/.test(meta.mime) ? meta.mime : 'image/jpeg', b64: buf.toString('base64'), name: meta.name, at: meta.at, group: meta.group, label: meta.label }); } catch { /* missing */ }
    }
  } else if (meta.chars) out.text = await files.readText(uid, meta.id);
  if (meta.pages?.length && withImages) {
    for (const p of await files.pageImages(uid, meta)) { try { out.images.push({ mime: 'image/png', b64: (await fsp.readFile(p)).toString('base64'), name: `${meta.name} page` }); } catch { /* missing */ } }
  }
  return out;
}

/** Everything that needs disk access, resolved once per run before routing. */
export async function prepare({ uid, current, history }) {
  const cur = [];
  for (const m of current) cur.push(await loadAttachment(uid, m, { withImages: true }));
  const past = new Map();
  const userMsgs = history.filter(m => m.role === 'user' && m.attachments?.length);
  const recent = userMsgs.slice(-2);
  for (const um of recent) {
    const list = [];
    for (const a of um.attachments) { const meta = await files.getMeta(uid, a.id); if (meta) list.push(await loadAttachment(uid, meta, { withImages: um === recent[recent.length - 1] })); }
    past.set(um.id, list);
  }
  return { cur, past };
}

function attachmentBlock(a, query, maxChars, note = '') {
  const m = a.meta;
  const attrs = `name="${m.name}" type="${m.kind}" size="${KB(m.size)}"${m.w ? ` dimensions="${m.w}x${m.h}"` : ''}`;
  if (m.kind === 'image') return `<attachment ${attrs}>(image provided as image input${m.note ? `; note: ${m.note}` : ''})</attachment>`;
  if (m.kind === 'video') return `<attachment ${attrs}>(video file; see the sampled frames and transcript if provided)</attachment>`;
  if (!a.text) return `<attachment ${attrs}>(${m.note || 'no readable text could be extracted'})</attachment>`;
  const ex = excerpt(a.text, query, maxChars);
  const partial = ex.partial || m.truncated;
  return `<attachment ${attrs}${m.transcript ? ' transcript="true"' : ''}${partial ? ' partial="true"' : ''}>\n${ex.text}\n</attachment>`;
}

// ───────────── images ─────────────
const MAX_IMAGES = 16;
const fmtTime = (sec) => { const t = Math.max(0, Math.round(sec)); const h = Math.floor(t / 3600); const m = Math.floor((t % 3600) / 60); const x = t % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(x).padStart(2, '0')}`; };
function sampleEvenly(arr, n) {
  if (arr.length <= n) return arr;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.round((i * (arr.length - 1)) / (n - 1))]);
  return out;
}
/** A numbered list so the model can tell its image inputs apart (frames carry their timestamps). */
function describeImages(images) {
  if (!images.length) return '';
  const lines = images.map((im, i) => (im.group && im.at != null
    ? `Image ${i + 1}: video frame at ${fmtTime(im.at)}${im.label ? ` of "${im.label}"` : ''}`
    : `Image ${i + 1}: ${im.name || 'image'}`));
  return `<images note="inputs in this order">\n${lines.join('\n')}\n</images>`;
}
const isFrame = (a) => a.meta.kind === 'image' && !!a.meta.group && a.meta.at != null;

// ───────────── the builder ─────────────
/**
 * makeBuilder(ctx) returns build(entry) for llm.route().
 * ctx: { user, model, plan, tz, history (prior chat messages), text, prep, project, searchBlock, summary, voice, hasSearch }
 */
export function makeBuilder(ctx) {
  const { user, model, plan, tz, history, text, prep, project, searchBlock, summary, voice, extraTurns = [] } = ctx;
  const attachCount = prep.cur.length;
  const curImages = sampleEvenly(prep.cur.flatMap(a => a.images), MAX_IMAGES);
  const frameGroups = new Map();                       // frames of one video are announced with a single line
  for (const a of prep.cur) if (isFrame(a)) { const g = frameGroups.get(a.meta.group) || { label: a.meta.label || a.meta.group, n: 0 }; g.n++; frameGroups.set(a.meta.group, g); }
  const prevWithImages = [...history].reverse().find(m => m.role === 'user' && prep.past.get(m.id)?.some(a => a.images.length));

  return function build(entry) {
    const budget = entry.promptBudget || 30000;
    const cap = (f) => Math.floor(budget * f);
    const engine = `${entry.provider}/${entry.models[0]}`;
    let system = buildSystem({ model, user, tz, engine, protocol: plan.projectMode, voice, hasSearch: !!searchBlock, hasAttachments: attachCount > 0 });
    if (entry.reasoning === 'prompt') system += promptedReasoning(plan.effort);

    let userText = text.trim();
    if (estimateTokens(userText) > cap(0.6)) userText = clipMiddle(userText, Math.floor(cap(0.6) * 3));
    const fixed = estimateTokens(system) + estimateTokens(userText) + 40;
    if (fixed > budget) return { skip: 'prompt is larger than this engine allows' };
    let left = budget - fixed;

    // images: current message first; a follow-up question may reuse the previous turn's images
    let images = curImages;
    let followUpImages = false;
    if (!images.length && prevWithImages && userText.length < 300) { images = sampleEvenly(prep.past.get(prevWithImages.id).flatMap(a => a.images), MAX_IMAGES); followUpImages = images.length > 0; }
    let hasImages = images.length > 0;
    if (hasImages && !entry.vision) {
      if (curImages.length) return { skip: 'images need a vision-capable engine' };
      images = []; hasImages = false;
    }
    const imgBytes = images.reduce((n, i) => n + i.b64.length, 0);
    if (imgBytes > 18 * 1024 * 1024) return { skip: 'images are too large for one request' };
    left -= images.length * 700;
    if (left < 0) return { skip: 'prompt is larger than this engine allows' };

    // search results
    let extra = '';
    if (searchBlock) {
      const t = estimateTokens(searchBlock);
      const allow = Math.min(cap(0.25), left);
      extra += `\n\n${t <= allow ? searchBlock : clipMiddle(searchBlock, Math.floor(allow * 3.2)) + '\n</web_results>'}`;
      left -= Math.min(t, allow);
    }
    // current attachments
    const blocks = [];
    if (attachCount) {
      const per = Math.max(1500, Math.floor(Math.min(cap(0.45), left * 0.7) / attachCount));
      for (const a of prep.cur) {
        if (isFrame(a)) continue;                      // announced by the group line below
        const b = attachmentBlock(a, userText, per * 3.2); blocks.push(b); left -= estimateTokens(b);
      }
      for (const g of frameGroups.values()) blocks.push(`<attachment name="${g.label}" type="video" frames="${g.n}">(${g.n} frames sampled from this video are provided as image inputs in chronological order${images.length < g.n ? '; some were left out to fit the limits' : ''})</attachment>`);
      left = Math.max(left, Math.floor(budget * 0.12));
    }
    // project snapshot
    let projectBlock = '';
    if (project && !project.empty) {
      projectBlock = renderProject(project, { query: userText, capTokens: Math.max(1200, Math.min(cap(0.4), left - Math.floor(budget * 0.12))), touched: touchedPaths(project) });
      left -= estimateTokens(projectBlock);
    }
    // history (newest first until the budget is used)
    const hist = [];
    let used = 0;
    const histBudget = Math.max(Math.floor(budget * 0.12), left);
    let dropped = false;
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i];
      if (m.status === 'error' && !m.text) continue;
      let body = markersToPlain(m.text || '');
      if (m.role === 'user') {
        const pastAtt = prep.past.get(m.id);
        if (pastAtt?.length) {
          const per = 6000;
          const notes = pastAtt.map(a => (a.text && history.slice(-4).includes(m) ? attachmentBlock(a, userText, per) : `[Attached earlier: ${a.meta.name} (${a.meta.kind})]`));
          body = `${notes.join('\n')}${body ? `\n${body}` : ''}`;
        } else if (m.attachments?.length) body = `${m.attachments.map(a => `[Attached earlier: ${a.name} (${a.kind})]`).join('\n')}${body ? `\n${body}` : ''}`;
      }
      if (!body.trim()) continue;
      const t = estimateTokens(body) + 6;
      if (used + t > histBudget && hist.length >= 2) { dropped = true; break; }
      if (t > histBudget) body = clipMiddle(body, Math.floor(histBudget * 3));
      hist.unshift({ role: m.role === 'assistant' ? 'assistant' : 'user', content: body });
      used += t;
    }
    if (hist.length < history.filter(m => m.text || m.attachments?.length).length) dropped = true;
    let sys = system + extra;
    if (projectBlock) sys += `\n\n${projectBlock}`;
    if (dropped) sys += `\n\n<earlier_conversation>\n${summary ? `Summary of the earlier part of this conversation (older messages are no longer shown):\n${summary}` : 'Older messages of this conversation are not shown here because of length limits. If something important seems missing, ask the user.'}\n</earlier_conversation>`;

    const lead = followUpImages ? '(The images below are from the previous message.)\n' : '';
    const body = [blocks.join('\n\n'), describeImages(images), userText || (attachCount ? '(The user attached files without a message. Briefly say what they are and what you can do with them.)' : '')].filter(Boolean).join('\n\n');
    const content = images.length
      ? [{ type: 'text', text: lead + body }, ...images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.b64}` } }))]
      : lead + body;
    const extra2 = extraTurns.map(t => ({ role: t.role, content: t.content }));
    const messages = [{ role: 'system', content: sys }, ...mergeAlternating(hist), { role: 'user', content }, ...extra2];
    const tokens = estimateTokens(sys) + used + estimateTokens(body) + images.length * 700 + extra2.reduce((n, t) => n + estimateTokens(t.content) + 6, 0);
    return { messages, tokens, hasImages };
  };
}

export { langOf };
