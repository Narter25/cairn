// tools/publish-check.js is the last line of defence against putting a secret into a public repository or an APK.
// These tests build small folders with fake secrets (assembled at run time, so this file itself stays clean) and check
// two things: the scanner catches them, and its output never contains the secret it caught.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'publish-check.js');
const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// A believable random-looking token that never has a run of 8 identical characters.
const mix = (n, seed = 3) => Array.from({ length: n }, (_, i) => 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC2eF4hJ6kL8nP0rS2uV4xY6z'[(i * seed + (i >> 2)) % 52]).join('');
const GROQ = 'gsk_' + mix(52);
const GOOGLE = 'AIza' + mix(35, 5);
const MISTRAL = mix(32, 7); // no prefix: only the exact-value check can find this one
const PERSONAL = ['ivan.petrov', 'gmail.com'].join('@'); // a believable private address, assembled at run time

function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-pc-'));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  return dir;
}
function run(dir, ...extra) {
  const r = spawnSync(process.execPath, [SCRIPT, '--dir', dir, ...extra], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { code: r.status, out: r.stdout + r.stderr };
}

describe('publish-check', () => {
  test('a clean tree passes: placeholders, empty keys and made-up addresses are fine', () => {
    const dir = tree({
      'README.md': '# Cairn\nWrite to you@example.com or me@gmail.com. Images: logo@2x.png\n',
      '.env.example': 'GROQ_API_KEY=\nSMTP_PASS=\nFISH_TTS_MODEL=s2.1-pro-free\nMAIL_FROM="Cairn <no-reply@example.com>"\n',
      'docs/KEYS.md': 'GROQ_API_KEY=gsk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\nGEMINI_API_KEY=AIzaSyxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n',
      '.github/workflows/build.yml': 'env:\n  KEYSTORE_PASSWORD: ${{ secrets.KEYSTORE_PASSWORD }}\n  KEY_PASSWORD: "$KEY_PASSWORD"\n',
      'config/providers.json': '{"groq":{"keyEnv":"GROQ_API_KEY","baseUrl":"https://api.groq.com/openai/v1"}}\n',
      'data/.gitkeep': ''
    });
    const r = run(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Ничего лишнего не найдено/);
  });

  test('a real-looking key is caught by shape, and the output shows where but never what', () => {
    const dir = tree({ 'notes.md': `first line\nsecond line\nmy key: ${GROQ}\nand a Google one ${GOOGLE}\n` });
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /notes\.md:3 .*Groq/);
    assert.match(r.out, /notes\.md:4 .*Google/);
    assert.ok(!r.out.includes(GROQ.slice(8, 30)) && !r.out.includes(GOOGLE.slice(8, 30)), 'the output repeated a secret');
  });

  test('.env, key stores and user data are refused by name; data/.gitkeep is allowed', () => {
    const dir = tree({
      '.env': 'GROQ_API_KEY=short\n', 'release.jks': 'binary', 'android/app/build/outputs/app.apk': 'x', 'data/users.json': '{}', 'data/.gitkeep': '',
      'export.cairn-keys': 'dummy', 'legacy.cairn-rollback-random/users.json': '{}',
      'local.properties': 'sdk.dir=/x', 'config/models.local.json': '{}'
    });
    const r = run(dir);
    assert.equal(r.code, 1);
    const reported = (f) => r.out.split('\n').some((l) => l.trim().startsWith(`${f} `));
    for (const f of ['.env', 'export.cairn-keys', 'legacy.cairn-rollback-random/users.json', 'release.jks', 'android/app/build/outputs/app.apk', 'data/users.json', 'local.properties', 'config/models.local.json']) assert.ok(reported(f), `${f} was not reported\n${r.out}`);
    assert.ok(!reported('data/.gitkeep'));
    assert.match(r.out, /чистой копии/, 'the hint about publishing from a clean copy is missing');
  });

  test('config files: a filled-in secret is reported, an expression or an empty value is not', () => {
    const dir = tree({
      '.env.example': 'GROQ_API_KEY=\nBREVO_API_KEY=abcdef123456\n',
      '.github/workflows/a.yml': 'env:\n  KEYSTORE_PASSWORD: hunter2hunter2\n  KEY_PASSWORD: ${{ secrets.KEY_PASSWORD }}\n',
      'android/app/build.gradle': "storePassword System.getenv('KEYSTORE_PASSWORD')\n"
    });
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /\.env\.example:2 /);
    assert.match(r.out, /a\.yml:2 /);
    assert.ok(!/\.env\.example:1 /.test(r.out) && !/a\.yml:3 /.test(r.out) && !/build\.gradle/.test(r.out), r.out);
    assert.ok(!r.out.includes('abcdef123456') && !r.out.includes('hunter2hunter2'));
  });

  test('a personal e-mail address is reported (never printed); made-up ones are not', () => {
    const dir = tree({ 'docs/a.md': `ok: you@example.com you@gmail.com\nnot ok: ${PERSONAL}\n` });
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /docs\/a\.md:2 .*электронной почты/);
    assert.ok(!/a\.md:1 /.test(r.out));
    assert.ok(!r.out.includes('ivan.petrov'));
  });

  test('--env: the exact values from your real .env are found whatever their format, also inside UTF-16 text', () => {
    const envDir = tree({ 'real.env': `MISTRAL_API_KEY=${MISTRAL}\nSMTP_USER=${PERSONAL}\nPORT=8787\nGROQ_API_KEY=\n` });
    const envFile = path.join(envDir, 'real.env');

    const clean = tree({ 'README.md': 'nothing here\n' });
    assert.equal(run(clean, '--env', envFile).code, 0);

    const leaky = tree({ 'docs/oops.md': `intro\nthe key is ${MISTRAL} ok?\n` });
    leaky && fs.writeFileSync(path.join(leaky, 'resources.arsc'), Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from(MISTRAL, 'utf16le')]));
    const r = run(leaky, '--env', envFile);
    assert.equal(r.code, 1);
    assert.match(r.out, /docs\/oops\.md:2 .*MISTRAL_API_KEY/);
    assert.match(r.out, /resources\.arsc.*MISTRAL_API_KEY/);
    assert.ok(!r.out.includes(MISTRAL.slice(4, 24)), 'the output repeated a secret');

    const mailLeak = tree({ 'about.md': `contact: ${PERSONAL}\n` });
    const r2 = run(mailLeak, '--env', envFile);
    assert.equal(r2.code, 1);
    assert.ok(!r2.out.includes('ivan.petrov'));
  });

  test('an unpacked APK passes: the Gradle metadata inside it is not a build output; a real android/build folder still is', () => {
    const apk = tree({
      'AndroidManifest.xml': 'x', 'classes.dex': 'dex', 'resources.arsc': 'arsc', 'res/mipmap-mdpi-v4/ic_launcher.png': 'png',
      'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n', 'META-INF/CERT.SF': 'Signature-Version: 1.0\n', 'META-INF/CERT.RSA': 'cert',
      // every Android Gradle Plugin build puts this file into the APK; it once made the release workflow fail
      'META-INF/com/android/build/gradle/app-metadata.properties': 'appMetadataVersion=1.1\nandroidGradlePluginVersion=8.7.3\n'
    });
    const ok = run(apk);
    assert.equal(ok.code, 0, ok.out);

    const project = tree({ 'android/build/outputs/log.txt': 'x', 'android/app/build/intermediates/a.txt': 'x' });
    const bad = run(project);
    assert.equal(bad.code, 1);
    assert.match(bad.out, /android\/build\/outputs\/log\.txt.*результаты сборки/);
    assert.match(bad.out, /android\/app\/build\/intermediates\/a\.txt.*результаты сборки/);
  });

  test('a symbolic link is refused', (t) => {
    const dir = tree({ 'a.txt': 'x' });
    try { fs.symlinkSync(path.join(dir, 'a.txt'), path.join(dir, 'link.txt')); } catch { return t.skip('symlinks are not available here'); }
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /link\.txt.*ссылка/);
  });

  test('usage errors exit with 2, --help with 0', () => {
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--dir'], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--dir', '/nonexistent-cairn-dir'], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' }).status, 0);
  });
});
