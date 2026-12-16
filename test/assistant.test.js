import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { parseCommand, durationMs, atTime, countdown, supportsDeviceActions } from '../web/js/commands.js';
import { needsAnalysis } from '../server/lib/effort.js';
import { planTurn } from '../server/lib/plan.js';
import { excerpt, makeBuilder, renderProject } from '../server/lib/context.js';
import { timedTranscript } from '../server/lib/voice.js';

const model = { name: 'Quartz', version: '1.6', efforts: ['auto', 'low', 'medium', 'high'] };
describe('Adaptive effort', () => {
  it('reproduces the shipped weights with the offline trainer', () => {
    const w = execFileSync(process.execPath, ['tools/train-effort.js'], { encoding: 'utf8' }).trim();
    assert.ok(fs.readFileSync('server/lib/effort.js', 'utf8').includes(w));
  });
  it('distinguishes short troubleshooting and analysis requests from routine ones', () => {
    for (const [q, ...k] of [['Зависает при входе'], ['Сбой после обновления'], ['ReferenceError in ui.js:31'], ['Derive a closed form'], ['Сопоставь два графика','image'], ['Review my patch', 'code'], ['Plan a database migration'], ['Вычисли вероятность события'], ['Сайт не открывается'], ['Traceback in worker'], ['Check for a race condition'], ['Проверь показатели', 'table']]) {
      assert.equal(needsAnalysis(q, k), true, q);
      assert.equal(planTurn({ model, text: q, attachKinds: k }).effort, 'high', q);
    }
    for (const [q, ...k] of [['Привет!'], ['Что такое интеграл?'], ['Define deadlock'], ['What is a SyntaxError?'], ['Переведи ошибку на английский'], ['Describe the scene', 'video'], ['Какая погода?'], ['Read the email', 'image'], ['Write a poem'], ['Hello!'], ['Где заголовок?', 'document'], ['Summarise the recording', 'audio']]) {
      assert.equal(needsAnalysis(q, k), false, q);
    }
  });
  it('respects manual levels and the model ceiling', () => {
    const text = 'Падает приложение после обновления';
    assert.equal(planTurn({ model, text, effort: 'low' }).effort, 'low');
    assert.equal(planTurn({ model: { efforts: ['auto','low','medium'] }, text }).effort, 'medium');
  });
});
describe('Context', () => {
  it('uses the exact line in a stack trace and prioritises the named file over recent edits', () => {
    const src = Array.from({ length: 3000 }, (_, i) => `return items[${i}];`).join('\n');
    const query = 'TypeError at src/list.js:2087:3';
    const out = excerpt(src, query, 1200);
    assert.ok(out.text.length <= 1200);
    const multi = excerpt(src, 'at other.js:340 then src/list.js:2087', 1200, 'src/list.js');
    assert.match(multi.text, /return items\[2086\]/);
    assert.match(out.text, /return items\[2086\]/);
    const project = { list: () => ['other.js', 'src/list.js'].map(path => ({ path, lines: 3000 })), text: () => src };
    const snapshot = renderProject(project, { query, capTokens: 1000, touched: new Set(['other.js']) });
    assert.match(snapshot, /<file path="src\/list.js" partial="true">/);
    assert.match(snapshot, /return items\[2086\]/);
  });
  it('keeps a still image, frames and the transcript together within a small budget', () => {
    const cur = Array.from({ length: 12 }, (_, at) => ({ meta: { kind: 'image', group: 'clip', at }, images: [{ at, group: 'clip', mime: 'image/png', b64: 'YWJj' }] }));
    cur.push({ meta: { kind: 'image', name: 'diagram' }, images: [{ name: 'diagram', mime: 'image/png', b64: 'YWJj' }] },
      { meta: { kind: 'audio', group: 'clip', transcript: true }, text: '[0:08] done', images: [] });
    const build = makeBuilder({ user: { username: 'test' }, model, plan: {}, history: [], text: 'Compare', prep: { cur, past: new Map() }, searchBlock: '<web_results>Data</web_results>' });
    const entry = { provider: 'mock', models: ['demo'], vision: true, promptBudget: 4500 };
    const r = build(entry);
    assert.ok(r.hasImages && r.tokens <= 4500);
    const body = r.messages.at(-1).content[0].text;
    assert.match(body, /diagram/);
    assert.match(body, /0:11/);
    assert.match(body, /0:08\] done/);
    assert.match(r.messages[0].content, /Speech transcripts/);
    assert.ok(build({ ...entry, vision: false }).skip);
  });
  it('keeps untimed speech plain and uses valid segment starts', () => {
    assert.equal(timedTranscript({ text: 'text' }), 'text');
    assert.equal(timedTranscript({ text: 'text', segments: [{ start: null, text: 'a' }] }), 'text');
    assert.equal(timedTranscript({ segments: [{ start: 61.2, text: 'hello' }] }), '[1:01] hello');
  });
});

