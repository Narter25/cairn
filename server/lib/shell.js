// The offline shell. web/sw.js needs to know which files make up the app and when they have changed, and that must never depend
// on someone remembering to bump a number. So the server reads the web folder, hashes it, and writes the result into the
// service worker it sends: a changed file means a new build id, a new build id means a new complete cache.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SKIP = /(^|\/)(\.|LICENSE|.*\.(map|md|txt)$)/i;
const hash = (parts) => { const h = crypto.createHash('sha1'); for (const p of parts) h.update(p); return h.digest('hex').slice(0, 10); };

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP.test(r)) continue;
    if (e.isDirectory()) out.push(...walk(path.join(dir, e.name), r));
    else out.push(r);
  }
  return out.sort();
}

/**
 * → { build, statics, app: ['/', '/js/main.js', …], files: ['/fonts/…', '/icons/…'] }
 * "app" is what changes with a release (pages, scripts, styles); "files" are fonts and icons, which almost never change and are
 * therefore cached separately, so a release does not make every phone download the typefaces again.
 */
export function describeShell(webRoot) {
  const app = []; const files = []; const appHash = []; const fileHash = [];
  for (const rel of walk(webRoot)) {
    // The one-time film is fetched only by the release dialog. Keep it off the PWA install path.
    if (rel === 'sw.js' || /^media\/cairn-17\.(mp4|webm|jpg)$/.test(rel)) continue;
    const url = rel === 'index.html' ? '/' : `/${rel}`;
    const data = fs.readFileSync(path.join(webRoot, rel));
    if (/^(fonts|icons)\//.test(rel)) { files.push(url); fileHash.push(rel, data); } else { app.push(url); appHash.push(rel, data); }
  }
  return { build: hash(appHash), statics: hash(fileHash), app, files };
}

let memo = { at: 0, source: '', body: '' };
/** The text of sw.js with the five marked lines filled in. Re-read at most every half minute. */
export function serviceWorkerSource(webRoot) {
  if (Date.now() - memo.at < 30_000 && memo.body) return memo.body;
  const src = fs.readFileSync(path.join(webRoot, 'sw.js'), 'utf8');
  const d = describeShell(webRoot);
  const body = src
    .replace(/^const BUILD = .*; *\/\/ @build$/m, `const BUILD = ${JSON.stringify(d.build)};`)
    .replace(/^const STATIC = .*; *\/\/ @static$/m, `const STATIC = ${JSON.stringify(d.statics)};`)
    .replace(/^const APP_FILES = .*; *\/\/ @app-files$/m, `const APP_FILES = ${JSON.stringify(d.app)};`)
    .replace(/^const STATIC_FILES = .*; *\/\/ @static-files$/m, `const STATIC_FILES = ${JSON.stringify(d.files)};`);
  memo = { at: Date.now(), source: src, body };
  return body;
}
