// Reproducible, full-batch logistic regression on authored examples only. No chat data or network.
// Each example is [query, ...attachmentKinds]. Set aside test cases in test/assistant.test.js.
import { features } from '../server/lib/effort.js';

const routine = [
  ['Привет'], ['Thanks'], ['Write an invitation'], ['Какой сегодня день?'],
  ['What is a race condition?'], ['Что такое архитектура?'], ['Переведи ошибку'],
  ['What is a TypeError?'], ['Explain this function'], ['Покажи пример кода'],
  ['Summarise the video', 'video'], ['Какая это птица?', 'image'], ['Read this', 'document'],
  ['Transcribe', 'audio'], ['Переведи надпись', 'image'], ['Сколько строк?', 'table'],
  ['Что в файле?', 'code'], ['List files', 'archive'], ['Что такое вероятность?'],
  ['Define integral'], ['Что значит не работает?'], ['Translate the code comment', 'code'],
  ['Сравни цены'], ['Compare these two colours'], ['Проверь орфографию'],
  ['Исправь запятые'], ['Fix a typo'], ['Что такое миграция без простоя?'],
  ['Напиши текст без рифмы'], ['A quiz with tests'], ['Python hello world'],
  ['How to import json'], ['Покажи формулу', 'image'], ['What is an exception in Python?'],
  ['Define memory leak'], ['Что означает слово тест?'], ['Как дела?']
];
const detailed = [
  ['IndexError: list index out of range\nFile x.py:32'], ['TypeError: undefined'],
  ['Traceback (most recent call last)'], ['HTTP 503 на проде'], ['ERR_NETWORK_CHANGED'],
  ['The page freezes'], ['My files are gone, save fails'], ['Не работает вход'],
  ['При запуске падает'], ['Программа зависает', 'video'], ['Вылетает при вызове', 'code'],
  ['Разбери причину сбоя', 'image'], ['Debug this', 'archive'], ['Fix my code and add tests'],
  ['Почини обработчик', 'code'], ['Найди причину по логу', 'document'], ['Investigate this', 'audio'],
  ['Докажи по индукции'], ['Solve this equation'], ['Вычисли интеграл'],
  ['Derive the invariant'], ['Найди вероятность'], ['Prove the theorem without calculus'],
  ['Оцени сложность кода'], ['Оптимальная стратегия с ограничениями'],
  ['Спланируй миграцию'], ['Design scalable architecture'], ['Prevent deadlocks'],
  ['Объясни гонку данных'], ['Refactor with tests', 'code'], ['Compare concurrency strategies'],
  ['Review this implementation', 'code'], ['Проверь решение', 'image'], ['Сопоставь речь и кадры', 'audio','image'],
  ['Analyze these logs', 'document'], ['Сравни тенденции', 'table'], ['Compare designs', 'image'],
  ['Проверь граничные случаи'], ['Напиши тесты', 'code'], ['Preserve this API and add tests', 'archive'],
  ['Analyze the function'], ['Докажи корректность алгоритма', 'code']
];

const data = [routine, detailed].flatMap((rows, y) => rows.map(([q, ...k]) => ({ x: features(q, k), y })));
const w = data[0].x.map(() => 0);
for (let epoch = 0; epoch < 3000; epoch++) {
  const grad = w.map((v, i) => i ? 0.18 * v : 0);
  for (const { x, y } of data) {
    const z = x.reduce((s, v, i) => s + v * w[i], 0);
    const error = 1 / (1 + Math.exp(-z)) - y;
    x.forEach((v, i) => { grad[i] += error * v; });
  }
  w.forEach((_, i) => { w[i] -= grad[i] / data.length; });
}
console.error(`Training examples: ${data.length}`);
console.log(`const weights = [${w.map(v => v.toFixed(5)).join(', ')}]; // trained`);