describe('Local commands', () => {
  const now = new Date(2026, 4, 20, 20, 0).getTime();
  it('handles bilingual durations and combined units', () => {
    for (const [q, ms] of [['Поставь таймер на 1 час 15 минут.',4500000], ['запусти таймер на пять минут',300000], ['Таймер на полчаса',1800000], ['Set a 10-minute timer',600000], ['Start a timer for 1m 30s',90000], ['timer for 1.5 hours',5400000]]) {
      assert.deepEqual(parseCommand(q, now), { type: 'start', due: now + ms }, q);
    }
    assert.equal(countdown(1), '00:01');
    assert.equal(countdown(3600150), '01:00:01');
  });
  it('keeps Android actions separate from local countdowns and requires an updated shell', () => {
    for (const [q, action] of [
      ['Пожалуйста, поставь мне будильник на 07:30.', 'alarm:07:30'], ['разбуди меня в 7 утра', 'alarm:07:00'],
      ['Заведи будильник на 8 вечера', 'alarm:20:00'], ['set an alarm for 12 am', 'alarm:00:00'],
      ['Wake me up at 8:05 PM', 'alarm:20:05'], ['set alarm for 12:45 pm', 'alarm:12:45'],
      ['Поставь системный таймер на 1 час 20 минут', 'timer:4800'], ['set a system timer for 20 seconds', 'timer:20'],
      ['Покажи будильники', 'alarms'], ['Открой настройки Wi-Fi', 'wifi'], ['open bluetooth settings', 'bluetooth'],
      ['Открой настройки экрана', 'display'], ['open sound settings', 'sound'], ['Открой настройки энергосбережения', 'battery']
    ]) assert.deepEqual(parseCommand(q), { type: 'device', action }, q);
    for (const ua of ['CairnApp/1.2.0', 'CairnApp/1.2.0-dev.42', 'wv CairnApp/1.10.1', 'wv CairnApp/2.0.0']) assert.ok(supportsDeviceActions(ua));
    for (const ua of ['Chrome/128.0', 'CairnApp/1.1.1', 'CairnApp/1.1.9', 'CairnApp/0.8.0']) assert.ok(!supportsDeviceActions(ua));
  });
  it('rejects invalid alarm times and never dispatches quoted or chained requests', () => {
    for (const q of ['будильник на 24:10', 'будильник на 7:60', 'set alarm for 00:01 am']) assert.equal(parseCommand(q).type, 'invalidAlarm');
    for (const q of ['будильник на 7 и отправь сообщение', '“set an alarm for 12 am”', 'open wifi\nopen settings',
      'Как открыть настройки экрана?', 'sample: open sound settings', 'open bluetooth https://example.com', 'system timer for 25 hours']) {
      assert.notEqual(parseCommand(q)?.type, 'device', q);
    }
  });
  it('uses the next local occurrence, even after midnight', () => {
    const next = new Date(2026, 4, 21, 7, 45).getTime();
    assert.equal(parseCommand('Установи таймер на 07:45', now).due, next);
    assert.equal(parseCommand('set a timer until 7:45 am', now).due, next);
    assert.equal(atTime('9:30 pm', now), new Date(2026, 4, 20, 21, 30).getTime());
    for (const v of ['24:15','00:60','29:99','00:10 am']) assert.equal(atTime(v, now), null);
  });
  it('does not execute code, mentions, invalid quantities or quoted instructions', () => {
    for (const s of ['0s','-3s','100h','999999999s','1h 2h','5m garbage','3','1.2.3s']) assert.equal(durationMs(s), null, s);
    for (const s of ['“cancel timer”','Создай таймер на сайте','Таймер на странице', 'write a timer for 30 seconds', 'do not set a timer for 10 minutes', 'Поставь таймер на 5 минут\nи закрой чат', '`open settings`']) assert.equal(parseCommand(s), null, s);
    assert.equal(parseCommand('Таймер на 0 минут').type, 'invalid');
  });
  it('recognises explicit timer controls, navigation and theme changes', () => {
    for (const [q,type] of [['поставь таймер на паузу','pause'],['продолжи таймер','resume'],['stop my timer','cancel'],['покажи таймеры','list'],['открой настройки','settings'],['open artifacts','artifacts']]) assert.equal(parseCommand(q).type,type);
    assert.equal(parseCommand('Включи тёмную тему').value, 'dark');
    assert.equal(parseCommand('Use system theme').value, 'auto');
    assert.deepEqual(parseCommand('Убери фон чатов'), { type: 'background', value: false });
    assert.deepEqual(parseCommand('Enable chat background'), { type: 'background', value: true });
  });
});
