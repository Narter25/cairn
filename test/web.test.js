// What the browser is told about the web client: scripts requested together, and a service worker the server fills in with
// the current build id.   node --test test/web.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { startServer } from './helpers.js';
import { describeShell, serviceWorkerSource } from '../server/lib/shell.js';
import { dayPart, isWeekend, variantIds, pickGreeting, tidyGreeting, VARIANTS, FIRST_VISIT } from '../web/js/greeting.js';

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

// ───────────── the home greeting (web/js/greeting.js, texts in web/js/views/shell.js) ─────────────
describe('the home greeting', () => {
  const at = (h, m = 0, day = 10) => new Date(2026, 11, day, h, m);            // local time; 10 Dec 2026 is a Thursday, 12 and 13 Dec are the weekend
  const sources = () => {
    const [en, ru] = fs.readFileSync(path.join(WEB, 'js/views/shell.js'), 'utf8').split(/\n  ru: \{/);
    const texts = (src) => Object.fromEntries([...src.matchAll(/'shell\.greet_([a-z0-9_]+)': '((?:[^'\\]|\\.)*)'/g)].map(m => [m[1], m[2]]));
    return { en: texts(en), ru: texts(ru) };
  };

  it('names the part of the day for every hour: night 23–05, morning 06–11, afternoon 12–17, evening 18–22', () => {
    const want = [
      'night', 'night', 'night', 'night', 'night', 'night',                                        // 00–05
      'morning', 'morning', 'morning', 'morning', 'morning', 'morning',                            // 06–11
      'afternoon', 'afternoon', 'afternoon', 'afternoon', 'afternoon', 'afternoon',                // 12–17
      'evening', 'evening', 'evening', 'evening', 'evening',                                       // 18–22
      'night'                                                                                      // 23
    ];
    assert.equal(want.length, 24);
    for (let hr = 0; hr < 24; hr++) {
      assert.equal(dayPart(at(hr, 0)), want[hr], `${hr}:00`);
      assert.equal(dayPart(at(hr, 59)), want[hr], `${hr}:59`);
    }
  });

  it('switches exactly at 06:00, 12:00, 18:00 and 23:00', () => {
    assert.deepEqual([dayPart(at(5, 59)), dayPart(at(6, 0))], ['night', 'morning']);
    assert.deepEqual([dayPart(at(11, 59)), dayPart(at(12, 0))], ['morning', 'afternoon']);
    assert.deepEqual([dayPart(at(17, 59)), dayPart(at(18, 0))], ['afternoon', 'evening']);
    assert.deepEqual([dayPart(at(22, 59)), dayPart(at(23, 0))], ['evening', 'night']);
    assert.equal(dayPart(at(0, 0)), 'night', 'just after midnight is not "afternoon" any more');
    assert.equal(dayPart(at(3, 30)), 'night');
  });

  it('has 5–7 variants for every part of the day, 2–3 for the weekend and one for a first visit, in both languages', () => {
    const { en, ru } = sources();
    for (const [pool, count] of Object.entries(VARIANTS)) {
      assert.ok(pool === 'weekend' ? count >= 2 && count <= 3 : count >= 5 && count <= 7, `${pool}: ${count} variants`);
      for (const [lang, dict] of [['en', en], ['ru', ru]]) {
        const have = Object.keys(dict).filter(k => k.startsWith(`${pool}_`)).sort();
        assert.deepEqual(have, Array.from({ length: count }, (_, i) => `${pool}_${i + 1}`).sort(), `${lang}: shell.greet_${pool}_<n>`);
      }
    }
    assert.equal(FIRST_VISIT.key, 'shell.greet_first');
    assert.ok(en.first && ru.first);
    assert.equal(Object.keys(en).length, Object.keys(ru).length, 'both languages are in step');
  });

  it('writes warm, short lines that read well without a name and carry no gendered forms in Russian', () => {
    const { en, ru } = sources();
    for (const [lang, dict] of [['en', en], ['ru', ru]]) {
      const all = Object.entries(dict);
      assert.equal(new Set(all.map(([, v]) => v)).size, all.length, `${lang}: no two variants are the same`);
      for (const [id, text] of all) {
        const bare = tidyGreeting(text.replaceAll('{name}', ''));
        assert.ok(text.length <= 60, `${lang} ${id} is short`);
        assert.match(bare, /^[\p{L}]/u, `${lang} ${id} without a name: "${bare}"`);
        assert.doesNotMatch(bare, /\s,|,\s*[!?.…]|,$|\s{2}|\{|\}/u, `${lang} ${id} without a name: "${bare}"`);
        assert.match(bare, /[\p{L}!?.…]$/u, `${lang} ${id} ends cleanly: "${bare}"`);
        if (lang === 'ru') assert.doesNotMatch(text, /(^|[^а-яё])(рад|рада|готов|готова|сам|сама|должен|должна)([^а-яё]|$)/iu, `ru ${id} uses a form that has a gender`);
      }
    }
    assert.equal(tidyGreeting('Good morning, '), 'Good morning');
    assert.equal(tidyGreeting('Что строим сегодня, ?'), 'Что строим сегодня?');
    assert.equal(tidyGreeting('Hello, . What’s next?'), 'Hello. What’s next?');
    assert.equal(tidyGreeting('Good morning, Ada'), 'Good morning, Ada', 'a name is left alone');
  });

  it('draws from the part of the day, adds the weekend lines on Saturday and Sunday, and keeps the night quiet', () => {
    const ids = (d) => variantIds(d);
    assert.deepEqual(ids(at(9)), ['morning_1', 'morning_2', 'morning_3', 'morning_4', 'morning_5', 'morning_6']);
    assert.equal(isWeekend(at(9, 0, 10)), false);
    assert.equal(isWeekend(at(9, 0, 12)), true);                      // Saturday
    assert.equal(isWeekend(at(9, 0, 13)), true);                      // Sunday
    assert.deepEqual(ids(at(9, 0, 12)).slice(-3), ['weekend_1', 'weekend_2', 'weekend_3']);
    assert.equal(ids(at(14, 0, 13)).length, VARIANTS.afternoon + VARIANTS.weekend);
    assert.ok(!ids(at(2, 0, 12)).some(id => id.startsWith('weekend')), 'a Saturday night greeting stays a night greeting');
    assert.ok(!ids(at(23, 30, 13)).some(id => id.startsWith('weekend')));
    assert.ok(!ids(at(9, 0, 11)).some(id => id.startsWith('weekend')), 'Friday is not the weekend');
  });

  it('never shows the variant of the last showing, and reaches every variant over time', () => {
    for (const day of [10, 12]) {
      for (const hr of [3, 8, 14, 20]) {
        const when = at(hr, 0, day);
        const pool = variantIds(when);
        const reached = new Set();
        for (const last of [null, ...pool]) {
          for (let i = 0; i < 50; i++) {
            const g = pickGreeting({ date: when, last, random: () => i / 50 });
            assert.notEqual(g.id, last, `${hr}h day ${day}`);
            assert.ok(pool.includes(g.id));
            assert.equal(g.key, `shell.greet_${g.id}`);
            assert.equal(g.part, dayPart(when));
            reached.add(g.id);
          }
        }
        assert.deepEqual([...reached].sort(), [...pool].sort(), `every variant of ${hr}h day ${day} can appear`);
      }
    }
    assert.ok(pickGreeting({ date: at(9), random: () => 1 }).id, 'a random() of exactly 1 does not run off the end');
    assert.equal(pickGreeting({ date: at(9), random: () => 0 }).id, 'morning_1');
  });

  it('uses the one first-visit line when there are no chats yet, whatever was shown before', () => {
    for (const last of [null, 'morning_2', 'first']) {
      const g = pickGreeting({ date: at(9), firstVisit: true, last });
      assert.equal(g.id, 'first');
      assert.equal(g.key, 'shell.greet_first');
      assert.equal(g.part, 'morning');
    }
  });

  it('is used by the home screen, which keeps one variant per showing and remembers it through store()', () => {
    const home = fs.readFileSync(path.join(WEB, 'js/views/home.js'), 'utf8');
    assert.match(home, /from '\.\.\/greeting\.js'/);
    assert.match(home, /pickGreeting\(/);
    assert.match(home, /store\.set\(GREET_KEY/);
    assert.doesNotMatch(home, /function dayPart/, 'the part-of-day logic lives in greeting.js only');
    assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'js/greeting.js'), 'utf8'), /document|window|localStorage|^import /m, 'greeting.js has no DOM and no imports');
  });
});

// ───────────── bottom navigation and the Artifacts screen ─────────────

/** What the web modules need from a browser just to be imported. state.js starts timers, so the child ends itself. */
const BROWSER_STUB = `
const noop = () => {};
const el = () => new Proxy(function () {}, { get: (_, k) => (k === 'classList' ? { add: noop, remove: noop, toggle: noop, contains: () => false } : k === 'style' ? { setProperty: noop } : k === 'dataset' ? {} : noop), apply: () => el() });
const mem = new Map();
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop, addListener: noop, removeListener: noop }),
  localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
  location: { pathname: '/', search: '', hash: '', href: 'http://x/', origin: 'http://x', protocol: 'http:' },
  history: { pushState: noop, replaceState: noop },
  document: { documentElement: el(), body: el(), createElement: () => el(), createElementNS: () => el(), addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [], hidden: false, visibilityState: 'visible', cookie: '' },
  addEventListener: noop, removeEventListener: noop, requestAnimationFrame: (f) => setTimeout(f, 0)
});
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US', languages: ['en-US'], userAgent: 'node', onLine: true }, configurable: true });
`;

