#!/usr/bin/env node
// Start the real server against offline mock providers (no keys, no network): handy for trying the UI,
// for automated browser tests and for demos.   node tools/dev-mock.js [port] [dataDir]
// E-mails are written to <dataDir>/outbox/*.eml (that is where recovery codes show up).
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMocks } from '../test/mock-servers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 8787);
const dataDir = path.resolve(process.argv[3] || path.join(root, 'data-dev'));
const mockPort = port + 1000;

await startMocks(mockPort);
const base = `http://127.0.0.1:${mockPort}`;
const keys = Object.fromEntries(['GEMINI', 'GROQ', 'NVIDIA', 'OPENROUTER', 'MISTRAL', 'DEEPSEEK', 'CEREBRAS'].map(k => [`${k}_API_KEY`, 'mock-key']));
const env = {
  ...process.env, ...keys,
  PORT: String(port), HOST: '127.0.0.1', PUBLIC_URL: process.env.PUBLIC_URL ?? `http://127.0.0.1:${port}`, DATA_DIR: dataDir, CAIRN_ENV_FILE: '/nonexistent',
  CAIRN_TEST_PROVIDER_BASE: base, CAIRN_TEST_FISH_BASE: `${base}/fish`, CAIRN_TEST_SEARCH_URL: base, CAIRN_TEST_ALLOW_PRIVATE: '1',
  FISH_API_KEY: 'mock-fish', MAIL_TRANSPORT: 'file', MAIL_FROM: 'Cairn <no-reply@localhost>', REGISTRATION: 'open'
};
console.log(`[dev-mock] mocks on ${base}, app on http://127.0.0.1:${port}, data in ${dataDir}`);
const child = spawn(process.execPath, [path.join(root, 'server/index.js')], { env, stdio: 'inherit' });
child.on('exit', (c) => process.exit(c ?? 0));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
