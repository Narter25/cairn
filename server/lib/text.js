// Small text utilities shared by the context builder, planner and extractors.

/** Rough token estimate that is fair to Cyrillic/CJK (they cost more tokens per character than Latin). */
export function estimateTokens(s) {
  if (!s) return 0;
  let latin = 0, cyr = 0, cjk = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x250) latin++;
    else if (c >= 0x400 && c <= 0x4ff) cyr++;
    else cjk++;
  }
  return Math.ceil(latin / 3.6 + cyr / 2.2 + cjk / 1.2);
}

export function clip(s, max) {
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n… [${s.length - max} more characters not shown]`;
}

/** Keep the beginning and the end, drop the middle. */
export function clipMiddle(s, max) {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.65);
  const tail = max - head;
  return `${s.slice(0, head)}\n… [${s.length - max} characters omitted] …\n${s.slice(s.length - tail)}`;
}

export function words(s) {
  return (s.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || []);
}

/** Split identifiers (camelCase, snake_case) and words into search terms. */
export function terms(s) {
  const out = new Set();
  for (const w of s.match(/[\p{L}\p{N}_]{2,}/gu) || []) {
    const lw = w.toLowerCase();
    if (lw.length >= 3) out.add(lw);
    for (const p of w.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[_\s]+/)) if (p.length >= 3) out.add(p.toLowerCase());
  }
  return [...out];
}

export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* not UTF-8 */ }
  let hi = 0;
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] >= 0xc0) hi++;
  try { return new TextDecoder(hi > n * 0.08 ? 'windows-1251' : 'windows-1252').decode(buf); } catch { return buf.toString('latin1'); }
}

export function stripHtml(html) {
  return html
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/table)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ' '; } })
    .replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(signal.reason || new Error('aborted')); }, { once: true });
});
