// Shared by the server and the browser (plain ES module, no dependencies).
// Defines how the assistant delivers project files inside a chat reply, and turns a raw reply into
//   (a) a list of file operations, and (b) display text where those blocks become one-line markers.

const OPEN_RE = /<(cairn_file|cairn_edit|cairn_delete|cairn_move)\b([^>]*?)(\/?)>/g;
const ATTR_RE = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+))/g;
const PARTIAL_TAG_END = /<(?:c(?:a(?:i(?:r(?:n(?:_[a-z]*(?:\s[^>]*)?)?)?)?)?)?)?$/;

export const MARKER_RE = /^⟦cairn\|([a-z]+)\|([^|⟧]*)\|([^⟧]*)⟧$/;
export const marker = (kind, path, info = '') => `⟦cairn|${kind}|${path}|${info}⟧`;

export function countLines(s) { return s ? s.split('\n').length : 0; }

/** Safe relative path inside a project, or null. */
export function normPath(p) {
  if (typeof p !== 'string') return null;
  let s = p.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!s || s.length > 200 || /[\u0000-\u001f|⟦⟧<>"?*:]/.test(s)) return null;
  const parts = s.split('/');
  if (parts.length > 12) return null;
  for (const seg of parts) {
    if (Object.hasOwn(Object.prototype,seg) || !seg || seg === '.' || seg === '..' || seg.length > 100) return null;
  }
  if (parts[0].toLowerCase() === '.git') return null;
  return s;
}

function parseAttrs(s) {
  const o = {};
  let m;
  ATTR_RE.lastIndex = 0;
  while ((m = ATTR_RE.exec(s))) o[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return o;
}

function unwrapFence(body) {
  const t = body.replace(/^\s*\n/, '').replace(/\s+$/, '');
  const m = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1] : null;
}

function cleanContent(body) {
  let b = body.replace(/\r\n/g, '\n');
  const unwrapped = unwrapFence(b);
  if (unwrapped != null) b = unwrapped;
  else b = b.replace(/^\n/, '').replace(/\n[ \t]*$/, '');
  return b;
}

const EDIT_RE = /^[ \t]*<{5,9} ?SEARCH[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)[ \t]*={5,9}[ \t]*\r?\n((?:[\s\S]*?\r?\n)?)[ \t]*>{5,9} ?REPLACE[ \t]*$/gm;

export function parseEditBlocks(body) {
  const src = (unwrapFence(body) ?? body).replace(/\r\n/g, '\n');
  const blocks = [];
  let m;
  EDIT_RE.lastIndex = 0;
  while ((m = EDIT_RE.exec(src))) {
    blocks.push({ search: m[1].replace(/\n$/, ''), replace: m[2].replace(/\n$/, '') });
  }
  return blocks;
}

const FENCE_RE = /^```([^\n]*)\n([\s\S]*?)\n```[ \t]*$/gm;
const FILE_TOKEN = /^[\w@.+-]+(?:\/[\w@.+-]+)*\.[A-Za-z0-9]{1,10}$/;

function fencePath(info, firstLine) {
  const toks = info.trim().split(/\s+/).filter(Boolean);
  for (const t of toks) {
    const m = /^(?:path|file|filename|title)=["']?([^"'\s]+)["']?$/i.exec(t);
    if (m && normPath(m[1])) return normPath(m[1]);
  }
  if (toks[0]) {
    const c = /^[A-Za-z0-9+#-]+:(.+)$/.exec(toks[0]);
    if (c && FILE_TOKEN.test(c[1]) && normPath(c[1])) return normPath(c[1]);
    if (FILE_TOKEN.test(toks[0]) && toks[0].includes('.') && normPath(toks[0])) return normPath(toks[0]);
  }
  const fl = /^\s*(?:\/\/|#|<!--|\/\*|--)\s*(?:file(?:name)?|path)\s*:\s*([^\s*>]+)/i.exec(firstLine || '');
  if (fl && normPath(fl[1])) return normPath(fl[1]);
  return null;
}

/**
 * parseReply(raw, {streaming, allowFences, results})
 *  -> { ops, display, truncated }
 * ops: {type:'file', path, content, complete} | {type:'edit', path, blocks, complete} | {type:'delete', path} | {type:'move', from, to}
 * results (optional, by op index): {status:'created'|'updated'|'unchanged'|'edited'|'deleted'|'moved'|'failed', info}
 */
export function parseReply(raw, { streaming = false, allowFences = false, results = null } = {}) {
  const ops = [];
  const parts = [];
  let pos = 0;
  let truncated = false;
  let m;
  OPEN_RE.lastIndex = 0;
  while ((m = OPEN_RE.exec(raw))) {
    const [full, tag, attrStr, selfClose] = m;
    const attrs = parseAttrs(attrStr);
    const start = m.index;
    const bodyStart = start + full.length;
    if (start > pos) parts.push({ text: raw.slice(pos, start) });
    let end = bodyStart;
    let body = '';
    let complete = true;
    if (tag === 'cairn_file' || tag === 'cairn_edit') {
      if (selfClose) { end = bodyStart; }
      else {
        const close = `</${tag}>`;
        const ci = raw.indexOf(close, bodyStart);
        if (ci < 0) { body = raw.slice(bodyStart); end = raw.length; complete = false; if (!streaming) truncated = true; }
        else { body = raw.slice(bodyStart, ci); end = ci + close.length; }
      }
    } else {
      const close = `</${tag}>`;
      if (!selfClose && raw.startsWith(close, bodyStart)) end = bodyStart + close.length;
    }
    const path = normPath(attrs.path || attrs.name || attrs.filename || attrs.file || attrs.from || '');
    let op = null;
    if (tag === 'cairn_file') op = { type: 'file', path, content: cleanContent(body), complete, confirm: /^(true|yes|1)$/i.test(attrs.confirm || '') };
    else if (tag === 'cairn_edit') op = { type: 'edit', path, blocks: parseEditBlocks(body), complete, raw: body };
    else if (tag === 'cairn_delete') op = { type: 'delete', path: normPath(attrs.path || attrs.name || attrs.file || '') };
    else op = { type: 'move', from: normPath(attrs.from || ''), to: normPath(attrs.to || '') };
    op.index = ops.length;
    ops.push(op);
    parts.push({ op });
    pos = end;
    OPEN_RE.lastIndex = Math.max(end, OPEN_RE.lastIndex);
  }
  if (pos < raw.length) parts.push({ text: raw.slice(pos) });

  // Fallback: path-annotated fenced code blocks (only when the model ignored the tag protocol)
  if (allowFences && !ops.length) {
    const joined = parts.map(p => p.text ?? '').join('');
    const newParts = [];
    let last = 0;
    let fm;
    FENCE_RE.lastIndex = 0;
    while ((fm = FENCE_RE.exec(joined))) {
      const body = fm[2];
      const p = fencePath(fm[1], body.split('\n', 1)[0]);
      if (!p) continue;
      if (fm.index > last) newParts.push({ text: joined.slice(last, fm.index) });
      const op = { type: 'file', path: p, content: body.replace(/\r\n/g, '\n'), complete: true, index: ops.length };
      ops.push(op);
      newParts.push({ op });
      last = fm.index + fm[0].length;
    }
    if (ops.length) { if (last < joined.length) newParts.push({ text: joined.slice(last) }); parts.length = 0; parts.push(...newParts); }
  }

  // Build display text
  let display = '';
  for (const part of parts) {
    if (part.text != null) { display += part.text; continue; }
    const op = part.op;
    const res = results?.[op.index];
    let line;
    if (op.type === 'file') {
      if (!op.path) line = marker('failed', '?', 'invalid path');
      else if (!op.complete) line = marker(streaming ? 'writing' : 'failed', op.path, streaming ? String(countLines(op.content)) : 'cut off');
      else line = res ? marker(res.status, res.path || op.path, res.info || '') : marker('write', op.path, String(countLines(op.content)));
    } else if (op.type === 'edit') {
      if (!op.path) line = marker('failed', '?', 'invalid path');
      else if (!op.complete) line = marker(streaming ? 'writing' : 'failed', op.path, streaming ? 'edit' : 'cut off');
      else line = res ? marker(res.status, res.path || op.path, res.info || '') : marker('edit', op.path, String(op.blocks.length));
    } else if (op.type === 'delete') {
      line = res ? marker(res.status, op.path || '?', res.info || '') : marker('delete', op.path || '?', '');
    } else {
      line = res ? marker(res.status, op.from || '?', res.info || `→ ${op.to}`) : marker('move', op.from || '?', `→ ${op.to}`);
    }
    display += `\n\n${line}\n\n`;
  }
  if (streaming) display = display.replace(PARTIAL_TAG_END, '');
  display = display.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  return { ops, display, truncated };
}

// ───────────── line diff (used for "Changes" in the UI and for edit statistics) ─────────────
/** Returns {ops:[{t:' '|'+'|'-', s}], added, removed}. Prefix/suffix are trimmed first so typical edits stay cheap. */
export function lineDiff(a, b, { maxCells = 1_500_000 } = {}) {
  const A = a === '' ? [] : a.split('\n');
  const B = b === '' ? [] : b.split('\n');
  let p = 0;
  while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0;
  while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const midA = A.slice(p, A.length - s);
  const midB = B.slice(p, B.length - s);
  const out = [];
  for (let i = 0; i < p; i++) out.push({ t: ' ', s: A[i] });
  let added = 0;
  let removed = 0;
  const n = midA.length;
  const m = midB.length;
  if (n * m > maxCells) {
    for (const l of midA) { out.push({ t: '-', s: l }); removed++; }
    for (const l of midB) { out.push({ t: '+', s: l }); added++; }
  } else if (n === 0 || m === 0) {
    for (const l of midA) { out.push({ t: '-', s: l }); removed++; }
    for (const l of midB) { out.push({ t: '+', s: l }); added++; }
  } else {
    const w = m + 1;
    const dp = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = midA[i] === midB[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { out.push({ t: ' ', s: midA[i] }); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { out.push({ t: '-', s: midA[i++] }); removed++; }
      else { out.push({ t: '+', s: midB[j++] }); added++; }
    }
    while (i < n) { out.push({ t: '-', s: midA[i++] }); removed++; }
    while (j < m) { out.push({ t: '+', s: midB[j++] }); added++; }
  }
  for (let i = A.length - s; i < A.length; i++) out.push({ t: ' ', s: A[i] });
  return { ops: out, added, removed };
}

const LANG_BY_EXT = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', json: 'json', html: 'html', htm: 'html',
  css: 'css', scss: 'scss', py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql', md: 'markdown',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', xml: 'xml', svg: 'xml', txt: 'text', csv: 'text', lua: 'lua', dart: 'dart', vue: 'html', svelte: 'html'
};
export const langOf = (path) => LANG_BY_EXT[(path.split('.').pop() || '').toLowerCase()] || 'text';

/** How consecutive passes of one reply are joined (continue / repair passes). The server and the client use this same function. */
export function joinText(a,b) { return (a || '') + (b || ''); }
export function liveDisplay(base,raw,{projectMode=false}={}) {
  if (projectMode) raw = (raw || '').replace(/^<cairn_batch id="[a-zA-Z0-9_-]+">\r?\n[\s\S]*$/m,'…');
  return joinText(base,raw);
}

/** True while a Markdown code fence opened in `text` is still unclosed. */
function inOpenFence(text) {
  let open = '';
  for (const line of text.split('\n')) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const [, mark, info] = m;
    if (!open) { if (mark[0] === '~' || !info.includes('`')) open = mark; }
    else if (mark[0] === open[0] && mark.length >= open.length && !info.trim()) open = '';
  }
  return !!open;
}

/** True when a reply was meant to change files: a block line anywhere, or a bare tag outside a code fence (a fenced one is a quoted example). */
export function attemptedOps(raw) {
  const text = raw.replace(/\r\n/g,'\n');
  const tag = /^<cairn_(?:file|edit|delete|move) /m.exec(text);
  return /^<cairn_batch /m.test(text) || (!!tag && !inOpenFence(text.slice(0,tag.index)));
}

// Only the complete per-turn envelope may authorize file operations.
export function batchReply(raw,nonce,results=null) {
  const ordinary = {ops:[],display:raw,truncated:false};
  if (!nonce) return ordinary;
  const start = `<cairn_batch id="${nonce}">`;
  const end = '</cairn_batch>';
  const lines = raw.replace(/\r\n/g,'\n').split('\n');
  const i = lines.indexOf(start), j = lines.indexOf(end);
  if (i<0 || lines.lastIndexOf(start)!==i) return ordinary;
  const lead = lines.slice(0,i).join('\n');
  // Inline code such as `index.html` is ordinary prose. A stray project tag, or a code fence that is
  // still open, means that what follows is an example and not an instruction.
  if (/<cairn_/.test(lead) || inOpenFence(lead)) return ordinary;
  if (j<=i || lines.lastIndexOf(end)!==j || /<\/?cairn_/.test(lines.slice(j+1).join('\n')))
    return {...ordinary,truncated:true};
  const block = lines.slice(i+1,j).join('\n');
  const rest = block.replace(/^<cairn_(file|edit) path="[^"<>\n]+"(?: confirm="true")?>\n[\s\S]*?^<\/cairn_\1>[ \t]*$|^<cairn_(?:delete path="[^"<>\n]+"|move from="[^"<>\n]+" to="[^"<>\n]+")\s*\/>[ \t]*$/gm,'');
  const parsed = parseReply(block,{results});
  if (rest.trim() || !parsed.ops.length || parsed.ops.length>100 ||
      parsed.ops.length!==(block.match(/<cairn_/g)||[]).length ||
      parsed.ops.some(op=>op.complete===false || (op.type==='edit' &&
        (op.raw.replace(EDIT_RE,'').trim() || op.blocks.length!==(op.raw.match(/^<{5,9} ?SEARCH/gm)||[]).length))))
    return {...ordinary,truncated:true};
  return {...parsed,display:[lead,parsed.display.trim(),...lines.slice(j+1)].join('\n').trim()};
}
