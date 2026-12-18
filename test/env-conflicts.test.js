// A value that comes from somewhere other than .env (a shell `export`), or from a different line than the one you edited,
// is reported by name; the values themselves are never printed.   node --test test/
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, freePort, sleep } from './helpers.js';

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

/** Runs `argv` in a fresh process whose configuration is exactly `env` plus a .env file holding `fileText`. */
function child(argv, fileText, env, { input } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-envc-'));
  const file = path.join(dir, 'test.env');
  fs.writeFileSync(file, fileText, { mode: 0o600 });
  try {
    const r = spawnSync(process.execPath, argv, {
      cwd: ROOT, encoding: 'utf8', timeout: 60_000, input,
      env: { PATH: process.env.PATH, HOME: dir, CAIRN_ENV_FILE: file, DATA_DIR: path.join(dir, 'data'), ...env }
    });
    return { ...r, out: strip(`${r.stdout}${r.stderr}`) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The loader's verdict: { conflicts, groq, tavily } for the given .env text and shell environment. */
function load(fileText, env = {}) {
  const r = child(['--input-type=module', '-e', `
    const c = await import('./server/config.js');
    console.log(JSON.stringify({ conflicts: c.envConflicts(), groq: c.providerKeys('groq'), tavily: c.cfg.search.tavily }));`], fileText, env);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

describe('the .env loader reports where a value really comes from', () => {
  it('names a variable that is exported in the shell and also written in .env with another value; the exported one wins', () => {
    const r = load('GROQ_API_KEY=gsk_from_the_file_0123456789\n', { GROQ_API_KEY: 'gsk_from_the_shell_0123456789' });
    assert.deepEqual(r.conflicts, { shadowed: ['GROQ_API_KEY'], duplicated: [] });
    assert.deepEqual(r.groq, ['gsk_from_the_shell_0123456789']);
  });
  it('does not complain when both places hold the same value, quoted or not', () => {
    const r = load('TAVILY_API_KEY="tvly-same-value-0123"\nGROQ_API_KEY=gsk_same_0123456789 # my key\n', { TAVILY_API_KEY: 'tvly-same-value-0123', GROQ_API_KEY: 'gsk_same_0123456789' });
    assert.deepEqual(r.conflicts, { shadowed: [], duplicated: [] });
  });
  it('does not complain about an empty line in .env: nothing there is being overridden', () => {
    const r = load('GROQ_API_KEY=\n', { GROQ_API_KEY: 'gsk_from_the_shell_0123456789' });
    assert.deepEqual(r.conflicts, { shadowed: [], duplicated: [] });
    assert.deepEqual(r.groq, ['gsk_from_the_shell_0123456789']);
  });
  it('does name an exported but empty variable that hides a filled .env line', () => {
    const r = load('GROQ_API_KEY=gsk_from_the_file_0123456789\n', { GROQ_API_KEY: '' });
    assert.deepEqual(r.conflicts, { shadowed: ['GROQ_API_KEY'], duplicated: [] });
    assert.deepEqual(r.groq, []);
  });
  it('names a variable written twice with different values; the first line is the one that counts', () => {
    const r = load('# copied from .env.example, then filled in below\nTAVILY_API_KEY=\nGROQ_API_KEY=gsk_one_0123456789\nTAVILY_API_KEY=tvly-the-real-key-0123\n');
    assert.deepEqual(r.conflicts, { shadowed: [], duplicated: ['TAVILY_API_KEY'] });
    assert.equal(r.tavily, '');
  });
  it('does not complain when a repeated line says the same thing', () => {
    const r = load('GROQ_API_KEY=gsk_twice_0123456789\nexport GROQ_API_KEY="gsk_twice_0123456789"\n');
    assert.deepEqual(r.conflicts, { shadowed: [], duplicated: [] });
    assert.deepEqual(r.groq, ['gsk_twice_0123456789']);
  });
  it('reports both problems when both are there', () => {
    const r = load('GROQ_API_KEY=gsk_first_0123456789\nGROQ_API_KEY=gsk_second_0123456789\n', { GROQ_API_KEY: 'gsk_shell_0123456789' });
    assert.deepEqual(r.conflicts, { shadowed: ['GROQ_API_KEY'], duplicated: ['GROQ_API_KEY'] });
  });
  it('reports names only, never values', () => {
    const r = load('GROQ_API_KEY=gsk_file_secret_0123456789\nTAVILY_API_KEY=\nTAVILY_API_KEY=tvly_second_secret_0123\n', { GROQ_API_KEY: 'gsk_shell_secret_0123456789' });
    assert.deepEqual(r.conflicts, { shadowed: ['GROQ_API_KEY'], duplicated: ['TAVILY_API_KEY'] });
    assert.ok(!/secret/.test(JSON.stringify(r.conflicts)));
  });
});

describe('npm run doctor', () => {
  const doctor = (fileText, env) => child(['tools/doctor.js'], fileText, env);

  it('says that the shell, not .env, is the source of a value, and how to fix it, without printing any value', () => {
    const r = doctor('GROQ_API_KEY=gsk_real_file_value_0123456789\n', { GROQ_API_KEY: 'вставить' });
    assert.match(r.out, /Переменные окружения перекрывают test\.env: GROQ_API_KEY/);
    assert.match(r.out, /используется значение из окружения, а не из файла/);
    assert.match(r.out, /unset GROQ_API_KEY/);
    assert.match(r.out, /GROQ_API_KEY — это не ключ/);
    assert.match(r.out, /оно взято из окружения, а не из \.env/);
    assert.match(r.out, /перекрывает \.env, поэтому правка файла не поможет/);
    assert.ok(!r.out.includes('вставить') && !r.out.includes('gsk_real_file_value'), 'values stay out of the report');
  });
  it('gives the ordinary advice when the bad value is in .env itself', () => {
    const r = doctor('GROQ_API_KEY=вставить\n', {});
    assert.match(r.out, /GROQ_API_KEY — это не ключ/);
    assert.match(r.out, /Впишите настоящий ключ/);
    assert.ok(!/перекрыва|из окружения/.test(r.out));
  });
  it('points at a name written more than once in .env', () => {
    const r = doctor('TAVILY_API_KEY=\nTAVILY_API_KEY=tvly-the-real-key-0123\n', {});
    assert.match(r.out, /В test\.env одно имя записано несколько раз: TAVILY_API_KEY/);
    assert.match(r.out, /действует только первая строка/);
    assert.ok(!r.out.includes('tvly-the-real-key'));
  });
  it('stays quiet when nothing is in conflict', () => {
    const r = doctor('GROQ_API_KEY=gsk_fine_0123456789\n', {});
    assert.ok(!/перекрыва|записано несколько раз/.test(r.out));
  });
});

describe('the start-up banner', () => {
  /** Starts the real server, waits until it answers, and returns everything it printed. */
  async function banner(fileText, env) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-envc-'));
    const file = path.join(dir, 'test.env');
    fs.writeFileSync(file, fileText, { mode: 0o600 });
    const port = await freePort();
    const proc = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
      env: { PATH: process.env.PATH, HOME: dir, CAIRN_ENV_FILE: file, DATA_DIR: path.join(dir, 'data'), PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: `http://127.0.0.1:${port}`, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { out += d; });
    try {
      for (let i = 0; i < 80; i++) {
        try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch { /* not yet */ }
        await sleep(100);
        if (i === 79) throw new Error(`server did not start:\n${out}`);
      }
      return strip(out);
    } finally { proc.kill('SIGTERM'); await new Promise((r) => proc.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); }
  }

  it('warns about an exported variable that hides .env, naming it but not its value', async () => {
    const out = await banner('GROQ_API_KEY=gsk_file_value_0123456789\n', { GROQ_API_KEY: 'gsk_shell_value_0123456789' });
    assert.match(out, /WARNING {3}: GROQ_API_KEY is also in \.env, but the value already in the environment/);
    assert.match(out, /unset GROQ_API_KEY/);
    assert.ok(!/gsk_(file|shell)_value/.test(out));
  });
  it('warns about a name written twice with different values', async () => {
    const out = await banner('TAVILY_API_KEY=\nTAVILY_API_KEY=tvly-the-real-key-0123\n', {});
    assert.match(out, /WARNING {3}: TAVILY_API_KEY appears more than once in \.env with different values; only the first line counts/);
    assert.ok(!out.includes('tvly-the-real-key'));
  });
  it('prints no such warning when everything is in order', async () => {
    const out = await banner('GROQ_API_KEY=gsk_fine_0123456789\n', {});
    assert.ok(!/also in \.env|more than once in \.env/.test(out));
  });
});
