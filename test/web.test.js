// What the browser is told about the web client: scripts requested together, and a service worker the server fills in with
// the current build id.   node --test test/web.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './helpers.js';
import { describeShell, serviceWorkerSource } from '../server/lib/shell.js';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

/** Every module main.js needs to start, found the way the browser finds them (static imports only). */
function firstScreenModules() {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(WEB, file), 'utf8');
    for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n;]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1] || m[2];
      if (spec.startsWith('.')) visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
    }
  };
  visit('js/main.js');
  return [...seen].sort();
}

describe('index.html', () => {
  it('asks for every script of the first screen at once (modulepreload), so they do not arrive one level of imports at a time', () => {
    const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
    const listed = [...html.matchAll(/<link rel="modulepreload" href="\/([^"]+)">/g)].map(m => m[1]).sort();
    assert.deepEqual(listed, firstScreenModules(), 'add or remove the modulepreload lines in web/index.html to match');
  });
  it('starts the first API calls before the scripts are ready, and api.js knows how to pick them up', () => {
    const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
    assert.ok(html.indexOf('/js/early.js') > 0 && html.indexOf('/js/early.js') < html.indexOf('rel="modulepreload"'));
    assert.match(fs.readFileSync(path.join(WEB, 'js/early.js'), 'utf8'), /\/api\/session/);
    assert.match(fs.readFileSync(path.join(WEB, 'js/api.js'), 'utf8'), /takeEarly/);
  });
});

describe('the service worker', () => {
  it('is sent with the build id and the file lists written into it', () => {
    const src = serviceWorkerSource(WEB);
    const build = /^const BUILD = "([0-9a-f]{10})";$/m.exec(src)?.[1];
    assert.ok(build, 'BUILD is filled in');
    assert.match(src, /^const STATIC = "[0-9a-f]{10}";$/m);
    const app = JSON.parse(/^const APP_FILES = (.*);$/m.exec(src)[1]);
    const files = JSON.parse(/^const STATIC_FILES = (.*);$/m.exec(src)[1]);
    for (const u of ['/', '/js/main.js', '/js/pwa.js', '/css/base.css', '/favicon.svg', '/manifest.webmanifest']) assert.ok(app.includes(u), `${u} is in the shell`);
    assert.ok(!app.includes('/sw.js') && !app.includes('/index.html'), 'the worker is not cached by itself, and the page is "/"');
    assert.ok(files.some(f => f.startsWith('/fonts/inter-')) && files.some(f => f.startsWith('/icons/')));
    assert.ok(!files.some(f => /LICENSE/i.test(f)));
    assert.doesNotMatch(src, /@build|@static|@app-files|@static-files/, 'no marker is left behind');
  });

  it('gets a new build id when a script changes, and a new files id only when a font or icon changes', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-web-'));
    try {
      fs.cpSync(WEB, copy, { recursive: true });
      const a = describeShell(copy);
      fs.appendFileSync(path.join(copy, 'js/main.js'), '\n// changed\n');
      const b = describeShell(copy);
      assert.notEqual(b.build, a.build);
      assert.equal(b.statics, a.statics, 'the typefaces are not downloaded again for a script change');
      const font = fs.readdirSync(path.join(copy, 'fonts')).find(f => f.endsWith('.woff'));
      fs.appendFileSync(path.join(copy, 'fonts', font), 'x');
      const c = describeShell(copy);
      assert.equal(c.build, b.build);
      assert.notEqual(c.statics, b.statics);
    } finally { fs.rmSync(copy, { recursive: true, force: true }); }
  });
});

describe('over HTTP', () => {
  let srv;
  before(async () => { srv = await startServer({}); });
  after(async () => { await srv.stop(); });
  it('serves /sw.js fresh every time, as script, with the build in it', async () => {
    const res = await fetch(`${srv.base}/sw.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /javascript/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal(res.headers.get('service-worker-allowed'), '/');
    assert.match(await res.text(), /^const BUILD = "[0-9a-f]{10}";$/m);
  });
});
