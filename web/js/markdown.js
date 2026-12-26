import {mathNode,flowEdges} from './notation.js';
// Markdown → DOM, built for streaming. Model output is never passed to innerHTML (text goes through
// text nodes); only the highlighter's own escaped markup is. Unchanged leading blocks are reused between
// updates, so a long answer costs about the same to update as a short one.
import { highlight, normLang } from './highlight.js';
import { MARKER_RE } from './shared/protocol.js';
import { h, icon, copyText } from './ui.js';
import { t, register } from './i18n.js';

register({ en: { 'md.copy': 'Copy', 'md.copied': 'Copied', 'md.copy_code': 'Copy code', 'md.source': 'Source {n}' }, ru: { 'md.copy': 'Копировать', 'md.copied': 'Скопировано', 'md.copy_code': 'Копировать код', 'md.source': 'Источник {n}' } });

// ───────────── block parser ─────────────
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`\n]*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:[ \t]+|$)(.*)$/;
const TABLE_SEP = /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const indentOf = (l) => /^ */.exec(l)[0].length;

const isMarker = (l) => MARKER_RE.test(l.trim());
const startsTable = (lines, i) => i + 1 < lines.length && lines[i].includes('|') && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-') && (lines[i + 1].includes('|') || lines[i].trim().startsWith('|'));
const startsBlock = (lines, i) => {
  const l = lines[i];
  return FENCE_OPEN.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || isMarker(l) || startsTable(lines, i) || (LIST_ITEM.test(l) && !/^\s*$/.test(LIST_ITEM.exec(l)[3] || ' ') ? true : false);
};

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = []; let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; } else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** Splits text into block descriptors. Each has a `key` (its exact source + mode) used to reuse rendered DOM. */
export function parseBlocks(src, { streaming = false } = {}) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const blocks = parseLines(lines, 0, lines.length);
  // group adjacent file markers into one list
  const out = [];
  for (const b of blocks) {
    const prev = out[out.length - 1];
    if (b.type === 'marker' && prev?.type === 'markers') { prev.items.push(b); prev.key += `\n${b.key}`; } else if (b.type === 'marker') out.push({ type: 'markers', items: [b], key: b.key }); else out.push(b);
  }
  const last = out[out.length - 1];
  if (last) {
    last.last = true;
    if (streaming) { last.lenient = true; last.key += '\u0000L'; }
  }
  return out;
}

function parseLines(lines, from, to) {
  const blocks = []; let i = from;
  while (i < to) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = FENCE_OPEN.exec(line))) {
      const fence = m[2]; const indent = m[1].length; const info = m[3].trim(); const body = []; const start = i; i++;
      let closed = false;
      while (i < to) {
        const c = FENCE_CLOSE.exec(lines[i]);
        if (c && c[1][0] === fence[0] && c[1].length >= fence.length) { closed = true; i++; break; }
        body.push(indent ? lines[i].replace(new RegExp(`^ {0,${indent}}`), '') : lines[i]);
        i++;
      }
      const code = body.join('\n');
      blocks.push({ type: 'code', info, lang: info.split(/\s+/)[0] || '', code, open: !closed, key: `code\u0000${info}\u0000${closed ? 'c' : 'o'}\u0000${code}`, start });
      continue;
    }
    if (isMarker(line)) { const mm = MARKER_RE.exec(line.trim()); blocks.push({ type: 'marker', kind: mm[1], path: mm[2], info: mm[3], key: line.trim() }); i++; continue; }
    if ((m = HEADING.exec(line))) { blocks.push({ type: 'heading', level: m[1].length, text: m[2], key: `h${m[1].length}\u0000${m[2]}` }); i++; continue; }
    if (HR.test(line)) { blocks.push({ type: 'hr', key: 'hr' }); i++; continue; }
    if (QUOTE.test(line)) {
      const inner = [];
      while (i < to && QUOTE.test(lines[i])) { inner.push(QUOTE.exec(lines[i])[1]); i++; }
      // lazy continuation lines (no ">" but not a new block) stay in the quote
      while (i < to && lines[i].trim() && !startsBlock(lines, i)) { inner.push(lines[i]); i++; }
      blocks.push({ type: 'quote', children: parseLines(inner, 0, inner.length), key: `q\u0000${inner.join('\n')}` });
      continue;
    }
    if (startsTable(lines, i)) {
      const head = splitRow(line); const sep = splitRow(lines[i + 1]);
      const align = sep.map(c => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : ''));
      const start = i; i += 2; const rows = [];
      while (i < to && lines[i].trim() && lines[i].includes('|') && !FENCE_OPEN.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
      blocks.push({ type: 'table', head, align, rows, key: `t\u0000${lines.slice(start, i).join('\n')}` });
      continue;
    }
    if ((m = LIST_ITEM.exec(line)) && !HR.test(line)) {
      const r = parseList(lines, i, to);
      blocks.push(r.block); i = r.next;
      continue;
    }
    // paragraph
    const start = i; const para = [line]; i++;
    while (i < to && lines[i].trim() && !startsBlock(lines, i)) { para.push(lines[i]); i++; }
    blocks.push({ type: 'para', text: para.join('\n'), key: `p\u0000${lines.slice(start, i).join('\n')}` });
  }
  return blocks;
}

function parseList(lines, from, to) {
  const first = LIST_ITEM.exec(lines[from]);
  const base = first[1].length; const ordered = /\d/.test(first[2]); const startNum = ordered ? parseInt(first[2], 10) : 1;
  let i = from; const collected = []; let loose = false;
  while (i < to) {
    const line = lines[i];
    if (!line.trim()) {
      let j = i + 1; while (j < to && !lines[j].trim()) j++;
      if (j >= to) break;
      const ind = indentOf(lines[j]); const nm = LIST_ITEM.exec(lines[j]);
      if (ind > base || (nm && ind === base && !HR.test(lines[j]) && /\d/.test(nm[2]) === ordered)) { collected.push(''); i++; continue; }
      break;
    }
    const m = LIST_ITEM.exec(line);
    if (m && m[1].length < base) break;
    if (m && m[1].length === base && (HR.test(line) || /\d/.test(m[2]) !== ordered)) break;      // a different kind of list starts here
    if (!m && indentOf(line) <= base && collected.length && !collected[collected.length - 1].trim() ) break;   // unindented text after a blank line ends the list
    if (!m && indentOf(line) <= base && startsBlock(lines, i)) break;
    collected.push(line); i++;
  }
  // split into items at lines whose marker sits at `base`
  const items = []; let cur = null;
  for (const l of collected) {
    const m = LIST_ITEM.exec(l);
    if (m && m[1].length === base && !(cur && indentOf(l) > base)) {
      const offset = base + m[2].length + (/^[ \t]/.test(l.slice(base + m[2].length)) ? Math.min(4, /^[ \t]*/.exec(l.slice(base + m[2].length))[0].length) : 1);
      cur = { offset, lines: [m[3]], blank: false };
      items.push(cur);
    } else if (cur) {
      if (!l.trim()) { cur.lines.push(''); continue; }
      const strip = Math.min(indentOf(l), cur.offset);
      cur.lines.push(l.slice(strip));
    }
  }
  const out = items.map((it, idx) => {
    while (it.lines.length && !it.lines[it.lines.length - 1].trim()) { it.lines.pop(); if (idx < items.length - 1) loose = true; }
    let task = null;
    const tm = /^\[([ xX])\][ \t]+/.exec(it.lines[0] || '');
    if (tm) { task = tm[1] !== ' '; it.lines[0] = it.lines[0].slice(tm[0].length); }
    const children = parseLines(it.lines, 0, it.lines.length);
    if (children.filter(c => c.type === 'para').length > 1) loose = true;
    return { children, task };
  });
  return { block: { type: 'list', ordered, start: startNum, items: out, loose, key: `l\u0000${lines.slice(from, i).join('\n')}` }, next: i };
}

// ───────────── inline parser ─────────────
const SAFE_URL = /^(?:https?:\/\/|mailto:|tel:)/i;
const ESCAPABLE = /[\\`*_{}[\]()#+\-.!~|<>]/;