/** Runs an async function body in a child process under that stub; `load('js/state.js')` imports a web module. Returns what the body returns. */
function underBrowserStub(body) {
  const script = `${BROWSER_STUB}
const load = (f) => import(new URL(f, ${JSON.stringify(pathToFileURL(WEB + path.sep).href)}).href);
const out = await (async () => { ${body} })();
console.log('RESULT ' + JSON.stringify(out)); process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout.split('\n').find(l => l.startsWith('RESULT ')).slice(7));
}

/** The rules of a stylesheet whose selector starts with `prefix`, as { selector, body }. */
function cssRules(css, prefix) {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(m => ({ selector: m[1].trim(), body: m[2] }))
    .filter(r => r.selector.split(',').some(sel => sel.trim().startsWith(prefix)));
}

describe('Updated model families and chat appearance', () => {
  it('renders exactly four original 9px diamonds on every profile, filling only its tier', () => {
    const result = underBrowserStub(`
      const { gems } = await load('js/views/models.js');
      class Tag {
        constructor(name) { this.name=name; this.children=[]; }
        setAttribute(k,v) { this[k]=String(v); }
        append(el) { this.children.push(el); }
      }
      globalThis.Node=Tag;
      document.createElement = name => new Tag(name);
      document.createElementNS = (_,name) => new Tag(name);
      return [1,2,3,4].map(tier => gems(tier).children.map(s =>
        [s.name, s.width, s.height, s.viewBox, s.class, s.children[0].d]));`);
    for (let tier=1;tier<=4;tier++) {
      assert.deepEqual(result[tier-1], [1,2,3,4].map(i =>
        ['svg','9','9','0 0 10 10', i<=tier ? 'on' : 'off', 'M5 .7 9.3 5 5 9.3.7 5Z']));
    }
    const css = fs.readFileSync(path.join(WEB,'css/chat.css'),'utf8');
    assert.match(css,/\.gems svg\.on \{ fill: var\(--accent\); stroke: var\(--accent\);/);
    assert.match(css,/\.mp-top \.gems \{ gap: 0;/);
  });
  it('uses the exact previous model and effort without changing the current family default', () => {
    const r = underBrowserStub(`
      const { S, currentModelId, currentEffort, modelLabel, quotaView } = await load('js/state.js');
      S.models = [{id:'quartz-1.7',family:'quartz',version:'1.7',label:'Quartz 1.7'}];
      S.previousModels = [{id:'quartz-1.5',family:'quartz',version:'1.5',label:'Quartz 1.5',efforts:['auto','high'],limit:60}];
      S.user = {settings:{model:'quartz-1.5',effort:'high'}};
      const id = currentModelId(null);
      return [id, currentEffort(id), currentModelId({model:'quartz'}), modelLabel('opal-1'),
        modelLabel(id), quotaView(id).remaining, modelLabel('unknown-internal-name')];`);
    assert.deepEqual(r,['quartz-1.5','high','quartz-1.7','Opal 1','Quartz 1.5',60,'Cairn']);
  });
  it('mirrors live charges and refunds across the current and previous tabs only within a family', () => {
    const r=underBrowserStub(`
      const { S, setQuota, quotaView }=await load('js/state.js');
      const versions=['1.7','1.6','1.5','1'].map(v=>({id:'opal-'+v,family:'opal'}));
      S.models=[versions[0],{id:'quartz-1.7',family:'quartz'}];
      S.previousModels=versions.slice(1);
      setQuota({model:'quartz-1.7',used:2,remaining:58,limit:60});
      const q={model:'opal-1.5',used:3,remaining:0,limit:3,resetsAt:5000};
      setQuota(q);
      const spent=versions.every(m=>S.quota[m.id].model===m.id && quotaView(m.id,4500).blocked);
      setQuota({...q,model:'opal-1.7',used:2,remaining:1});
      return [spent,versions.map(m=>quotaView(m.id,4500).remaining),
        versions.map(m=>quotaView(m.id,5000).remaining),quotaView('quartz-1.7').remaining];`);
    assert.deepEqual(r,[true,[1,1,1,1],[3,3,3,3],58]);
  });
  it('follows the same family on a new turn and keeps old message labels intact', () => {
    const r = underBrowserStub(`
      const { S, currentModelId, modelLabel } = await load('js/state.js');
      S.models = ['quartz', 'topaz', 'opal'].map(family => ({ family, version: '1.7', id: family + '-1.7' }));
      S.user = { settings: { model: 'opal-1.6' } };
      return [currentModelId(null), currentModelId({ model: 'topaz-1.6' }), modelLabel('topaz-1.6')];
    `);
    assert.deepEqual(r, ['opal-1.7', 'topaz-1.7', 'Topaz 1.6']);
  });
  it('retains the original amber accents and limits the landscape to new chats', () => {
    const css = fs.readFileSync(path.join(WEB, 'css/base.css'), 'utf8');
    assert.deepEqual([...css.matchAll(/--accent: (#[A-F0-9]{6});/g)].map(m => m[1]), ['#E39A0B', '#F5B83D', '#F5B83D']);
    const app = fs.readFileSync(path.join(WEB, 'css/app.css'), 'utf8');
    assert.match(app, /:root\[data-chat-background="off"\] \.home::before \{ content: none;/);
    assert.match(app, /\.home\.sending::before \{ opacity: 0;/);
    assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'css/chat.css'), 'utf8'), /ridge\.svg/);
  });
});

describe('the bottom navigation and the Artifacts screen', () => {
  it('has a /artifacts route, keeps the other routes as they were, and orders the tabs Home, Chats, Artifacts, Settings', () => {
    const r = underBrowserStub(`
      const { parseRoute } = await load('js/state.js');
      const { TABS, tabOfRoute } = await load('js/views/tabbar.js');
      return {
        routes: ['/artifacts', '/artifacts/', '/', '/c/abc_1', '/s/tok-9', '/artifactsx', '/artifacts/1'].map(p => parseRoute(p)),
        TABS, tabs: [{ name: 'home' }, { name: 'chat', id: 'x' }, { name: 'artifacts' }, { name: 'shared', token: 't' }].map(tabOfRoute)
      };`);
    assert.deepEqual(r.routes, [
      { name: 'artifacts' }, { name: 'artifacts' }, { name: 'home' }, { name: 'chat', id: 'abc_1' }, { name: 'shared', token: 'tok-9' }, { name: 'home' }, { name: 'home' }
    ]);
    assert.deepEqual(r.TABS, ['home', 'chats', 'artifacts', 'settings']);
    assert.deepEqual(r.tabs, [0, 1, 2, -1], 'a chat belongs to the Chats tab, a shared page to none');
  });

  it('lists the chats that have a project, newest change first, without touching the list it was given', () => {
    const r = underBrowserStub(`
      const { artifactChats } = await load('js/views/artifacts.js');
      const list = [
        { id: 'a', project: true, updatedAt: 10 }, { id: 'b', project: false, updatedAt: 99 }, { id: 'c', project: true, updatedAt: 30 },
        { id: 'd', updatedAt: 50 }, { id: 'e', project: 'yes', updatedAt: 60 }, { id: 'f', project: true }
      ];
      const copy = JSON.stringify(list);
      return { ids: artifactChats(list).map(c => c.id), untouched: JSON.stringify(list) === copy };`);
    assert.deepEqual(r.ids, ['c', 'a', 'f']);
    assert.equal(r.untouched, true);
  });

  it('opens the project preview once: the intent is for one chat and is used up by the first mount', () => {
    const r = underBrowserStub(`
      const { openProjectOf, takeProjectIntent } = await load('js/state.js');
      const none = takeProjectIntent('a');
      openProjectOf('a');
      const other = takeProjectIntent('b');          // another chat: no, and the intent is gone
      const gone = takeProjectIntent('a');
      openProjectOf('a');
      const hit = takeProjectIntent('a');
      const again = takeProjectIntent('a');
      return { none, other, gone, hit, again };`);
    assert.deepEqual(r, { none: false, other: false, gone: false, hit: true, again: false });
    const chat = fs.readFileSync(path.join(WEB, 'js/views/chat.js'), 'utf8');
    assert.match(chat, /takeProjectIntent\(chatId\)/);
    assert.match(chat, /openPanel\(\{ tab: 'preview' \}\)/);
    const art = fs.readFileSync(path.join(WEB, 'js/views/artifacts.js'), 'utf8');
    assert.match(art, /openProjectOf\(c\.id\); navigate\(urls\.chatPath\(c\.id\)\)/);
    assert.match(art, /saveAs\(urls\.projectZip\(c\.id\)/);
    assert.doesNotMatch(art, /api\.(get|post)|fetch\(/, 'the screen makes no requests of its own');
  });

  it('has every text in English and Russian, and every key the two modules ask for exists in both', () => {
    const files = ['js/views/tabbar.js', 'js/views/artifacts.js'].map(f => ({ f, src: fs.readFileSync(path.join(WEB, f), 'utf8') }));
    const keys = (block) => [...block.matchAll(/'([a-z_]+\.[a-z_]+)':/g)].map(m => m[1]).sort();
    for (const { f, src } of files) {
      const [en, ru] = src.split(/\n  ru: \{/);
      assert.deepEqual(keys(ru), keys(en), `${f}: en and ru have the same keys`);
      assert.ok(keys(en).length >= 5, `${f} registers its strings`);
    }
    const used = new Set(['bucket.today', 'bucket.yesterday', ...['home', 'chats', 'artifacts', 'settings'].map(k => `nav.${k}`)]);
    for (const { src } of files) for (const m of src.matchAll(/\bt\(\s*'([a-z_]+\.[a-z_]+)'/g)) used.add(m[1]);
    const missing = underBrowserStub(`
      const { setLang, t } = await load('js/i18n.js');
      await load('js/views/shell.js'); await load('js/views/tabbar.js'); await load('js/views/artifacts.js');
      const bad = [];
      for (const lang of ['en', 'ru']) { setLang(lang); for (const k of ${JSON.stringify([...used])}) if (t(k) === k) bad.push(lang + ':' + k); }
      return bad;`);
    assert.deepEqual(missing, []);
  });

  it('keeps home, chats, artifacts and settings available in the sidebar and the home dock', () => {
    const shell = fs.readFileSync(path.join(WEB, 'js/views/shell.js'), 'utf8');
    assert.match(shell, /h\('div', \{ class: 'shell-main' \}, topbar, content, tabbar\.el\)/);
    assert.match(shell, /tabbar\.destroy\(\)/);
    for(const text of ["go('/artifacts')","go('/')","openSettings()","class: 'sb-search'"]) assert.ok(shell.includes(text),text);
    const css = fs.readFileSync(path.join(WEB, 'css/nav.css'), 'utf8');
    assert.doesNotMatch(css,/\.shell-content\s*\{\s*--safe-b: 0/);
    assert.match(css,/html\.kb-open \.tabbar \{ display: none/);
    assert.match(css,/\.tabbar-indicator[^}]+translate3d/);
    assert.match(fs.readFileSync(path.join(WEB, 'js/views/tabbar.js'), 'utf8'),/prefers-reduced-motion: reduce/);
    assert.match(css,/data-perf="low".+\.tabbar-indicator/);
    const states=underBrowserStub(`
      const {dockSelection}=await load('js/views/tabbar.js');
      return ['home','artifacts','chat','share','login'].map(name =>
        [[false,false],[true,false],[true,true],[false,true]].map(args=>dockSelection({name},...args)));`);
    assert.deepEqual(states,[[0,1,3,3],[2,1,3,3],...Array.from({length:3},()=>[-1,-1,-1,-1])]);
  });

  it('links nav.css last and has no inline script or external request for it', () => {
    const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
    const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m => m[1]);
    assert.equal(sheets.at(-1), '/css/nav.css');
    assert.ok(fs.existsSync(path.join(WEB, 'css/nav.css')));
    assert.doesNotMatch(fs.readFileSync(path.join(WEB, 'css/nav.css'), 'utf8'), /@import|url\(\s*['"]?https?:/);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/, 'the page has no inline script (CSP)');
  });
});

// ───────────── system bars, side insets and the remembered page colour (Android shell + the page) ─────────────

const ANDROID = path.join(WEB, '..', 'android', 'app', 'src', 'main');
const readAndroid = (rel) => fs.readFileSync(path.join(ANDROID, rel), 'utf8');

describe('side insets and system bars', () => {
  it('lets the page clear a side navigation bar and a camera cut-out: --safe-l/--safe-r take the larger of env() and what the app reports', () => {
    const base = fs.readFileSync(path.join(WEB, 'css/base.css'), 'utf8');
    assert.match(base, /--safe-l: max\(env\(safe-area-inset-left, 0px\), var\(--cairn-sal, 0px\)\)/);
    assert.match(base, /--safe-r: max\(env\(safe-area-inset-right, 0px\), var\(--cairn-sar, 0px\)\)/);
    const app = fs.readFileSync(path.join(WEB, 'css/app.css'), 'utf8');
    assert.match(app, /\.shell-content \{[^}]*padding: 0 var\(--safe-r\) 0 var\(--safe-l\)/, 'the composer and the screens sit inside the safe area');
    assert.match(app, /\.shell\[data-sb="open"\] \.shell-content \{ padding-left: 0; \}/, 'a docked sidebar already clears the left edge');
    assert.match(app, /\.topbar \{[^}]*calc\(10px \+ var\(--safe-r\)\)[^}]*calc\(10px \+ var\(--safe-l\)\)/);
    assert.match(app, /\.sidebar \{[^}]*calc\(10px \+ var\(--safe-l\)\)/);
    assert.match(fs.readFileSync(path.join(WEB, 'css/chat.css'), 'utf8'), /\.chat-foot \{[^}]*padding-bottom:[^}]*var\(--safe-b\)/, 'the composer clears the navigation area');
  });

  it('reads the side heights on every API level and passes all four to the page', () => {
    const java = readAndroid('java/com/fieldstone/cairn/MainActivity.java');
    assert.match(java, /Build\.VERSION\.SDK_INT >= 30\) \{\s*Insets bars = insets\.getInsets\(WindowInsets\.Type\.systemBars\(\) \| WindowInsets\.Type\.displayCutout\(\)\);/);
    assert.match(java, /left = bars\.left;\s*right = bars\.right;/);
    assert.match(java, /insets\.getSystemWindowInsetLeft\(\);\s*right = insets\.getSystemWindowInsetRight\(\);\s*if \(Build\.VERSION\.SDK_INT >= 28\) \{\s*DisplayCutout cutout = insets\.getDisplayCutout\(\);/);
    for (const v of ['sat', 'sab', 'sal', 'sar']) assert.match(java, new RegExp(`s\\.setProperty\\('--cairn-${v}'`));
    assert.match(java, /if \(Build\.VERSION\.SDK_INT >= 28\) \{[^}]*layoutInDisplayCutoutMode = WindowManager\.LayoutParams\.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES/);
    assert.match(java, /panel\.setPadding\(dp\(32\) \+ left, dp\(32\) \+ top, dp\(32\) \+ right,/);
    // the keyboard logic is as it was
    assert.match(java, /lp\.bottomMargin = keyboard;/);
    assert.match(readAndroid('AndroidManifest.xml'), /android:windowSoftInputMode="adjustResize"/);
  });

  it('puts a translucent dark veil under the navigation bar on API 24-25 for a light page, where dark icons do not exist', () => {
    const java = readAndroid('java/com/fieldstone/cairn/MainActivity.java');
    assert.match(java, /NAV_SCRIM = 0x[89a-f][0-9a-f]000000;/i, 'a dark colour with an alpha channel');
    assert.match(java, /if \(Build\.VERSION\.SDK_INT < 26\) w\.setNavigationBarColor\(lightPage \? NAV_SCRIM : Color\.TRANSPARENT\);/);
    assert.match(java, /SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR/);
    assert.match(java, /Build\.VERSION\.SDK_INT >= 26\) flags \|= View\.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR/);
  });

  it('remembers the page colour and applies it before the first frame: icons, window, frame and web view', () => {
    const java = readAndroid('java/com/fieldstone/cairn/MainActivity.java');
    assert.match(java, /PREF_THEME = "page_theme"/);
    const create = /protected void onCreate\(Bundle state\) \{([\s\S]*?)\n    \}\n/.exec(java)?.[1] || '';
    assert.match(create, /prefs\.getString\(PREF_THEME, ""\)/);
    assert.match(create, /frameColor = haveSaved \? \(light \? BG_LIGHT : BG_DARK\) : getColor\(R\.color\.app_bg\)/, 'without a saved colour the system theme decides, as before');
    assert.ok(create.indexOf('prefs.getString(PREF_THEME') < create.indexOf('setContentView(root)'), 'read before anything is drawn');
    assert.match(create, /setupSystemBars\(light\);/);
    assert.match(create, /if \(haveSaved\) getWindow\(\)\.setBackgroundDrawable\(new ColorDrawable\(frameColor\)\)/);
    const apply = /private void applyTheme\(boolean light\) \{([\s\S]*?)\n    \}\n/.exec(java)?.[1] || '';
    for (const part of ['applyBarIcons(light)', 'getWindow().setBackgroundDrawable', 'root.setBackgroundColor(frameColor)', 'panel.setBackgroundColor(frameColor)', 'web.setBackgroundColor(frameColor)', 'putString(PREF_THEME']) assert.ok(apply.includes(part), `applyTheme: ${part}`);
    assert.match(java, /body\.equals\("theme:light"\)\) applyTheme\(true\);\s*else if \(body\.equals\("theme:dark"\)\) applyTheme\(false\);/);
    assert.match(java, /source\.startsWith\(serverUrl \+ "\/js\/"\)\) handleSignal/, 'only our own scripts may send the signal');
    assert.equal((java.match(/BG_LIGHT = 0xFFF5F6F8/g) || []).length, 1);
    const base = fs.readFileSync(path.join(WEB, 'css/base.css'), 'utf8');
    assert.match(base, /--bg: #F5F6F8;/, 'the light frame colour is the page background');
    assert.match(base, /--bg: #0E1013;/, 'the dark frame colour is the page background');
  });

  it('asks for the cut-out and the light navigation icons in the themes, light and dark', () => {
    const light = readAndroid('res/values/themes.xml');
    const dark = readAndroid('res/values-night/themes.xml');
    for (const xml of [light, dark]) assert.match(xml, /<item name="android:windowLayoutInDisplayCutoutMode">shortEdges<\/item>/);
    assert.match(light, /<item name="android:windowLightNavigationBar">true<\/item>/);
    assert.match(dark, /<item name="android:windowLightNavigationBar">false<\/item>/);
  });
});

// ───────────── animations: screen changes, the bar, closing windows and menus ─────────────

/** The body of `@keyframes name { … }` in a stylesheet (braces matched), or null. */
function keyframes(css, name) {
  const at = css.indexOf(`@keyframes ${name} {`);
  if (at < 0) return null;
  const open = css.indexOf('{', at);
  for (let i = open, depth = 0; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  return null;
}
/** The CSS properties a keyframes body sets, sorted: ['opacity', 'transform']. */
const keyframeProps = (body) => [...new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1]))].sort();

describe('animations', () => {
  const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');
  const ui = read('js/ui.js');
  const base = read('css/base.css');
  const nav = read('css/nav.css');
  const dur = (n) => Number(new RegExp(`--dur-${n}: (\\d+)ms`).exec(base)?.[1]);

  it('keeps one composer action for voice, sending and stopping, including when ASR is off', () => {
    const r = underBrowserStub(`
      const { S } = await load('js/state.js');
      const { createComposer } = await load('js/views/composer.js');
      const nodes = [];
      globalThis.Node = class {
        constructor() { nodes.push(this); this.dataset = {}; this.style = {}; this.childNodes = []; this.classList = { toggle: noop }; }
        append(node) { this.childNodes.push(node); }
        replaceChildren() { this.childNodes.length = 0; }
        setAttribute(k,v) { this[k] = v; }
        addEventListener(k,f) { this[k] = f; }
        focus() {}
      };
      Object.assign(document, { createElement: () => new Node(), createElementNS: () => new Node(), createTextNode: String });
      Object.assign(globalThis, { innerHeight: 840, getComputedStyle: () => ({ position: 'relative' }) });
      S.user = { id: 'alice' }; S.features.asr = false;
      let running = false, stopped = false, sent;
      const c = createComposer({ isRunning: () => running, onSend: p => { sent = p.text; }, onStop: () => { stopped = true; } });
      const action = nodes.find(n => n.className === 'cmp-action');
      const mode = () => [action.dataset.mode, action.disabled];
      const states = [mode()];
      c.setText('  '); states.push(mode());
      c.setText('hello'); states.push(mode());
      await action.click(); states.push(mode());
      S.features.asr = true; c.refresh(); states.push(mode());
      running = true; c.setRunning(); c.setText('draft'); states.push(mode());
      action.click(); running = false; c.setRunning(); states.push(mode());
      return { states, sent, stopped, draft: c.getText(), buttons: nodes.filter(n => n.className === 'cmp-action').length };
    `);
    assert.deepEqual(r, {
      states: [['live', true], ['live', true], ['send', false], ['live', true], ['live', false], ['stop', false], ['send', false]],
      sent: 'hello', stopped: true, draft: 'draft', buttons: 1
    });
  });

  it('eases keyboard jumps, tracks continuous frames and ignores pinch zoom and read-only text', () => {
    const r = underBrowserStub(`
      const values = {};
      let resize, frame;
      document.documentElement = { style: { setProperty(k,v) { values[k] = v; } }, classList: { toggle(k,v) { values[k] = !!v; } } };
      Object.assign(globalThis, {
        innerHeight: 840, innerWidth: 390, matchMedia: () => ({ matches: true }),
        visualViewport: { height: 840, scale: 1, addEventListener(k,f) { if (k === 'resize') resize = f; } },
        requestAnimationFrame(f) { frame = f; return 1; }
      });
      await load('js/viewport.js');
      function step(h, visible = h, zoom = 1) {
        innerHeight = h; visualViewport.height = visible; visualViewport.scale = zoom;
        resize(); frame();
        return [values['--vvh'], values['kb-open'], values['kb-step']];
      }
      document.activeElement = { tagName: 'TEXTAREA' };
      const results = [step(510), step(490), step(490, 260, 2)];
      document.activeElement = null;
      results.push(step(840), step(840, 500), step(840));
      document.activeElement = { tagName: 'TEXTAREA', readOnly: true };
      results.push(step(560));
      return results;
    `);
    assert.deepEqual(r, [
      ['510px', true, true], ['490px', true, false], ['490px', true, false],
      ['840px', false, true], ['500px', true, true], ['840px', false, true], ['560px', false, false]
    ]);
  });

  /** `leave()` from ui.js, run against a fake layer and a fake clock. */
  function fakeLeave() {
    const src = /\nfunction leave\(layer\) \{[\s\S]*?\n\}\n/.exec(ui)?.[0];
    assert.ok(src, 'ui.js has a leave(layer) function');
    const timers = []; const listeners = new Map(); const classes = new Set();
    const layer = {
      isConnected: true, inert: false,
      classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
      addEventListener: (type, f) => listeners.set(type, f),
      removeEventListener: (type, f) => { if (listeners.get(type) === f) listeners.delete(type); },
      remove() { this.isConnected = false; }
    };
    const leave = new Function('setTimeout', 'clearTimeout', `${src}\nreturn leave;`)(
      (f, ms) => timers.push({ f, ms, live: true }),
      (id) => { if (timers[id - 1]) timers[id - 1].live = false; });
    return { layer, classes, listeners, timers, leave };
  }

  it('takes an overlay out with its closing animation: inert and `.leaving` at once, removed when the closing keyframes end — or by the timer', () => {
    const a = fakeLeave();
    a.leave(a.layer);
    assert.ok(a.classes.has('leaving'), 'the closing animation starts');
    assert.equal(a.layer.inert, true, 'it takes no clicks and keeps no focus while it plays');
    assert.equal(a.layer.isConnected, true, 'and stays in the page until it is over');
    assert.equal(a.timers.length, 1);
    assert.ok(a.timers[0].ms > 0 && a.timers[0].ms <= 300, 'the safety timer is under 300 ms');
    assert.ok(a.timers[0].ms > dur(2), 'and longer than the longest closing animation, so it is only a safety net');
    a.listeners.get('animationend')({ animationName: 'rise' });
    assert.equal(a.layer.isConnected, true, 'another animation ending inside the layer does not remove it');
    a.listeners.get('animationend')({ animationName: 'sheet-out' });
    assert.equal(a.layer.isConnected, false);
    assert.equal(a.listeners.size, 0, 'the listener is gone');
    assert.equal(a.timers[0].live, false, 'and the timer is cleared');

    const b = fakeLeave();                          // nothing animates (no CSS, a hidden tab): the timer removes it
    b.leave(b.layer);
    b.timers[0].f();
    assert.equal(b.layer.isConnected, false);
    assert.equal(b.listeners.size, 0);

    const c = fakeLeave();                          // closing twice is closing once
    c.leave(c.layer); c.leave(c.layer);
    assert.equal(c.timers.length, 1);
    const d = fakeLeave();                          // a layer that is already gone is left alone
    d.layer.isConnected = false; d.leave(d.layer);
    assert.equal(d.timers.length, 0);
  });

  it('keeps the public API of menus and windows, and the order in which a window closes', () => {
    for (const name of ['openMenu', 'openModal', 'confirmDialog', 'promptDialog']) assert.match(ui, new RegExp(`\\nexport function ${name}\\(`), `${name} is still exported`);
    assert.doesNotMatch(ui, /export function leave/, 'the closing helper stays private');
    assert.match(ui, /\nexport function openMenu\(anchor, items, \{ align = 'start', minWidth \} = \{\}\)/);
    assert.match(ui, /return \{ close, el: menu \};/);
    assert.match(ui, /return \{ el: modal, body, foot, close, setTitle:/);
    const menuClose = /const close = \(\) => \{([^\n]*)\n/.exec(ui)?.[1] || '';
    assert.ok(menuClose.includes('leave(layer)') && !menuClose.includes('layer.remove()'), 'a menu leaves with its animation');
    assert.ok(menuClose.indexOf('closed = true') < menuClose.indexOf('leave(layer)') && menuClose.indexOf('leave(layer)') < menuClose.indexOf('prevFocus?.focus'), 'and still hands focus back');
    const close = /function close\(result\) \{([\s\S]*?)\n  \}\n  function onKey/.exec(ui)?.[1] || '';
    const steps = ["document.removeEventListener('keydown', onKey, true)", 'leave(backdrop)', "--modalDepth === 0) document.documentElement.classList.remove('modal-open')", 'prevFocus?.focus', 'onClose?.(result)'];
    const at = steps.map(s => close.indexOf(s));
    assert.ok(at.every(i => i >= 0), `a window closes in five steps: ${at}`);
    assert.deepEqual([...at].sort((x, y) => x - y), at, 'the scroll lock is lifted, focus returned and onClose called without waiting for the animation');
    assert.doesNotMatch(close, /backdrop\.remove\(\)/);
    assert.match(ui, /querySelectorAll\('\.modal-backdrop:not\(\.leaving\)'\)/, 'a window that is closing no longer counts as the top-most one');
  });

  it('has closing keyframes that move only transform and opacity, run on the design tokens, and end before the safety timer', () => {
    for (const name of ['fade-out', 'pop-out', 'sheet-out']) {
      const body = keyframes(base, name);
      assert.ok(body, `${name} exists`);
      assert.ok(keyframeProps(body).every(p => p === 'opacity' || p === 'transform'), `${name} moves only transform and opacity`);
    }
    const rule = (sel) => cssRules(base, sel.split(',')[0]).find(r => r.selector === sel)?.body || '';
    assert.match(rule('.menu-layer.leaving, .modal-backdrop.leaving'), /pointer-events: none/);
    assert.match(rule('.menu-layer.leaving .menu'), /animation: pop-out var\(--dur-1\) var\(--ease\) forwards/);
    assert.match(rule('.modal-backdrop.leaving'), /animation: fade-out var\(--dur-2\) var\(--ease\) forwards/);
    assert.match(rule('.modal-backdrop.leaving .modal'), /animation: pop-out var\(--dur-2\) var\(--ease\) forwards/);
    assert.match(base, /@media \(max-width: 640px\) \{ \.modal-backdrop\.leaving \.modal \{ animation-name: sheet-out; \} \}/, 'a phone\'s bottom sheet leaves downwards');
    assert.match(base, /@media \(max-width: 640px\) \{\s*\.modal-backdrop \{ align-items: end;/, 'under the same breakpoint as the sheet that came up');
    assert.match(base, /:root\[data-perf="low"\] \.modal-backdrop\.leaving, :root\[data-perf="low"\] \.modal-backdrop\.leaving \.modal \{ animation-duration: var\(--dur-1\); \}/);
    for (const sel of [':root[data-perf="low"] .modal', ':root[data-perf="low"] .menu']) {
      assert.ok(cssRules(base, sel).some(r => /backdrop-filter: none/.test(r.body)), `${sel}: no blur on a slow device`);
    }
    assert.ok(dur(1) < dur(2) && dur(2) < 280, 'the longest closing animation is shorter than the 280 ms timer');
  });

  it('slides a new screen in from the side its tab lies on, and nothing is kept behind', () => {
    const r = underBrowserStub(`
      const { enterDirection, tabOfRoute } = await load('js/views/tabbar.js');
      const dir = (a, b) => enterDirection(tabOfRoute(a), tabOfRoute(b));
      const home = { name: 'home' }, chat = { name: 'chat', id: 'x' }, other = { name: 'chat', id: 'y' }, art = { name: 'artifacts' }, shared = { name: 'shared', token: 't' };
      return {
        homeToArt: dir(home, art), artToHome: dir(art, home), homeToChat: dir(home, chat), chatToArt: dir(chat, art), artToChat: dir(art, chat),
        chatToChat: dir(chat, other), homeToHome: dir(home, home), fromShared: dir(shared, home), toShared: dir(home, shared), first: enterDirection(-1, 0)
      };`);
    assert.deepEqual(r, { homeToArt: 'fwd', artToHome: 'back', homeToChat: 'fwd', chatToArt: 'fwd', artToChat: 'back', chatToChat: '', homeToHome: '', fromShared: '', toShared: '', first: '' });

    const main = read('js/main.js');
    assert.match(main, /import \{ tabOfRoute, enterDirection \} from '\.\/views\/tabbar\.js';/);
    assert.match(main, /const dir = viewKey \? enterDirection\(viewTab, tab\) : '';/, 'the first screen just appears');
    const swap = /safely\(\(\) => view\?\.destroy\?\.\(\)\);[\s\S]*?view = r\.name === 'chat'/.exec(main)?.[0] || '';
    const at = ['view?.destroy?.()', 'viewKey = key; viewTab = tab;', 'shell.content.replaceChildren()', 'dataset.enter = dir', 'delete shell.content.dataset.enter', "view = r.name === 'chat'"].map(s => swap.indexOf(s));
    assert.ok(at.every(i => i >= 0), `all the steps are there: ${at}`);
    assert.ok(at[0] < at[2] && at[2] < at[3] && at[3] < at[5], 'the old screen is destroyed and removed first, then the direction is set, then the new screen mounts');
    assert.ok((main.match(/viewTab = -1/g) || []).length >= 2, 'the remembered tab is reset when the shell is torn down');

    const enter = keyframes(nav, 'enter');
    assert.ok(enter, 'the entry keyframes exist');
    assert.deepEqual(keyframeProps(enter), ['opacity', 'transform'], 'transform and opacity only');
    assert.match(enter, /translateX\(var\(--enter-x, 0px\)\)/);
    const dist = [...nav.matchAll(/\.shell-content\[data-enter="(fwd|back)"\] \{ --enter-x: (-?\d+)px; \}/g)].map(m => [m[1], Number(m[2])]);
    assert.deepEqual(dist.map(d => d[0]), ['fwd', 'back']);
    assert.ok(dist.every(([, px]) => Math.abs(px) >= 12 && Math.abs(px) <= 16), 'a shift of 12-16px');
    assert.ok(dist[0][1] > 0 && dist[1][1] < 0 && dist[0][1] === -dist[1][1], 'to the right for forward, to the left for back');
    assert.ok(dur(2) >= 200 && dur(2) <= 260, 'with the 200 ms token');
    const run = cssRules(nav, '.shell-content[data-enter] > .home').find(r => /animation: enter var\(--dur-2\) var\(--ease\)/.test(r.body));
    assert.ok(run, 'the screens run it on tokens');
    assert.deepEqual(run.selector.split(',').map(s => s.trim()), ['.shell-content[data-enter] > .home', '.shell-content[data-enter] > .artifacts', '.shell-content[data-enter] > .chat > .chat-main']);
    for (const rl of cssRules(nav, '.shell-content')) {
      if (rl.selector.split(',').every(s => !s.includes('>'))) assert.doesNotMatch(rl.body, /\b(transform|animation|filter|will-change)\s*:/, `${rl.selector}: the section itself is never transformed (it would hold the project panel's fixed overlay)`);
    }
    assert.match(nav, /:root\[data-perf="low"\] \.shell-content\[data-enter\] \{ --enter-x: 0px; \}/, 'a slow device: a fade only');
  });

  it('shows a single row for an empty composer and the full composer when drafting', () => {
    const css=read('css/chat.css'), js=read('js/views/composer.js');
    assert.match(css,/\.compact \.cmp-input \{[^}]*max-height: 32px;/);
    assert.doesNotMatch(css,/\.home \.cmp-input \{ min-height: 54px/);
    assert.match(js,/classList.toggle\('compact', !ta.value && !att.items\(\).length\)/);
    assert.match(css, /padding-bottom: calc\(12px \+ var\(--safe-b\)\)/);
  });

  it('presses controls in: .btn, .icon-btn, the sidebar rows, the artifact cards all scale on :active', () => {
    assert.match(base, /\.btn:active \{ transform: scale\(\.965\); \}/);
    assert.match(base, /\.icon-btn:active \{ transform: scale\(\.9\); \}/);
    const app = read('css/app.css');
    assert.match(app, /\.sb-row:active \{ transform: scale\(\.985\); \}/);
    assert.ok(cssRules(app, '.sb-row').some(r => r.selector === '.sb-row' && /transition: transform var\(--dur-1\) var\(--ease\), background var\(--dur-1\) var\(--ease\)/.test(r.body)), 'with the transition it needs');
    assert.match(nav, /\.art-card:active \{ transform: scale\(\.985\); \}/);
    assert.ok(cssRules(nav, '.art-card').some(r => r.selector === '.art-card' && /transition:[^;]*transform var\(--dur-1\)/.test(r.body)), 'the card eases back');
  });

  it('has one reduced-motion block, which shortens animations instead of removing them — what waits for animationend still gets it', () => {
    assert.equal((base.match(/@media \(prefers-reduced-motion: reduce\)/g) || []).length, 1, 'one block in base.css');
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(base)?.[1] || '';
    assert.match(block, /animation-duration: \.001ms !important/);
    assert.match(block, /transition-duration: \.001ms !important/);
    assert.doesNotMatch(block, /animation(-name)?:\s*none|display:\s*none/);
    for (const f of ['css/nav.css', 'css/app.css']) assert.doesNotMatch(read(f), /prefers-reduced-motion/, `${f} adds no block of its own`);
    assert.match(ui, /timer = setTimeout\(done, 280\)/, 'and the closing animation has its timer anyway');
  });
});

// ───────────── Android: when the page does not open (certificate errors, the error screen, the background check) ─────────────

const { X509Certificate } = await import('node:crypto');
const JAVA = 'java/com/fieldstone/cairn/';
const javaSource = (name) => readAndroid(JAVA + name);
const javaFiles = () => fs.readdirSync(path.join(ANDROID, JAVA)).filter(f => f.endsWith('.java')).sort();

/** Java without comments; with `blank` (the default) string and char literals are emptied too, so a pattern is looked for in code only. */
function javaCode(src, blank = true) {
  let out = '';
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 2; out += ' '; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += blank ? c + c : src.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** The text between the braces of the block whose header (a regex ending at the opening brace) matches; string literals are skipped. */
function javaBlock(code, header) {
  const m = header.exec(code);
  assert.ok(m, `no block starts with ${header}`);
  const start = m.index + m[0].length;
  let depth = 1;
  let i = start;
  for (; i < code.length && depth > 0; i++) {
    const c = code[i];
    if (c === '"' || c === "'") { i++; while (i < code.length && code[i] !== c) i += code[i] === '\\' ? 2 : 1; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
  }
  return code.slice(start, i - 1);
}

/** The constants of `enum Name { … }`, in order, without their arguments. */
function enumConstants(code, name) {
  const body = javaBlock(code, new RegExp(`enum ${name} \\{`));
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of body) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && (c === ',' || c === ';')) { out.push(cur); cur = ''; if (c === ';') break; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map(s => s.trim().replace(/\(.*$/s, '')).filter(Boolean);
}

/** name → text of every <string> in res/<dir>/strings.xml (a name twice in one file fails). */
function stringsOf(dir) {
  const map = new Map();
  for (const m of readAndroid(`res/${dir}/strings.xml`).matchAll(/<string name="([a-z0-9_]+)"[^>]*>([\s\S]*?)<\/string>/g)) {
    assert.ok(!map.has(m[1]), `${dir}: ${m[1]} is defined twice`);
    map.set(m[1], m[2]);
  }
  return map;
}

describe('Android: when the page does not open', () => {
  it('never continues past a certificate problem: cancel() comes first, and nothing anywhere proceeds, trusts everything or skips the host name check', () => {
    const files = javaFiles();
    for (const f of ['MainActivity.java', 'NetProbe.java', 'SslDiagnosis.java', 'DiagnosticReport.java', 'NetInfo.java']) assert.ok(files.includes(f), f);
    for (const f of files) {
      const code = javaCode(javaSource(f));
      assert.doesNotMatch(code, /\.proceed\s*\(/, `${f}: no handler.proceed()`);
      assert.doesNotMatch(code, /addJavascriptInterface/, `${f}: no JavaScript bridge`);
      assert.doesNotMatch(code, /setHostnameVerifier|setDefaultHostnameVerifier|ALLOW_ALL_HOSTNAME_VERIFIER|SSLContext\.setDefault|setDefaultSSLSocketFactory/, `${f}: the host name check and the default TLS settings stay as they are`);
      assert.doesNotMatch(code, /getAcceptedIssuers\(\)\s*\{\s*return\s+(new X509Certificate\[0\]|null)/, `${f}: no trust-everything manager`);
    }
    const main = javaCode(javaSource('MainActivity.java'));
    const body = javaBlock(main, /public void onReceivedSslError\(WebView view, SslErrorHandler handler, SslError error\) \{/);
    assert.match(body.trimStart(), /^handler\.cancel\(\);/, 'the first statement ends the load, whatever resource it was');
    assert.equal((body.match(/handler\./g) || []).length, 1, 'and the handler is not touched again');
    assert.match(readAndroid('AndroidManifest.xml'), /android:usesCleartextTraffic="false"/);
  });

  it('records what the server presents and leaves every decision to the system: the trust manager accepts nothing by itself', () => {
    const probe = javaCode(javaSource('NetProbe.java'));
    const server = javaBlock(probe, /public void checkServerTrusted\(X509Certificate\[\] presented, String authType\) throws CertificateException \{/);
    assert.match(server, /^\s*if \(presented != null\) chain = presented\.clone\(\);\s*system\.checkServerTrusted\(presented, authType\);\s*$/, 'note the chain first, then the system decides, and its refusal travels on');
    assert.doesNotMatch(server, /try|catch|return/);
    assert.match(javaBlock(probe, /public void checkClientTrusted\([^)]*\) throws CertificateException \{/), /^\s*system\.checkClientTrusted\(presented, authType\);\s*$/);
    assert.match(javaBlock(probe, /public X509Certificate\[\] getAcceptedIssuers\(\) \{/), /^\s*return system\.getAcceptedIssuers\(\);\s*$/);
    assert.equal((probe.match(/implements X509TrustManager|new X509TrustManager/g) || []).length, 1, 'one trust manager, the recording one');
    assert.match(probe, /TrustManagerFactory\.getInstance\(TrustManagerFactory\.getDefaultAlgorithm\(\)\);\s*factory\.init\(\(KeyStore\) null\);/, 'the system\'s own');
    assert.match(probe, /c\.setSSLSocketFactory\(context\.getSocketFactory\(\)\);/, 'only the trust manager is replaced');
  });

  it('lets only the main document of our own server put up the error screen; other certificate errors are only noted for the details', () => {
    const java = javaCode(javaSource('MainActivity.java'));
    const ssl = javaBlock(java, /public void onReceivedSslError\(WebView view, SslErrorHandler handler, SslError error\) \{/);
    const guard = /if \(!isMainDocument\(error\.getUrl\(\)\)\) \{\s*noteOtherSslError\(error\);\s*return;\s*\}/.exec(ssl);
    assert.ok(guard, 'a script, a font or a frame returns early');
    assert.ok(ssl.indexOf('diagnose(') > guard.index + guard[0].length, 'the screen comes only after that');
    const main = javaBlock(java, /private boolean isMainDocument\(String errorUrl\) \{/);
    assert.match(main, /if \(!isOurs\(failed\)\) return false;/, 'another host never counts');
    assert.match(main, /waitingForThePage \|\| samePage\(failed, Uri\.parse\(mainUrl\)\)/);
    const note = javaBlock(java, /private void noteOtherSslError\(SslError error\) \{/);
    assert.doesNotMatch(note, /diagnose|showFailure|showProgress|panel\.|mode =|pageFailed|sslDiagnosed/, 'it only remembers');
    assert.match(note, /otherSsl\.size\(\) < 5/, 'and not without limit');
    assert.match(javaBlock(java, /public void onReceivedError\(WebView view, WebResourceRequest request, WebResourceError error\) \{/), /^\s*if \(!request\.isForMainFrame\(\)\) return;/);
    assert.match(javaBlock(java, /public void onReceivedHttpError\([^)]*\) \{/), /request\.isForMainFrame\(\) && response\.getStatusCode\(\) >= 500/);
  });

  it('has words for every cause, hint and button the diagnosis can produce, and every key the code uses', () => {
    const diag = javaCode(javaSource('SslDiagnosis.java'));
    const main = javaCode(javaSource('MainActivity.java'));
    const en = stringsOf('values');
    const causes = enumConstants(diag, 'Cause');
    assert.deepEqual(causes, ['CLOCK', 'USER_CA', 'MITM', 'TRUST', 'CAPTIVE', 'WEBVIEW', 'UNREACHABLE', 'OTHER']);
    const title = javaBlock(main, /private int titleOf\(SslDiagnosis\.Cause cause\) \{/);
    const reason = javaBlock(main, /private String reasonOf\(SslDiagnosis\.Cause cause, SslDiagnosis\.Facts f\) \{/);
    for (const c of causes) {
      assert.match(title, new RegExp(`case ${c}:`), `a title for ${c}`);
      assert.match(reason, new RegExp(`case ${c}:`), `a reason for ${c}`);
    }
    const hints = enumConstants(diag, 'Hint');
    assert.ok(hints.length >= 12);
    const hintOf = javaBlock(main, /private int hintOf\(SslDiagnosis\.Hint hint\) \{/);
    for (const h of hints) {
      assert.match(hintOf, new RegExp(`case ${h}:[^;]*?R\\.string\\.hint_${h.toLowerCase()};`), `${h} maps to hint_${h.toLowerCase()}`);
      assert.ok(en.has(`hint_${h.toLowerCase()}`), `hint_${h.toLowerCase()} is written`);
    }
    const actions = enumConstants(diag, 'Action').filter(a => a !== 'NONE');
    assert.deepEqual(actions, ['DATE_SETTINGS', 'NETWORK_SIGN_IN', 'UPDATE_WEBVIEW']);
    const label = javaBlock(main, /private int fixLabelOf\(SslDiagnosis\.Action action\) \{/);
    const onFix = javaBlock(main, /private void onFix\(\) \{/);
    for (const a of actions) {
      assert.match(label, new RegExp(`case ${a}:`), `a label for ${a}`);
      assert.match(onFix, new RegExp(`case ${a}:`), `a handler for ${a}`);
    }
    const used = new Set();
    for (const f of javaFiles()) for (const m of javaSource(f).matchAll(/R\.string\.([a-z0-9_]+)/g)) used.add(m[1]);
    for (const name of used) assert.ok(en.has(name), `R.string.${name} exists`);
  });

  it('has every message in English, Russian and Ukrainian with the same keys and placeholders, and with apostrophes escaped', () => {
    const en = stringsOf('values');
    const ru = stringsOf('values-ru');
    const uk = stringsOf('values-uk');
    const keys = (m) => [...m.keys()].sort();
    assert.deepEqual(keys(ru), keys(en), 'Russian has the keys of the default file');
    assert.deepEqual(keys(uk), keys(en), 'Ukrainian too');
    const holes = (s) => (s.match(/%(\d+\$)?[sd]/g) || []).sort().join();
    for (const [name, value] of en) {
      assert.equal(holes(ru.get(name)), holes(value), `ru: ${name} has the same placeholders`);
      assert.equal(holes(uk.get(name)), holes(value), `uk: ${name} has the same placeholders`);
    }
    for (const [lang, m] of [['en', en], ['ru', ru], ['uk', uk]]) {
      for (const [name, value] of m) {
        assert.ok(value.trim().length > 0, `${lang}: ${name} is not empty`);
        assert.doesNotMatch(value, /(?<!\\)'/, `${lang}: ${name} escapes its apostrophes (aapt refuses the file otherwise)`);
      }
    }
    assert.match(ru.get('clock_title'), /[а-яё]/i, 'the Russian file is Russian');
    assert.match(uk.get('clock_title'), /[іїєґ]|[а-яё]/i, 'the Ukrainian file is Ukrainian');
    assert.notEqual(uk.get('clock_title'), ru.get('clock_title'));
  });

  it('keeps the check on the phone: the details go to the clipboard only, and the check talks to nobody but the server', () => {
    const java = javaCode(javaSource('MainActivity.java'), false);
    const copy = javaBlock(java, /private void copyDetails\(\) \{/);
    assert.equal((copy.match(/\breport\b/g) || []).length, 2, 'the report is built once and used once');
    assert.match(copy, /clipboard\.setPrimaryClip\(ClipData\.newPlainText\("Cairn", report\)\);/);
    assert.equal((java.match(/DiagnosticReport\.build\(/g) || []).length, 1);
    assert.doesNotMatch(java, /ACTION_SEND\b|ACTION_SENDTO|EXTRA_TEXT|EXTRA_EMAIL|EXTRA_SUBJECT/, 'no share sheet and no mail');
    assert.doesNotMatch(javaBlock(java, /private DiagnosticReport\.Env reportEnv\(\) \{/), /prefs|Cookie|serverUrl|AccountManager|ANDROID_ID|getDeviceId|getImei|getSerial/, 'the environment lines hold no account or device identifier');
    assert.match(java, /new Thread\(\(\) -> \{\s*final SslDiagnosis\.Probe probe = NetProbe\.run\(url, agent\);/, 'the check runs on a thread of its own');

    const probe = javaCode(javaSource('NetProbe.java'), false);
    assert.deepEqual([...probe.matchAll(/new URL\(([^)]*)\)/g)].map(m => m[1]), ['serverUrl + "/api/health"'], 'the one address it opens');
    assert.doesNotMatch(probe, /"https?:/, 'and it has none of its own');
    assert.doesNotMatch(probe, /Cookie|Authorization|setRequestProperty\("(?!User-Agent|Accept|Connection)/i, 'no cookie, no credentials, no other header');
    assert.match(probe, /c\.setRequestMethod\("GET"\);/);
    assert.match(probe, /c\.setInstanceFollowRedirects\(false\);/, 'a redirect is reported, not followed');
    assert.match(probe, /TCP_TIMEOUT_MS = 5000;/);
    assert.match(probe, /InetAddress\.getAllByName\(p\.host\)/);
    assert.match(probe, /socket\.connect\(new InetSocketAddress\(addresses\[i\], p\.port\), TCP_TIMEOUT_MS\);/);

    const report = javaCode(javaSource('DiagnosticReport.java'), false);
    assert.doesNotMatch(report, /cookie|token|password|e-?mail|account|session/i, 'nothing about the person in the report');
    assert.match(report, /out\.append\(cause\.name\(\)\)\.append\(": "\)/, 'the likeliest cause is its first line');
    for (const part of ['"App"', '"Android"', '"WebView"', '"Time"', '"Network"', '"Server"', '"Failure"', 'Certificate chain', 'DNS: ', 'TCP ', 'HTTPS /api/health: ']) assert.ok(report.includes(part), part);
  });

  it('shows the error screen in the app\'s colours, with large buttons that show focus, one useful button at a time, and a cause that is read out when it arrives', () => {
    const java = javaCode(javaSource('MainActivity.java'), false);
    assert.match(java, /ACCENT = 0xFFEAA826;/);
    const style = javaBlock(java, /private void styleButton\(Button b, boolean filled\) \{/);
    assert.match(style, /b\.setMinHeight\(dp\(56\)\);/, 'well over 44 dp');
    assert.match(style, /android\.R\.attr\.state_focused/, 'a focused button gets a ring, not only another colour');
    assert.match(style, /new RippleDrawable\(/);
    assert.match(java, /text\.setAccessibilityLiveRegion\(View\.ACCESSIBILITY_LIVE_REGION_POLITE\);/);
    assert.match(java, /ScrollView scroll = new ScrollView\(this\);\s*scroll\.setFillViewport\(true\);/, 'every button stays reachable on a small screen');
    assert.match(java, /new Intent\(Settings\.ACTION_DATE_SETTINGS\)/);
    assert.match(java, /new Intent\(ConnectivityManager\.ACTION_CAPTIVE_PORTAL_SIGN_IN\)/);
    assert.match(java, /portal\.putExtra\(ConnectivityManager\.EXTRA_NETWORK, network\)/);
    assert.match(java, /new Intent\(Intent\.ACTION_VIEW, Uri\.parse\("http:\/\/neverssl\.com"\)\)/, 'without a sign-in page of the system, any plain page makes the network show its own');
    const show = javaBlock(java, /private void showFailure\(boolean probing\) \{/);
    assert.match(show, /fix\.setVisibility\(plan\.action == SslDiagnosis\.Action\.NONE \? View\.GONE : View\.VISIBLE\)/, 'the contextual button only when there is one');
    assert.match(show, /primary\.setText\(R\.string\.retry\);/);
    assert.match(show, /copy\.setVisibility\(View\.VISIBLE\);/);
    assert.match(show, /secondary\.setVisibility\(canChangeServer\(\) \? View\.VISIBLE : View\.GONE\);/, '"Change server" only where the person may');
    assert.match(show, /secondary\.setText\(R\.string\.change_server\);/);
    assert.match(show, /title\.setText\(titleOf\(plan\.cause\)\);\s*text\.setText\(reasonOf\(plan\.cause, failure\)\);/, 'one cause');
    assert.match(show, /checking\.setVisibility\(probing \? View\.VISIBLE : View\.GONE\);/, 'and a sign that the check is still running');
  });

  it('tells the rules what the phone is like: its clock, its age, its sign-in state, and which kind of failure the web view reported', () => {
    const java = javaCode(javaSource('MainActivity.java'));
    const fresh = javaBlock(java, /private SslDiagnosis\.Facts newFailure\(\) \{/);
    assert.match(fresh, /f\.nowMs = System\.currentTimeMillis\(\);/);
    assert.match(fresh, /f\.buildTimeMs = BuildConfig\.BUILD_TIME_MS;/);
    assert.match(fresh, /f\.legacyRoots = Build\.VERSION\.SDK_INT < 25;/, 'Android 7.1.1 (API 25) is the first with the newer roots');
    assert.match(fresh, /f\.captive = NetInfo\.read\(this\)\.captive;/);
    assert.match(fresh, /f\.otherErrors\.addAll\(otherSsl\);/);
    const err = javaBlock(java, /public void onReceivedError\(WebView view, WebResourceRequest request, WebResourceError error\) \{/);
    assert.match(err, /if \(sslDiagnosed\) return;/, 'the certificate callback of the same attempt already said more');
    assert.match(err, /f\.handshakeFailed = code == ERROR_FAILED_SSL_HANDSHAKE;/);
    assert.match(err, /f\.networkFailure = code == ERROR_HOST_LOOKUP \|\| code == ERROR_CONNECT \|\| code == ERROR_TIMEOUT \|\| code == ERROR_IO;/);
    const info = javaCode(javaSource('NetInfo.java'));
    for (const part of ['NET_CAPABILITY_CAPTIVE_PORTAL', 'NET_CAPABILITY_VALIDATED', 'TRANSPORT_VPN', 'TRANSPORT_WIFI', 'TRANSPORT_CELLULAR', 'getPrivateDnsServerName']) assert.ok(info.includes(part), `NetInfo reads ${part}`);
  });

  it('tries again by itself while the error screen is up (a network that appears or starts to work, a return from the settings), once and never in a loop', () => {
    const java = javaCode(javaSource('MainActivity.java'));
    const watch = javaBlock(java, /private void watchNetwork\(\) \{/);
    assert.match(watch, /if \(netCallback != null\) return;/, 'one callback at a time');
    assert.match(watch, /registerDefaultNetworkCallback\(netCallback\)/);
    assert.match(watch, /onAvailable[\s\S]*?if \(!netBaseline\) \{\s*netBaseline = true;\s*return;\s*\}/, 'the first call only describes the network that was already there');
    assert.match(watch, /NET_CAPABILITY_VALIDATED/, 'a network that starts to work counts, a captive portal being signed in to');
    assert.match(javaBlock(java, /private void scheduleRetry\(\) \{/), /ui\.removeCallbacks\(autoRetry\);\s*ui\.postDelayed\(autoRetry, AUTO_RETRY_DELAY_MS\);/, 'a burst of events makes one retry');
    const retry = javaBlock(java, /private void retryAutomatically\(\) \{/);
    assert.match(retry, /mode != MODE_ERROR/, 'only while the error screen is up');
    assert.match(retry, /!foreground/);
    assert.match(retry, /SystemClock\.elapsedRealtime\(\) - lastConnectMs < RETRY_GAP_MS\) return;/, 'never closer to the last attempt than the gap');
    const unwatch = javaBlock(java, /private void unwatchNetwork\(\) \{/);
    assert.match(unwatch, /unregisterNetworkCallback\(callback\)/);
    assert.match(unwatch, /ui\.removeCallbacks\(autoRetry\)/);
    assert.match(javaBlock(java, /private void connect\(String url\) \{/), /unwatchNetwork\(\);/, 'a new attempt takes the callback off');
    assert.match(javaBlock(java, /protected void onDestroy\(\) \{/), /unwatchNetwork\(\);\s*ui\.removeCallbacksAndMessages\(null\);/, 'and so does closing the app');
    assert.match(javaBlock(java, /protected void onResume\(\) \{/), /mode == MODE_ERROR && !serverUrl\.isEmpty\(\) && SystemClock\.elapsedRealtime\(\) - lastConnectMs >= RETRY_GAP_MS\) connect\(serverUrl\)/, 'back from the settings: once, after the gap');
    assert.match(java, /RETRY_GAP_MS = 3000;/);
    assert.doesNotMatch(javaBlock(java, /private void showFailure\(boolean probing\) \{/), /scheduleRetry|postDelayed/, 'the screen never reschedules itself: only events do');
  });

  it('survives a phone without a usable WebView: the constructor is guarded and the person gets a message, the app settings and the store', () => {
    const code = javaCode(javaSource('MainActivity.java'));
    const build = javaBlock(code, /private boolean buildWebView\(\) \{/);
    assert.match(build, /^\s*try \{\s*web = new WebView\(this\);\s*\} catch \(RuntimeException \| LinkageError e\) \{\s*web = null;\s*return false;\s*\}/);
    assert.equal((code.match(/new WebView\(/g) || []).length, 1, 'the one place a web view is made');
    assert.match(javaBlock(code, /protected void onCreate\(Bundle state\) \{/), /boolean haveWebView = buildWebView\(\);[\s\S]*if \(haveWebView\) start\(\); else showNoWebView\(\);/);
    const none = javaBlock(code, /private void showNoWebView\(\) \{/);
    for (const part of ['R.string.nowebview_title', 'R.string.nowebview_reason', 'R.string.hint_webview_missing', 'R.string.fix_app_settings', 'R.string.fix_store', 'R.string.retry']) assert.ok(none.includes(part), part);
    assert.match(javaBlock(code, /private void onPrimary\(\) \{/), /mode == MODE_NO_WEBVIEW\) \{\s*retryWebView\(\);/, 'Try again builds the web view again');
    const java = javaCode(javaSource('MainActivity.java'), false);
    assert.match(java, /new Intent\(Settings\.ACTION_APPLICATION_DETAILS_SETTINGS, Uri\.parse\("package:" \+ webViewPackage\(\)\)\)/);
    assert.match(java, /Uri\.parse\("market:\/\/details\?id=" \+ id\)/);
    assert.match(java, /Uri\.parse\("https:\/\/play\.google\.com\/store\/apps\/details\?id=" \+ id\)/, 'and a web address where there is no store app');
  });

  it('puts every API above level 24 behind a version check (minSdk is 24), and uses none that only exists on newer systems without one', () => {
    assert.match(fs.readFileSync(path.join(ANDROID, '..', '..', 'build.gradle'), 'utf8'), /minSdk 24\b/);
    const guarded = (code, call, min) => {
      const hits = [...code.matchAll(call)];
      assert.ok(hits.length > 0, `${call} is used`);
      for (const h of hits) {
        const before = code.slice(Math.max(0, h.index - 420), h.index);
        const levels = [...before.matchAll(/SDK_INT\s*>=\s*(\d+)/g)].map(m => Number(m[1]));
        assert.ok(levels.some(l => l >= min), `${call} (API ${min}) sits under a check for API ${min} or higher`);
      }
    };
    const main = javaCode(javaSource('MainActivity.java'));
    guarded(main, /getCurrentWebViewPackage\(\)/g, 26);
    guarded(main, /getX509Certificate\(\)/g, 29);
    const info = javaCode(javaSource('NetInfo.java'));
    guarded(info, /isPrivateDnsActive\(\)/g, 28);
    guarded(info, /getPrivateDnsServerName\(\)/g, 28);
    for (const f of javaFiles()) {
      const code = javaCode(javaSource(f));
      assert.doesNotMatch(code, /getValidNotBeforeDate|getValidNotAfterDate/, `${f}: those two exist only from Android 10`);
      assert.doesNotMatch(code, /String\.join\(|java\.time\.|\bFiles\.|\.isBlank\(\)|\.strip\(\)|List\.of\(|Map\.of\(/, `${f}: no library call newer than Android 7.0`);
    }
  });

  it('trusts only the system certificate authorities, over HTTPS only: network security config, manifest and build', () => {
    const live = readAndroid('res/xml/network_security_config.xml').replace(/<!--[\s\S]*?-->/g, '');
    assert.match(live, /<base-config cleartextTrafficPermitted="false">/);
    assert.deepEqual([...live.matchAll(/<certificates src="([^"]+)"/g)].map(m => m[1]).filter(s => !s.startsWith('@raw/')), ['system']);
    assert.doesNotMatch(live, /src="user"|<domain-config|debug-overrides|cleartextTrafficPermitted="true"/);
    for (const m of live.matchAll(/src="@raw\/([a-z0-9_]+)"/g)) assert.ok(fs.readdirSync(path.join(ANDROID, 'res/raw')).some(f => f.startsWith(`${m[1]}.`)), `res/raw/${m[1]} exists`);
    const manifest = readAndroid('AndroidManifest.xml');
    assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
    assert.match(manifest, /<uses-permission android:name="android\.permission\.ACCESS_NETWORK_STATE" \/>/);
    assert.doesNotMatch(manifest, /ACCESS_WIFI_STATE|ACCESS_FINE_LOCATION|READ_PHONE_STATE/, 'no permission beyond the network state');
    const gradle = fs.readFileSync(path.join(ANDROID, '..', '..', 'build.gradle'), 'utf8');
    assert.match(gradle, /buildConfigField 'long', 'BUILD_TIME_MS', String\.valueOf\(buildTimeMs\) \+ 'L'/);
    assert.match(gradle, /prop\('cairnBuildTimeMs', String\.valueOf\(System\.currentTimeMillis\(\)\)\)/);
    assert.match(javaSource('MainActivity.java'), /f\.buildTimeMs = BuildConfig\.BUILD_TIME_MS;/, 'a phone clock before the build is the first suspect');
    // a root certificate that ships with the app must be one whose fingerprint the documentation states
    const raw = path.join(ANDROID, 'res/raw');
    for (const f of fs.existsSync(raw) ? fs.readdirSync(raw).filter(n => /\.(pem|crt|cer)$/.test(n)) : []) {
      const fingerprint = new X509Certificate(fs.readFileSync(path.join(raw, f))).fingerprint256;
      assert.ok(fs.readFileSync(path.join(WEB, '..', 'docs', 'ANDROID.md'), 'utf8').includes(fingerprint), `${f}: its SHA-256 fingerprint ${fingerprint} is in docs/ANDROID.md`);
    }
  });
});

// The rules behind the error screen are plain Java on purpose, so they can run here when a JDK is around (otherwise this is skipped).
const JVM_ENV = { ...process.env, JAVA_TOOL_OPTIONS: '', _JAVA_OPTIONS: '' };
const HAS_JDK = ['javac', 'java', 'keytool'].every(tool => !spawnSync(tool, ['-version'], { env: JVM_ENV }).error);

describe('Android device actions', () => {
  it('requires an exact origin, a supported foreground page and user confirmation', () => {
    const main = javaSource('MainActivity.java');
    assert.match(main, /view == web && foreground && !pageFailed && panel\.getVisibility\(\) == View\.GONE/);
    assert.match(main, /DeviceAction\.trusted\(serverUrl, view\.getUrl\(\), source\)/);
    assert.match(main, /setPositiveButton\(R\.string\.device_open,[\s\S]*?!allowDeviceAction\(view, source\)[\s\S]*?startActivity\(intent\)/);
    assert.match(readAndroid('AndroidManifest.xml'), /com\.android\.alarm\.permission\.SET_ALARM/);
    assert.doesNotMatch(readAndroid('AndroidManifest.xml'), /SCHEDULE_EXACT_ALARM|USE_EXACT_ALARM|WRITE_SETTINGS/);
    for (const id of ['ACTION_SET_ALARM', 'ACTION_SHOW_ALARMS', 'ACTION_SET_TIMER', 'EXTRA_LENGTH', 'EXTRA_MINUTES', 'EXTRA_HOUR']) {
      assert.ok(main.includes('AlarmClock.' + id));
    }
  });
  it('validates each native action and rejects other pages or malformed requests on a JVM', { skip: !HAS_JDK }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-actions-'));
    try {
      fs.writeFileSync(path.join(dir, 'Actions.java'), `package com.fieldstone.cairn;
class Actions {
    static DeviceAction command(String value) { return DeviceAction.parse("cairn-device:" + value); }
    public static void main(String[] args) {
        String base = "https://cairn.example";
        assert DeviceAction.trusted(base, base + "/", base);
        assert DeviceAction.trusted(base, base + "/c/a_0", base + "/c/a_0");
        assert !DeviceAction.trusted(base, base + "/", base + ".evil.example");
        for (String page : new String[]{"/preview/a", "/s/public", ".example/", ":1234/", "/api/file", "/c/../bad"})
            assert !DeviceAction.trusted(base, base + page, base);
        assert command("alarm:00:00").value == 0;
        assert command("alarm:23:59").value == 1439;
        assert command("timer:86400").value == 86400;
        assert command("timer:1").kind == DeviceAction.Kind.TIMER;
        for (String name : new String[]{"alarms", "wifi", "bluetooth", "sound", "display", "battery"}) assert command(name) != null;
        for (String bad : new String[]{"timer:-1", "timer:0", "timer:86401", "timer:2147483648", "alarm:24:00",
                "alarm:00:60", "alarm:20:10:30", "wifi:open", "intent://example", "timer:20;wifi", "shutdown"})
            assert command(bad) == null;
    }
}`);
      for (const [exe, args] of [
        ['javac', ['-d', dir, path.join(ANDROID, JAVA, 'DeviceAction.java'), 'Actions.java']],
        ['java', ['-ea', '-cp', dir, 'com.fieldstone.cairn.Actions']]
      ]) {
        const r = spawnSync(exe, args, { cwd: dir, env: JVM_ENV, encoding: 'utf8', timeout: 30000 });
        assert.equal(r.status, 0, r.stderr);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

const DIAGNOSIS_HARNESS = String.raw`package com.fieldstone.cairn;

import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import javax.net.ssl.X509TrustManager;

import com.fieldstone.cairn.SslDiagnosis.Cause;
import com.fieldstone.cairn.SslDiagnosis.Code;
import com.fieldstone.cairn.SslDiagnosis.Facts;
import com.fieldstone.cairn.SslDiagnosis.Issuer;
import com.fieldstone.cairn.SslDiagnosis.Probe;

public class Harness {
    static final long BUILD = 1_790_000_000_000L;
    static final long NOW = 1_800_000_000_000L;
    static int failures;
    static int checks;

    static void check(String what, boolean ok) {
        checks++;
        if (!ok) { failures++; System.out.println("FAIL  " + what); }
    }

    interface Edit { void apply(Facts f); }

    static Facts facts() {
        Facts f = new Facts();
        f.nowMs = NOW;
        f.buildTimeMs = BUILD;
        f.host = "cairn.example";
        return f;
    }

    static Probe probe() {
        Probe p = new Probe();
        p.dnsOk = true;
        p.tcpOk = true;
        return p;
    }

    static void expect(String what, Cause want, Edit edit) {
        Facts f = facts();
        edit.apply(f);
        Cause got = SslDiagnosis.classify(f);
        check(what + ": expected " + want + ", got " + got, got == want);
    }

    static class Fake implements X509TrustManager {
        int server;
        int client;
        CertificateException reject;
        final X509Certificate[] issuers = new X509Certificate[0];
        public void checkServerTrusted(X509Certificate[] c, String t) throws CertificateException { server++; if (reject != null) throw reject; }
        public void checkClientTrusted(X509Certificate[] c, String t) throws CertificateException { client++; if (reject != null) throw reject; }
        public X509Certificate[] getAcceptedIssuers() { return issuers; }
    }

    static X509Certificate cert(String p12) throws Exception {
        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream in = new FileInputStream(p12)) { ks.load(in, "changeit".toCharArray()); }
        return (X509Certificate) ks.getCertificate("leaf");
    }

    public static void main(String[] args) throws Exception {
        // the cause table: a wrong clock and a sign-in page come before anything about the certificate itself
        expect("untrusted, nothing else known", Cause.TRUST, f -> f.code = Code.UNTRUSTED);
        expect("not yet valid", Cause.CLOCK, f -> f.code = Code.NOT_YET_VALID);
        expect("expired", Cause.CLOCK, f -> f.code = Code.EXPIRED);
        expect("date invalid", Cause.CLOCK, f -> f.code = Code.DATE_INVALID);
        expect("clock before the build", Cause.CLOCK, f -> { f.nowMs = BUILD - 1; f.networkFailure = true; });
        expect("clock before the build beats a sign-in page", Cause.CLOCK, f -> { f.nowMs = BUILD - 1; f.captive = true; f.code = Code.UNTRUSTED; });
        expect("a date code beats a sign-in page", Cause.CLOCK, f -> { f.code = Code.EXPIRED; f.captive = true; });
        expect("an unknown clock is not a wrong one", Cause.TRUST, f -> { f.nowMs = 0; f.code = Code.UNTRUSTED; });
        expect("the system says sign-in", Cause.CAPTIVE, f -> { f.captive = true; f.code = Code.UNTRUSTED; });
        expect("sign-in beats a name mismatch", Cause.CAPTIVE, f -> { f.captive = true; f.code = Code.ID_MISMATCH; });
        expect("the check saw a redirect to another host", Cause.CAPTIVE, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.redirectHost = "portal.example"; });
        expect("the system is satisfied, the web view is not", Cause.WEBVIEW, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.httpsOk = true; });
        expect("a failed handshake, the system is satisfied", Cause.WEBVIEW, f -> { f.handshakeFailed = true; f.probe = probe(); f.probe.httpsOk = true; });
        expect("a certificate the person installed", Cause.USER_CA, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.USER; f.probe.chainLength = 2; });
        expect("a name mismatch", Cause.MITM, f -> f.code = Code.ID_MISMATCH);
        expect("a private issuer on a modern Android", Cause.MITM, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.PRIVATE; f.probe.chainLength = 2; });
        expect("a private issuer on an old Android may be a root it lacks", Cause.TRUST, f -> { f.legacyRoots = true; f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.PRIVATE; f.probe.chainLength = 2; });
        expect("a lone private certificate may be an incomplete chain", Cause.TRUST, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.PRIVATE; f.probe.chainLength = 1; });
        expect("a self-signed one is not", Cause.MITM, f -> { f.legacyRoots = true; f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.PRIVATE; f.probe.chainLength = 1; f.probe.selfSigned = true; });
        expect("a public issuer the phone does not trust", Cause.TRUST, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.issuer = Issuer.PUBLIC; f.probe.chainLength = 3; });
        expect("a certificate error and no DNS", Cause.UNREACHABLE, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.dnsOk = false; f.probe.tcpOk = false; });
        expect("a certificate error and no TCP", Cause.UNREACHABLE, f -> { f.code = Code.UNTRUSTED; f.probe = probe(); f.probe.tcpOk = false; });
        expect("a network failure", Cause.UNREACHABLE, f -> f.networkFailure = true);
        expect("a plain error", Cause.OTHER, f -> f.description = "net::ERR_FAILED");
        expect("a plain error and no DNS", Cause.UNREACHABLE, f -> { f.description = "x"; f.probe = probe(); f.probe.dnsOk = false; });
        expect("a server error and everything answers", Cause.OTHER, f -> { f.httpStatus = 502; f.probe = probe(); f.probe.httpsOk = true; });

        // every combination: one cause, one to three distinct pieces of advice, and the button that belongs to the cause
        Set<Cause> seen = new HashSet<>();
        for (Code code : Code.values()) for (int bits = 0; bits < 32; bits++) for (int k = 0; k < 4; k++) {
            Facts f = facts();
            f.code = code;
            f.handshakeFailed = (bits & 1) != 0;
            f.networkFailure = (bits & 2) != 0;
            f.captive = (bits & 4) != 0;
            f.legacyRoots = (bits & 8) != 0;
            if ((bits & 16) != 0) f.nowMs = BUILD - 5;
            if (k > 0) { f.probe = probe(); f.probe.httpsOk = k == 1; f.probe.issuer = k == 2 ? Issuer.USER : Issuer.PRIVATE; f.probe.chainLength = 2; }
            SslDiagnosis.Plan plan = SslDiagnosis.plan(f);
            seen.add(plan.cause);
            check("the plan has the cause of the table", plan.cause == SslDiagnosis.classify(f));
            check("one to three pieces of advice for " + plan.cause, plan.hints.size() >= 1 && plan.hints.size() <= 3);
            check("distinct advice for " + plan.cause, new HashSet<>(plan.hints).size() == plan.hints.size());
            SslDiagnosis.Action want = plan.cause == Cause.CLOCK ? SslDiagnosis.Action.DATE_SETTINGS
                    : plan.cause == Cause.CAPTIVE ? SslDiagnosis.Action.NETWORK_SIGN_IN
                    : plan.cause == Cause.WEBVIEW ? SslDiagnosis.Action.UPDATE_WEBVIEW : SslDiagnosis.Action.NONE;
            check("the button for " + plan.cause, plan.action == want);
        }
        check("every cause can be reached", seen.containsAll(Arrays.asList(Cause.values())));

        // names read from certificates
        check("the common name", SslDiagnosis.cn("CN=host.example,O=Org,C=US").equals("host.example"));
        check("an escaped comma stays inside the name", SslDiagnosis.cn("O=Example\\, Inc,C=US").equals("Example, Inc"));
        check("nothing at all", SslDiagnosis.cn(null).isEmpty());

        // the recording trust manager records, and the system decides
        X509Certificate a = cert(args[0]);
        X509Certificate b = cert(args[1]);
        X509Certificate[] chain = { a };
        Fake fake = new Fake();
        NetProbe.RecordingTrustManager tm = new NetProbe.RecordingTrustManager(fake);
        check("nothing is recorded before a handshake", tm.chain().length == 0);
        tm.checkServerTrusted(chain, "RSA");
        check("the system is asked", fake.server == 1);
        check("the chain is recorded as a copy", tm.chain().length == 1 && tm.chain() != chain && tm.chain()[0].equals(a));
        Fake strict = new Fake();
        strict.reject = new CertificateException("Trust anchor for certification path not found.");
        NetProbe.RecordingTrustManager tm2 = new NetProbe.RecordingTrustManager(strict);
        boolean passedOn = false;
        try { tm2.checkServerTrusted(chain, "RSA"); } catch (CertificateException e) { passedOn = e == strict.reject; }
        check("what the system refuses stays refused", passedOn);
        check("and the chain is still recorded", tm2.chain().length == 1);
        boolean clientRefused = false;
        try { tm2.checkClientTrusted(chain, "RSA"); } catch (CertificateException e) { clientRefused = true; }
        check("a client check is the system's too", clientRefused && strict.client == 1);
        check("the accepted issuers are the system's", tm2.getAcceptedIssuers() == strict.issuers);

        // who issued a chain, judged against the phone's store
        List<X509Certificate> none = new ArrayList<X509Certificate>();
        check("installed by the person", NetProbe.judge(chain, new NetProbe.Anchors(Arrays.asList(a), Arrays.asList(b))) == Issuer.USER);
        check("a system authority", NetProbe.judge(chain, new NetProbe.Anchors(none, Arrays.asList(a))) == Issuer.PUBLIC);
        check("neither: a private issuer", NetProbe.judge(chain, new NetProbe.Anchors(none, Arrays.asList(b))) == Issuer.PRIVATE);
        check("an unreadable store says nothing", NetProbe.judge(chain, new NetProbe.Anchors(Arrays.asList(a), none)) == Issuer.NONE);
        check("a self-signed certificate is seen as such", NetProbe.isSelfSigned(a));

        // the report: the cause first, and nothing about the person
        Facts f = facts();
        f.code = Code.UNTRUSTED;
        f.probe = probe();
        f.probe.issuer = Issuer.PRIVATE;
        f.probe.chainLength = 1;
        f.probe.chain.add(new SslDiagnosis.Cert("cairn.example", "R3", NOW - 1000, NOW + 1000, "SHA256withRSA", false));
        DiagnosticReport.Env env = new DiagnosticReport.Env();
        env.app = "Cairn 1.1.1";
        env.android = "7.0 (API 24)";
        env.webView = "61.0";
        env.network = "Wi-Fi";
        String text = DiagnosticReport.build(Cause.MITM, "A title", env, f);
        check("the cause is the first line", text.startsWith("MITM: A title\n"));
        check("the failure and the server are named", text.contains("Failure: SSL_UNTRUSTED (3)") && text.contains("Server: cairn.example"));
        check("the chain is listed", text.contains("1. cairn.example, issued by R3"));
        String lower = text.toLowerCase();
        check("nothing about the account", !lower.contains("cookie") && !lower.contains("token") && !lower.contains("password"));

        System.out.println((failures == 0 ? "ok " : "FAILED ") + checks + " checks");
        System.exit(failures == 0 ? 0 : 1);
    }
}
`;

describe('Android: the diagnosis rules on a JVM', () => {
  it('classifies, plans, records and reports as the table says', { skip: HAS_JDK ? false : 'no JDK (javac, java, keytool) on this machine' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-ssl-'));
    try {
      const run = (cmd, args) => {
        const r = spawnSync(cmd, args, { cwd: dir, env: JVM_ENV, encoding: 'utf8', timeout: 120000 });
        assert.equal(r.status, 0, `${cmd} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
        return r.stdout;
      };
      fs.writeFileSync(path.join(dir, 'Harness.java'), DIAGNOSIS_HARNESS);
      fs.mkdirSync(path.join(dir, 'out'));
      const sources = ['SslDiagnosis', 'NetProbe', 'DiagnosticReport'].map(n => path.join(ANDROID, JAVA, `${n}.java`));
      run('javac', ['-encoding', 'UTF-8', '-nowarn', '-d', 'out', ...sources, 'Harness.java']);
      for (const n of ['a', 'b']) run('keytool', ['-genkeypair', '-alias', 'leaf', '-keyalg', 'RSA', '-keysize', '2048', '-dname', `CN=${n}.example`, '-validity', '30', '-storetype', 'PKCS12', '-keystore', `${n}.p12`, '-storepass', 'changeit']);
      assert.match(run('java', ['-cp', 'out', 'com.fieldstone.cairn.Harness', 'a.p12', 'b.p12']), /^ok \d+ checks$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Android: the documentation of the error screen', () => {
  const docs = (name) => fs.readFileSync(path.join(WEB, '..', 'docs', name), 'utf8');
  const part = (md, from, to) => {
    const i = md.indexOf(from);
    assert.ok(i >= 0, `${from} is there`);
    const j = md.indexOf(to, i + from.length);
    assert.ok(j > i, `${to} follows`);
    return md.slice(i, j);
  };
  const causes = enumConstants(javaCode(javaSource('SslDiagnosis.java')), 'Cause');
  const ru = stringsOf('values-ru');

  it('ANDROID.md explains the screen, the details, the owner\'s checks and the Let\'s Encrypt root, and says that nothing is bypassed', () => {
    const md = part(docs('ANDROID.md'), '## 4б. Если приложение не открывает страницу', '\n## 5. ');
    for (const c of causes) assert.ok(md.includes(`\`${c}\``), `the code ${c} is explained`);
    for (const key of ['clock_title', 'captive_title', 'userca_title', 'mitm_title', 'trust_title', 'webview_title', 'nowebview_title', 'error_title']) assert.ok(md.includes(`«${ru.get(key)}»`), `the screen's own words: ${ru.get(key)}`);
    for (const button of ['diag_copy', 'fix_date', 'fix_network', 'fix_webview', 'change_server', 'retry']) assert.ok(md.includes(`«${ru.get(button)}»`), `the button ${ru.get(button)}`);
    assert.match(md, /никогда не обходит/);
    assert.match(md, /ничего никуда не отправляется/, 'the details stay on the phone');
    for (const part of ['ssllabs.com/ssltest', 'Handshake Simulation', '**Android 7.0**', '**Android 7.1.1**', 'Android 8.0 и новее', 'openssl s_client -connect ИМЯ:443 -servername ИМЯ -showcerts', 'check-host.net', 'в Украине и в России']) assert.ok(md.includes(part), part);
    assert.ok(md.includes('96:BC:EC:06:26:49:76:F3:74:60:77:9A:CF:28:C5:A7:CF:E8:A3:C0:AA:E1:1A:8F:FC:EE:05:C0:BD:DF:08:C6'), 'the fingerprint of ISRG Root X1 to check a downloaded file against');
    assert.match(md, /res\/raw\/isrg_root_x1\.pem/);
    assert.match(md, /<certificates src="@raw\/isrg_root_x1" \/>/);
    assert.match(md, /Обязательно проверьте на эмуляторе или телефоне с Android 7\.0/, 'not shipped unverified');
    assert.match(md, /не пытайтесь обойти это в приложении/, 'a server-side cause is fixed on the server');
    const first = md.split('\n').slice(0, 12).join('\n');
    assert.match(first, /до трёх подсказок/);
  });

  it('TROUBLESHOOTING.md has the table of messages and what to do, in the screen\'s own words', () => {
    const md = part(docs('TROUBLESHOOTING.md'), '## 10а. Приложение для Android не открывает страницу', '\n## 11. ');
    for (const c of causes) assert.ok(md.includes(`\`${c}\``), `the code ${c} is named`);
    for (const key of ['clock_title', 'captive_title', 'userca_title', 'mitm_title', 'trust_title', 'webview_title', 'nowebview_title', 'error_title']) assert.ok(md.includes(`«${ru.get(key)}»`), `the screen's own words: ${ru.get(key)}`);
    for (const key of ['fix_date', 'fix_network', 'diag_copy', 'fix_app_settings', 'fix_store']) assert.ok(md.includes(`«${ru.get(key)}»`), `the button ${ru.get(key)}`);
    for (const part of ['neverssl.com', 'ssllabs.com/ssltest', 'openssl s_client', '-showcerts', 'check-host.net', 'в Украине и в России', 'Handshake Simulation']) assert.ok(md.includes(part), part);
    const rows = md.split('\n').filter(l => l.startsWith('| «'));
    assert.equal(rows.length, 8, 'one row for each message of the screen');
    for (const row of rows) assert.equal(row.split(' | ').length, 3, `a row has the message, the cause and the advice: ${row.slice(0, 40)}`);
    assert.match(md, /не обходит ни при каких настройках/);
  });
});

describe('the Back button', () => {
  const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');
  const ui = read('js/ui.js');
  const main = read('js/main.js');
  const shell = read('js/views/shell.js');
  const chat = read('js/views/chat.js');
  const activity = javaSource('MainActivity.java');
  const SECTION_FROM = '// ───────────── the Back button ─────────────';
  const section = ui.slice(ui.indexOf(SECTION_FROM), ui.indexOf('/** Yes/no dialog'));

  /** The Back section of ui.js, run against a fake page: `els` are the overlays that are on screen, in document order. */
  function fakeBack() {
    assert.ok(section.startsWith(SECTION_FROM) && section.length > 400, 'ui.js has the Back section');
    const els = [];
    const dispatched = [];
    const selectors = [];
    const doc = {
      querySelectorAll: (sel) => { selectors.push(sel); return els.filter((e) => e.isConnected); },
      dispatchEvent: (ev) => { dispatched.push(ev); doc.onEscape?.(ev); return true; }
    };
    class FakeKeyboardEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } }
    const api = new Function('document', 'getComputedStyle', 'KeyboardEvent',
      `${section.replace(/\nexport function /g, '\nfunction ')}\nreturn { onBack, closeTopLayer, overlayClose };`)(
      doc, (el) => ({ zIndex: el.z }), FakeKeyboardEvent);
    /** An overlay on screen. `closer`: undefined = a layer of another file (answers to Escape), a function = menu or window, null = a window that cannot be dismissed. */
    const layer = (name, z, closer) => {
      const el = { name, z, isConnected: true, leaving: false, classList: { contains: (c) => c === 'leaving' && el.leaving } };
      els.push(el);
      if (closer !== undefined) api.overlayClose.set(el, closer === null ? null : () => { closer(); el.isConnected = false; });
      return el;
    };
    return { ...api, layer, els, dispatched, selectors, doc };
  }

  it('keeps the Back code in ui.js and main.js, with no way for the page to call the app', () => {
    for (const name of ['onBack', 'closeTopLayer']) assert.match(ui, new RegExp(`\\nexport function ${name}\\(`), `${name} is exported`);
    assert.match(main, /import \{[^}\n]*\bcloseTopLayer\b[^}\n]*\} from '\.\/ui\.js';/, 'main.js imports it on one line (the modulepreload list is read from such lines)');
    assert.match(main, /\nwindow\.__cairnBack = closeTopLayer;/, 'the shell finds it as window.__cairnBack');
    assert.ok(main.indexOf('window.__cairnBack = closeTopLayer;') < main.indexOf('await boot()'), 'and it is there before the app starts, not after the first screen has loaded');
    // the page only answers: no console channel, no request, no message, no prompt — the shell reads the value of the script
    assert.doesNotMatch(section.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''), /\b(console|prompt|alert|confirm|fetch|XMLHttpRequest|sendBeacon|postMessage|WebSocket|Android)\b/, 'the Back section calls nothing outside the page');
    assert.doesNotMatch(javaCode(activity), /addJavascriptInterface|@JavascriptInterface/, 'and the app has no bridge to be called');
    assert.match(section, /const OVERLAYS = '\.menu-layer, \.modal-backdrop, \.mp-layer, \.fv, \.lv';/, 'every kind of layer that lies over the page is found');
  });

  it('closes one layer per press, the top-most first: menu, window, project sheet, drawer, then says that nothing is left', () => {
    const b = fakeBack();
    const closed = [];
    b.layer('window', 900, () => closed.push('window'));
    b.layer('menu', 1000, () => closed.push('menu'));                              // above the window, though it is later in the page only by chance
    const open = { drawer: true, sheet: true };                                    // like panel.isOpen() and S.sidebarOpen: false once closed
    const closer = (name) => () => { if (!open[name]) return false; open[name] = false; closed.push(name); return true; };
    b.onBack(closer('drawer'), 40);
    b.onBack(closer('sheet'), 60);
    const answers = [b.closeTopLayer(), b.closeTopLayer(), b.closeTopLayer(), b.closeTopLayer(), b.closeTopLayer()];
    assert.deepEqual(closed, ['menu', 'window', 'sheet', 'drawer'], 'z-index decides, not the order in which things were opened');
    assert.deepEqual(answers, [true, true, true, true, false], 'true each time something was closed, false when Back is left to the app');
    assert.equal(b.dispatched.length, 0, 'menus and windows are closed by their own function, no key is sent');
    assert.ok(b.selectors.every((s) => s === '.menu-layer, .modal-backdrop, .mp-layer, .fv, .lv'));
  });

  it('closes the layers of other files with an Escape that menus, windows and the drawer ignore; leaves a closing layer alone; consumes Back over a window that cannot be dismissed', () => {
    const b = fakeBack();
    const picker = b.layer('picker', 1000);                                       // .mp-layer: no closer of its own, it answers to Escape
    const viewer = b.layer('viewer', 1100);
    b.doc.onEscape = (ev) => { const top = b.els.filter((e) => e.isConnected && e.closesOnEscape).pop(); if (top) top.isConnected = false; };
    viewer.closesOnEscape = true; picker.closesOnEscape = true;
    assert.equal(b.closeTopLayer(), true);
    assert.equal(b.dispatched.length, 1);
    const key = b.dispatched[0];
    assert.equal(key.type, 'keydown');
    assert.equal(key.key, 'Escape');
    assert.equal(key.cairnBack, true, 'marked, so that the menus, windows and drawer do not take it for the Escape key');
    assert.equal(key.bubbles, true);
    assert.equal(viewer.isConnected, false, 'the viewer (the top-most) answered');
    assert.equal(picker.isConnected, true, 'and the picker below it did not');
    assert.equal(b.closeTopLayer(), true);
    assert.equal(picker.isConnected, false);
    assert.equal(b.closeTopLayer(), false);

    const c = fakeBack();
    const old = c.layer('old', 900, () => { throw new Error('a layer that is closing must not be closed again'); });
    old.leaving = true;
    assert.equal(c.closeTopLayer(), false, 'a layer that is already leaving is not there any more');
    assert.equal(c.dispatched.length, 0);

    const d = fakeBack();
    let touched = 0;
    d.layer('locked', 900, null);                                                  // openModal({ dismissable: false })
    d.onBack(() => { touched++; return true; }, 60);
    assert.equal(d.closeTopLayer(), true, 'Back is used up by the window: the app must not go back behind it');
    assert.equal(d.dispatched.length, 0, 'it is not sent an Escape either');
    assert.equal(touched, 0, 'and nothing beneath it is closed');
  });

  it('skips a closer that has nothing to close, forgets a closer that was removed, and tolerates layers with an automatic z-index', () => {
    const b = fakeBack();
    const log = [];
    const offDrawer = b.onBack(() => { log.push('drawer'); return false; }, 40);    // the drawer is shut, or the screen is wide
    b.onBack(() => { log.push('sheet'); return false; }, 60);                         // the sheet is not open
    assert.equal(b.closeTopLayer(), false);
    assert.deepEqual(log, ['sheet', 'drawer'], 'every closer is asked, the top-most first');
    offDrawer();
    log.length = 0;
    assert.equal(b.closeTopLayer(), false);
    assert.deepEqual(log, ['sheet'], 'a removed closer is not asked again');
    const c = fakeBack();
    const first = c.layer('first', 'auto', () => log.push('first'));
    const second = c.layer('second', 'auto', () => log.push('second'));
    log.length = 0;
    assert.equal(c.closeTopLayer(), true);
    assert.deepEqual(log, ['second'], 'with equal z-index the one that came last goes first');
    assert.ok(first.isConnected && !second.isConnected);
  });

  it('makes menus and windows leave the Back key to closeTopLayer, and register how to close them', () => {
    const keyHandlers = [...ui.matchAll(/\n  function onKey\(e\) \{\n([^\n]*)\n/g)].map((m) => m[1]);
    assert.equal(keyHandlers.length, 2, 'openMenu and openModal each have an onKey');
    for (const first of keyHandlers) assert.match(first, /if \(e\.cairnBack\) return;/, 'and each starts by leaving a Back press alone');
    assert.match(ui, /overlayClose\.set\(layer, close\);/, 'a menu registers its close');
    assert.match(ui, /overlayClose\.set\(backdrop, dismissable \? \(\) => close\(\) : null\);/, 'a window registers its close, or null when it cannot be dismissed');
    const escapeOf = (src, anchor) => src.slice(src.indexOf(anchor), src.indexOf(anchor) + 260);
    assert.match(escapeOf(shell, "e.key === 'Escape'"), /e\.key === 'Escape' && !e\.cairnBack && mq\.matches && S\.sidebarOpen/, 'the drawer does not mistake the Back key for Escape');
  });

  it('registers the drawer (z 40, phones only) and the project sheet (z 60, below 1100 px only) as layers, and lets go of them with the view', () => {
    assert.match(shell, /import \{[^}\n]*\bonBack\b[^}\n]*\} from '\.\.\/ui\.js';/);
    const drawer = /offs\.push\(onBack\(\(\) => \{[^\n]*\n\s*if \(!mq\.matches \|\| !S\.sidebarOpen\) return false;\n\s*setSb\(false, \{ persist: false \}\);\n\s*return true;\n\s*\}, 40\)\);/.exec(shell);
    assert.ok(drawer, 'the drawer closes only while it is a drawer and is open, without remembering that as the person\'s choice, and is z 40 like in css');
    assert.match(read('css/app.css') + read('css/base.css'), /\.sidebar\s*\{[^}]*z-index:\s*40/, 'the css agrees: the drawer is z 40');
    assert.match(chat, /import \{[^}\n]*\bonBack\b[^}\n]*\} from '\.\.\/ui\.js';/);
    const sheet = /offs\.push\(onBack\(\(\) => \{\n\s*if \(!panel\?\.isOpen\(\) \|\| matchMedia\('\(min-width: 1100px\)'\)\.matches\) return false;\n\s*panel\.close\(\);\n\s*return true;\n\s*\}, 60\)\);/.exec(chat);
    assert.ok(sheet, 'the panel closes only while it lies over the chat (below 1100 px, as in chat.css) and is open');
    assert.match(read('css/project.css') + read('css/chat.css'), /\.chat-panel\s*\{[^}]*z-index:\s*60/, 'the css agrees: the sheet is z 60');
    assert.match(read('css/project.css') + read('css/chat.css'), /@media \(max-width: 1099px\)/);
    assert.match(chat, /offs\.forEach\(\(?f\)? => f\(\)\)|offs\.forEach\(\s*\(?[a-z]+\)?\s*=>/, 'the view lets go of all its closers when it is destroyed');
  });

  it('asks the page first in MainActivity, answers only to a plain true, and can never get stuck', () => {
    const code = javaCode(activity, false);                                        // string contents kept: the script is a string
    const back = javaBlock(code, /public void onBackPressed\(\) \{/);
    assert.match(activity, /@Override\s+@SuppressWarnings\("deprecation"\)\s+public void onBackPressed\(\)/, 'still the old callback, which every API level from 24 calls');
    assert.match(back, /web == null \|\| panel\.getVisibility\(\) != View\.GONE/, 'with no page on screen (setup, error, progress) there is nothing to ask');
    assert.match(back, /web\.evaluateJavascript\("window\.__cairnBack&&window\.__cairnBack\(\)", value ->/);
    assert.match(back, /!"true"\.equals\(value\)/, 'only a plain true means a layer was closed; null (no such function yet) or false is the usual Back');
    assert.match(back, /ui\.postDelayed\(giveUp, BACK_ANSWER_MS\)/, 'a watchdog');
    assert.match(back, /ui\.removeCallbacks\(giveUp\)/, 'that the answer cancels');
    assert.equal((back.match(/if \(answered\[0\]\) return;/g) || []).length, 2, 'the watchdog and the answer each give way if the other has already acted');
    assert.equal((back.match(/answered\[0\] = true;/g) || []).length, 2, 'and each says so before acting: one of the two wins, never both');
    const wait = Number(/BACK_ANSWER_MS = (\d+);/.exec(code)?.[1]);
    assert.ok(wait >= 500 && wait <= 3000, `the wait for the page is ${wait} ms: long enough for a busy page, short enough not to feel stuck`);
    const old = javaBlock(code, /private void goBackOrLeave\(\) \{/);
    assert.match(old, /web != null && panel\.getVisibility\(\) == View\.GONE && web\.canGoBack\(\)\) web\.goBack\(\);\s*else moveTaskToBack\(true\);/, 'the old behaviour, unchanged, is what remains');
    assert.equal((code.match(/__cairnBack/g) || []).length, 2, 'the script is the only place the app names the page function');
    assert.ok(code.indexOf('onBackPressed') < code.indexOf('goBackOrLeave()'), 'sanity: the helper is used by the callback');
    assert.equal(/\bfinish\(\)/.test(back), false, 'Back never ends the app');
  });
});

describe('Cairn 1.3 client contracts',()=>{
  const read=rel=>fs.readFileSync(path.join(WEB,rel),'utf8');
  it('loads the main screens and rejects missing, failed and unfinished attachment parts',()=>{
    const result=underBrowserStub(`
      for(const module of ['views/chat','views/shell','views/settings','views/project','markdown','voice']) await load('js/'+module+'.js');
      const {uploadBlocked}=await load('js/views/composer.js');
      const good={status:'done',parts:[{id:'one'}]};
      return [uploadBlocked([]),uploadBlocked([good]),uploadBlocked([good,{status:'error'}]),
        uploadBlocked([{status:'busy'}]),uploadBlocked([{status:'done',parts:[]}]),uploadBlocked([good],true)];
    `);
    assert.deepEqual(result,[false,false,true,true,true,true]);
  });
  it('uses optimistic version checking and limits preview privileges',()=>{
    const source=read('js/views/project.js');
    assert.match(source,/version:ed\.version,branch:ed\.branch/);
    assert.match(source,/const SANDBOX = 'allow-scripts allow-pointer-lock'/);
    assert.match(source,/branch:r\?\.branch/);
  });
  it('keeps draft attachment metadata and a lifecycle hook for Android pause',()=>{
    const source=read('js/views/composer.js');
    assert.match(source,/persistDraft\(\)/); assert.match(source,/att\.restore\(restored\.parts\)/);
    assert.match(source,/cairn-pause/);
    assert.match(read('js/api.js'),/cairn-resume/);
  });
});

describe('Generation 1.7 welcome', () => {
  it('keeps the release scripts in the PWA shell and the one-time film off the install path', () => {
    const {app,files}=describeShell(WEB);
    assert.ok(app.includes('/js/views/generation.js') && app.includes('/js/views/models.js'));
    assert.ok(![...app,...files].some(url=>url.startsWith('/media/cairn-17.')));
  });

  it('limits the dialog to a visible first start, including concurrent tabs and storage fallback', () => {
    const src = fs.readFileSync(path.join(WEB,'js/views/generation.js'),'utf8');
    const init = src.slice(src.indexOf('const key ='),src.indexOf('export function openGeneration(')).replace('export function','function');
    for (const blocked of [false,true]) {
      const data = new Map(), pending=[], hidden=[];
      let opens=0;
      const nav={locks:{request:(name,fn)=>{pending.push(fn);return Promise.resolve();}}};
      const doc={hidden:false,cookie:'',addEventListener:(event,fn)=>hidden.push(fn)};
      const storage={
        getItem(k){if(blocked) throw Error();return data.get(k);},
        setItem(k,v){if(blocked) throw Error();data.set(k,v);}
      };
      const start = (version='1.3.0', eligible=true) => {
        const boot = new Function('navigator','document','localStorage','openGeneration',init+'\nreturn introduceGeneration;');
        boot(nav,doc,storage,()=>opens++)(version,()=>eligible);
      };
      const flush=()=>pending.splice(0).forEach(f=>f());
      start('1.2.0');start('1.4.0');start('1.3.0',false);flush();
      assert.equal(opens,0);
      doc.hidden=true; start();flush();
      assert.equal(opens,0);
      doc.hidden=false;start();start();flush();hidden.forEach(f=>f());
      assert.equal(opens,1);
      start();flush();assert.equal(opens,1);
    }
  });
});

describe('1.4 mobile and desktop presentation',()=>{
  it('uses the same dark palette in both modes and meets 4.7:1 on the three surfaces',()=>{
    const css=fs.readFileSync(path.join(WEB,'css/base.css'),'utf8');
    const luminance=hex=>hex.slice(1).match(/../g).reduce((sum,p,i)=>{
      const x=parseInt(p,16)/255;
      return sum+[.2126,.7152,.0722][i]*(x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
    },0);
    for (const bg of ['#141413','#1D1D1B','#242422']) {
      const color=bg==='#242422'?'#908E83':'#908D83';
      assert.ok((luminance(color)+.05)/(luminance(bg)+.05)>=4.7);
    }
    for (const declaration of ['--paper: #141413','--surface: #1D1D1B','--surface-2: #242422',
      '--surface-3: #2D2C29','--bg-2: #0F0F0E','--muted: #908D83','--muted-raised: #908E83'])
      assert.equal(css.split(declaration).length-1,2);
    assert.match(css,/\.file-card,[^{]*\{\s*--muted: var\(--muted-raised\)/);
  });
  it('distinguishes document and project formats and uses server downloads in the chat',async()=>{
    const types=underBrowserStub(`
      const {fileStyle}=await load('js/file-card.js');
      return ['HTML','docx','pdf','xlsx','pptx','zip','js'].map(ext=>fileStyle('тест.'+ext).type);
    `);
    assert.deepEqual(types,['web','page','pdf','table','slide','archive','code']);
    const chat=fs.readFileSync(path.join(WEB,'js/views/chat.js'),'utf8');
    assert.match(chat,/delivery:'link'/);
    assert.match(chat,/saveAs\(documentFile\.url/);
    assert.doesNotMatch(chat,/createObjectURL/);
    assert.match(javaSource('MainActivity.java'),/DownloadName\.from/);
  });
  it('parses filenames without Android 15, with UTF-8 priority and a safe fallback',{skip:!HAS_JDK},()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cairn-save-'));
    try {
      fs.writeFileSync(path.join(dir,'Harness.java'),String.raw`package com.fieldstone.cairn;
class Harness {
  static void check(String header,String expected) {
    String got=DownloadName.from(header,"file.html");
    if (!expected.equals(got)) throw new AssertionError(got);
  }
  public static void main(String[] args) {
    check("attachment; filename=\"fallback.zip\"; filename*=UTF-8''%D0%A2%D0%B5%D1%81%D1%82%20%2B+A.zip","Тест ++A.zip");
    check("attachment; FILENAME*=utf-8'ru'%2F..%2Freports%2F2026.pdf; filename=demo.pdf","2026.pdf");
    check("attachment; filename*=UTF-8''bad%WW; filename=\"report; a.docx\"","report; a.docx");
    check("attachment; filename=\"expense-tracker.html\"","expense-tracker.html");
    check("attachment; filename*=UTF-8''%FF; filename=budget.xlsx","budget.xlsx");
    check(null,"file.html");
  }
}`);
      for(const [cmd,args] of [['javac',['-encoding','UTF-8','-d',dir,path.join(ANDROID,JAVA,'DownloadName.java'),'Harness.java']],
        ['java',['-cp',dir,'com.fieldstone.cairn.Harness']]]) {
        const r=spawnSync(cmd,args,{cwd:dir,env:JVM_ENV,encoding:'utf8'});
        assert.equal(r.status,0,r.stderr);
      }
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });
});