function findClose(s, from, delim) {
  const single = delim.length === 1;
  for (let j = from; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '`') { let n = 1; while (s[j + n] === '`') n++; const e = s.indexOf('`'.repeat(n), j + n); if (e < 0) return -1; j = e + n - 1; continue; }
    if (s.startsWith(delim, j)) {
      if (single && s[j + 1] === delim) { j++; continue; }                    // a nested ** inside *…*
      if (j === from) continue;                                                // empty emphasis
      if (/\s/.test(s[j - 1])) continue;                                       // a closer must hug its text
      if (delim[0] === '_' && /[\p{L}\p{N}]/u.test(s[j + delim.length] || '')) continue;
      return j;
    }
  }
  return -1;
}
function matchBracket(s, i, open, close) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return j;
  }
  return -1;
}
function citeNodes(nums, ctx) {
  const out = [];
  for (const n of nums) {
    const src = ctx.sources?.find(x => x.n === n);
    if (!src) return null;
    out.push(h('a', { class: 'cite', href: src.url, target: '_blank', rel: 'noopener noreferrer', title: `${src.title || ''}${src.domain ? ` — ${src.domain}` : ''}`.trim() || t('md.source', { n }) }, String(n)));
  }
  return out;
}

function inline(parent, s, ctx, lenient) {
  let i = 0; let buf = '';
  const flush = () => { if (buf) { parent.append(buf); buf = ''; } };
  while (i < s.length) {
    const c = s[i];
    if (c==='$' || (c==='\\' && ['(','['].includes(s[i+1]))) {
      const left=c==='$'?(s[i+1]==='$'?'$$':'$'):s.slice(i,i+2);
      const right=left==='\\('?'\\)':left==='\\['?'\\]':left;
      const end=s.indexOf(right,i+left.length);
      if (end>i+left.length && end-i<=800) {
        const part=s.slice(i+left.length,end);
        const node=left==='$' && (/^\s|\s$/.test(part) || /^\d+(?:\.\d+)?$/.test(part)) ? null : mathNode(part,left==='$$'||left==='\\[');
        if (node) { flush(); parent.append(node); i=end+right.length; continue; }
      }
    }
    if (c === '\\' && i + 1 < s.length && ESCAPABLE.test(s[i + 1])) { buf += s[i + 1]; i += 2; continue; }
    if (c === '\n') { flush(); parent.append(h('br')); i++; continue; }
    if (c === '`') {
      let n = 1; while (s[i + n] === '`') n++;
      const fence = '`'.repeat(n); const end = s.indexOf(fence, i + n);
      if (end < 0) {
        if (lenient && i + n < s.length) { flush(); parent.append(h('code', { class: 'ic' }, s.slice(i + n))); i = s.length; continue; }
        buf += fence; i += n; continue;
      }
      flush(); parent.append(h('code', { class: 'ic' }, s.slice(i + n, end).replace(/^ (.+) $/, '$1'))); i = end + n; continue;
    }
    if (c === '*' || c === '_' || c === '~') {
      let delim = s.startsWith(c.repeat(3), i) && c !== '~' ? c.repeat(3) : s.startsWith(c.repeat(2), i) ? c.repeat(2) : c;
      if (c === '~' && delim.length === 1) { buf += c; i++; continue; }
      const next = s[i + delim.length];
      const prev = i > 0 ? s[i - 1] : '';
      const opens = next !== undefined && !/\s/.test(next) && !(c === '_' && /[\p{L}\p{N}]/u.test(prev));
      if (opens) {
        let close = findClose(s, i + delim.length, delim);
        if (close < 0 && delim.length === 3) { delim = c.repeat(2); close = findClose(s, i + 2, delim); }
        if (close >= 0 || lenient) {
          const innerEnd = close >= 0 ? close : s.length;
          const tag = c === '~' ? 'del' : delim.length === 1 ? 'em' : 'strong';
          let el = h(tag);
          let body = s.slice(i + delim.length, innerEnd);
          if (delim.length === 3) { const strong = h('strong'); const em = h('em'); inline(em, body, ctx, lenient && close < 0); strong.append(em); el = strong; } else inline(el, body, ctx, lenient && close < 0);
          flush(); parent.append(el); i = close >= 0 ? close + delim.length : s.length; continue;
        }
      }
      buf += delim; i += delim.length; continue;
    }
    if (c === '!' && s[i + 1] === '[') {                                     // images are never fetched: show as a link
      const e = matchBracket(s, i + 1, '[', ']');
      if (e > 0 && s[e + 1] === '(') {
        const p = matchBracket(s, e + 1, '(', ')');
        if (p > 0) {
          const alt = s.slice(i + 2, e); const url = s.slice(e + 2, p).trim().split(/\s+/)[0];
          flush();
          parent.append(SAFE_URL.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'img-link' }, alt || url) : (alt || ''));
          i = p + 1; continue;
        }
      }
    }
    if (c === '[') {
      const e = matchBracket(s, i, '[', ']');
      if (e > 0) {
        const label = s.slice(i + 1, e);
        if (s[e + 1] === '(') {
          const p = matchBracket(s, e + 1, '(', ')');
          if (p > 0) {
            let url = s.slice(e + 2, p).trim(); const tm = /^(\S+)\s+["'](.*)["']$/.exec(url); let title = '';
            if (tm) { url = tm[1]; title = tm[2]; }
            url = url.replace(/^<|>$/g, '');
            flush();
            if (SAFE_URL.test(url)) { const a = h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title }); inline(a, label, { ...ctx, noLinks: true }, false); parent.append(a); } else inline(parent, label, ctx, false);
            i = p + 1; continue;
          }
          if (lenient && s.indexOf(')', e) < 0) { flush(); inline(parent, label, ctx, false); i = s.length; continue; }   // half-streamed link: show its text only
        }
        const nums = /^\d{1,2}(?:\s*[,，]\s*\d{1,2})*$/.test(label) ? label.split(/\s*[,，]\s*/).map(Number) : null;
        if (nums && ctx.sources?.length) {
          const nodes = citeNodes(nums, ctx);
          if (nodes) { flush(); const sup = h('sup', { class: 'cites' }, nodes); parent.append(sup); i = e + 1; continue; }
        }
      }
    }
    if (c === '<') {
      const m = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i.exec(s.slice(i));
      if (m) { flush(); parent.append(h('a', { href: m[1], target: '_blank', rel: 'noopener noreferrer' }, m[1])); i += m[0].length; continue; }
    }
    if ((c === 'h' || c === 'H') && !ctx.noLinks && (i === 0 || /[\s(\[{"'«]/.test(s[i - 1]))) {
      const m = /^https?:\/\/[^\s<>]+/i.exec(s.slice(i));
      if (m) {
        let url = m[0];
        while (/[.,;:!?'"»”)\]]$/.test(url) && !(url.endsWith(')') && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length)) url = url.slice(0, -1);
        if (url.length > 8) { flush(); parent.append(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url)); i += url.length; continue; }
      }
    }
    buf += c; i++;
  }
  flush();
}

// ───────────── block renderers ─────────────
const LANG_NAMES = { js: 'JavaScript', javascript: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX', py: 'Python', python: 'Python', html: 'HTML', css: 'CSS', scss: 'SCSS', json: 'JSON', bash: 'Shell', sh: 'Shell', shell: 'Shell', zsh: 'Shell', sql: 'SQL', yaml: 'YAML', yml: 'YAML', md: 'Markdown', markdown: 'Markdown', go: 'Go', rust: 'Rust', rs: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', c: 'C', cpp: 'C++', csharp: 'C#', cs: 'C#', php: 'PHP', ruby: 'Ruby', rb: 'Ruby', xml: 'XML', svg: 'SVG', diff: 'Diff', toml: 'TOML', dockerfile: 'Dockerfile', text: 'Text', txt: 'Text' };
const HIGHLIGHT_LIMIT_STREAMING = 600;      // lines; longer open blocks are coloured once they are complete

function codeHtml(b) {
  const lines = b.code ? b.code.split('\n').length : 0;
  const lang = normLang(b.lang);
  if (b.open && lines > HIGHLIGHT_LIMIT_STREAMING) return null;
  if (lines > 4000) return null;
  return highlight(b.code, lang);
}
function renderCode(b) {
  const tag = (b.lang || '').toLowerCase();
  const label = LANG_NAMES[tag] || (b.lang ? b.lang : t('md.copy_code'));
  const codeEl = h('code', { class: 'hl' });
  const html = codeHtml(b);
  if (html == null) codeEl.textContent = b.code; else codeEl.innerHTML = html;
  const btn = h('button', { type: 'button', class: 'code-copy', title: t('md.copy_code'), 'aria-label': t('md.copy_code') }, icon('copy', { size: 15 }), h('span', null, t('md.copy')));
  let timer = 0;
  btn.addEventListener('click', async () => {
    const el = btn.closest('.code-block');
    if (await copyText(el?._code ?? b.code)) {
      btn.classList.add('done'); btn.replaceChildren(icon('check', { size: 15 }), h('span', null, t('md.copied')));
      clearTimeout(timer); timer = setTimeout(() => { btn.classList.remove('done'); btn.replaceChildren(icon('copy', { size: 15 }), h('span', null, t('md.copy'))); }, 1600);
    }
  });
  const el = h('div', { class: 'code-block', dataset: { lang: tag } }, h('div', { class: 'code-head' }, h('span', { class: 'code-lang' }, label), btn), h('pre', null, codeEl));
  el._code = b.code;
  return el;
}
function updateCode(el, b) {
  const codeEl = el.querySelector('code');
  const html = codeHtml(b);
  if (html == null) codeEl.textContent = b.code; else codeEl.innerHTML = html;
  el._code = b.code;
}

function renderTable(b, ctx, lenient) {
  const cell = (tag, text, i) => { const c = h(tag); if (b.align[i]) c.style.textAlign = b.align[i]; inline(c, text, ctx, lenient); return c; };
  return h('div', { class: 'table-wrap' }, h('table', null,
    h('thead', null, h('tr', null, b.head.map((x, i) => cell('th', x, i)))),
    h('tbody', null, b.rows.map(r => h('tr', null, b.head.map((_, i) => cell('td', r[i] ?? '', i)))))));
}

function renderList(b, ctx, lenient, last) {
  const el = h(b.ordered ? 'ol' : 'ul', { class: b.items.some(x => x.task !== null) ? 'tasks' : '' });
  if (b.ordered && b.start !== 1) el.setAttribute('start', String(b.start));
  b.items.forEach((it, idx) => {
    const li = h('li', { class: it.task !== null ? 'task' : '' });
    if (it.task !== null) li.append(h('span', { class: ['box', it.task && 'on'], 'aria-hidden': 'true' }, it.task ? icon('check', { size: 12, stroke: 3 }) : null), h('span', { class: 'sr-only' }, it.task ? '[x]' : '[ ]'));
    const kids = it.children;
    kids.forEach((k, ki) => {
      const isLast = last && idx === b.items.length - 1 && ki === kids.length - 1;
      if (k.type === 'para' && !b.loose) { const span = h('span', { class: 'li-text' }); inline(span, k.text, ctx, lenient && isLast); li.append(span); } else li.append(renderBlock(k, ctx, lenient && isLast));
    });
    el.append(li);
  });
  return el;
}

function renderBlock(b, ctx, lenient = false) {
  switch (b.type) {
    case 'para': { const p = h('p'); inline(p, b.text, ctx, lenient); return p; }
    case 'heading': { const el = h(`h${Math.min(6, b.level)}`, { class: `md-h${b.level}` }); inline(el, b.text, ctx, lenient); return el; }
    case 'code': {
      if (!b.open && b.lang==='mermaid') {
        const edges=flowEdges(b.code);
        if (edges) return h('figure',{class:'md-flow'},edges.map(([a,z])=>h('div',null,h('span',null,a),' → ',h('span',null,z))),
          h('details',null,h('summary',null,'Mermaid'),renderCode(b)));
      }
      return renderCode(b);
    }
    case 'hr': return h('hr');
    case 'quote': { const q = h('blockquote'); b.children.forEach((c, i) => q.append(renderBlock(c, ctx, lenient && i === b.children.length - 1))); return q; }
    case 'list': return renderList(b, ctx, lenient, true);
    case 'table': return renderTable(b, ctx, lenient);
    case 'markers': {
      const g = h('div', { class: 'marker-group' });
      for (const m of b.items) { const el = ctx.marker?.({ kind: m.kind, path: m.path, info: m.info, streaming: !!ctx.streaming }) || fallbackMarker(m); g.append(el); }
      return g;
    }
    default: return h('div');
  }
}
function fallbackMarker(m) { return h('div', { class: `marker-card ${m.kind}` }, h('span', { class: 'marker-kind' }, m.kind), ' ', h('code', null, m.path), m.info ? ` ${m.info}` : ''); }

// ───────────── public API ─────────────
/**
 * One-shot render → DocumentFragment (history, shared view).
 * opts: { sources: [{n,title,url,domain}], marker({kind,path,info,streaming}) → Element }
 */
export function renderMarkdown(text, opts = {}) {
  const frag = document.createDocumentFragment();
  for (const b of parseBlocks(text || '', {})) frag.append(renderBlock(b, opts, false));
  return frag;
}

/**
 * Incremental renderer: const md = new MarkdownView(el, { sources, marker }); md.set(fullText, { streaming: true }) on every
 * delta (call it once per animation frame). Blocks whose source did not change keep their DOM nodes.
 */
export class MarkdownView {
  constructor(root, opts = {}) {
    this.root = root; this.opts = opts; this.items = [];
    root.classList.add('md');
  }
  setOptions(o) { Object.assign(this.opts, o); }
  set(text, { streaming = false } = {}) {
    const ctx = { ...this.opts, streaming };
    const blocks = parseBlocks(text || '', { streaming });
    let i = 0;
    while (i < blocks.length && i < this.items.length && this.items[i].key === blocks[i].key) i++;
    // an open code block that grew keeps its element (and its scroll position)
    if (i < blocks.length && i < this.items.length && blocks[i].type === 'code' && this.items[i].type === 'code' && this.items[i].lang === blocks[i].lang && this.items[i].open && blocks[i].open && i === this.items.length - 1 && i === blocks.length - 1) {
      updateCode(this.items[i].el, blocks[i]);
      this.items[i] = { ...blocks[i], el: this.items[i].el };
      this.root.classList.toggle('streaming', streaming);
      return;
    }
    for (let k = this.items.length - 1; k >= i; k--) this.items[k].el.remove();
    this.items.length = i;
    for (let k = i; k < blocks.length; k++) {
      const el = renderBlock(blocks[k], ctx, !!blocks[k].lenient);
      this.root.append(el);
      this.items.push({ ...blocks[k], el });
    }
    this.root.classList.toggle('streaming', streaming);
  }
  clear() { this.root.replaceChildren(); this.items = []; }
}

/** The reply as plain Markdown for "Copy": file markers become short readable lines. */
export function replyToCopyText(text) {
  return String(text || '').replace(/^⟦cairn\|([a-z]+)\|([^|⟧]*)\|([^⟧]*)⟧$/gm, (_, kind, path, info) => `[${kind}: ${path}${info && !/^\d+$/.test(info) ? ` ${info}` : ''}]`).replace(/\n{3,}/g, '\n\n').trim();
}
/** The reply without file markers (read-aloud, titles). */
export const stripMarkers = (text) => String(text || '').replace(/^⟦cairn\|[^⟧]*⟧$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
