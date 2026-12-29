#!/usr/bin/env node
// Offline stand-ins for every external service, used by the tests and for trying the UI without keys:
//   * OpenAI-compatible /chat/completions (SSE) under /<provider>/…  (set CAIRN_TEST_PROVIDER_BASE=http://127.0.0.1:9100)
//   * Groq Whisper  /groq/audio/transcriptions
//   * Fish Audio    /fish/v1/tts, /fish/v1/asr                      (set CAIRN_TEST_FISH_BASE=http://127.0.0.1:9100/fish); GET /_fish lists what it was asked
//   * web search    /search?q=  and a few pages under /page/…        (set CAIRN_TEST_SEARCH_URL=http://127.0.0.1:9100 CAIRN_TEST_ALLOW_PRIVATE=1)
// Trigger words in the user's message steer the behaviour: [[slow]], [[fail:429]], [[fail:429:google]], [[bad-edit]], [[cut]], [[think]]
import http from 'node:http';
import fs from 'node:fs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = [];                                    // every chat request, newest last (GET /_log)
const fishLog = [];                                // every request to /fish/…, newest last (GET /_fish): { path, reference_id, model }

// a silent MP3 (MPEG-1 Layer III, 128 kbps, 44.1 kHz): 40 frames ≈ 1 s
function silentMp3(frames = 40) {
  const frame = Buffer.alloc(417);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x64;
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hello</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<main>
  <h1>Hello, Cairn</h1>
  <p id="count">Clicks: 0</p>
  <button id="btn">Click me</button>
</main>
<script src="app.js"></script>
</body>
</html>`;
const STYLE_CSS = `:root { color-scheme: light dark; }
body { font: 16px system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #f6f1e7; color: #1d1a14; }
@media (prefers-color-scheme: dark) { body { background: #14120e; color: #f3ecdd; } }
main { text-align: center; }
button { font: inherit; padding: .6em 1.2em; border-radius: 999px; border: 0; background: #e39a0b; color: #1b1200; cursor: pointer; }`;
const APP_JS = `let n = 0;
const out = document.getElementById('count');
document.getElementById('btn').addEventListener('click', () => { n++; out.textContent = 'Clicks: ' + n; console.log('clicked', n); });`;

const hasCyr = (s) => /[Ѐ-ӿ]/.test(s);
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(p => p.type === 'text').map(p => p.text).join('\n') : '');

function plan(body, provider) {
  const msgs = body.messages || [];
  const sys = textOf(msgs[0]?.content) + '\n' + msgs.filter(m=>m.role==='user').map(m=>textOf(m.content)).join('\n');
  const last = msgs[msgs.length - 1];
  const lastText = textOf(last?.content);
  const user = [...msgs].reverse().find(m => m.role === 'user');
  const userText = textOf(user?.content).split('Current request:\n').at(-1);
  const images = Array.isArray(user?.content) ? user.content.filter(p => p.type === 'image_url').length : 0;
  const ru = hasCyr(userText);
  const out = { chunks: [], reasoning: '', finish: 'stop', delay: 18 };

  // ── failures ──
  const f = /\[\[fail:(\d{3})(?::(\w+))?\]\]/.exec(userText);
  if (f && (!f[2] || f[2] === provider)) return { status: Number(f[1]) };
  if (/\[\[echo-key\]\]/.test(userText)) return { status: 401, echoKey: true };      // a provider that repeats the key it was sent in its error message

  // [[own-id]]: the first answer puts its files under a block id the model made up; the server then asks again
  out.ownId = userText.includes('[[own-id]]');
  if (/Nothing was applied: your project tags/.test(lastText)) {
    const prev = textOf([...msgs].reverse().find(m => m.role === 'assistant')?.content);
    return { ...out, delay: 1, text: prev.replace(/^<\/?cairn_batch.*\n?/gm, '') };
  }

  // ── helper calls made by the server itself ──
  if (/short title \(2 to 6 words\)/.test(sys)) return { text: ru ? 'Тестовый чат' : 'Test chat' };
  if (/standalone web search query/.test(sys)) return { text: 'cairn test query' };
  if (/exactly YES or NO/.test(sys)) return { text: /latest|news|price/i.test(userText) ? 'YES' : 'NO' };
  if (/maintain a compact memory/.test(sys)) return { text: 'Summary: the user is testing the assistant.' };

  // reasoning: native engines stream it separately; "prompted" engines are asked to wrap it in <think> tags
  const promptThink = /# Reasoning\nBefore the final answer/.test(sys);
  const wantsThink = /\[\[think\]\]/.test(userText) || body.reasoning_effort || body.thinking || body.reasoning || promptThink;
  if (wantsThink) {
    const r = ru ? 'Разбираю запрос.\nПроверяю варианты и выбираю самый простой.' : 'Reading the request.\nChecking the options and picking the simplest one.';
    if (promptThink) out.inlineThink = r; else out.reasoning = r;
  }
  const heading = /<h1>(Hello[^<]*)<\/h1>/.exec(sys)?.[1] || 'Hello, Cairn';      // the heading as it currently is in the project snapshot

  const protocol = /# Delivering software as project files/.test(sys);
  const inProject = /<project version=/.test(sys);
  if (protocol && userText.includes('[[two-pages]]')) return { ...out, delay:1,
    text:'<cairn_file path="index.html">\n<h1>Hello, Cairn</h1>\n<a href="about.html">About</a>\n</cairn_file>\n<cairn_file path="about.html">\n<p>About</p>\n</cairn_file>' };

  if (protocol && sys.includes('[[syntax-repair]]')) {
    const fixed=lastText.includes('could not be applied');
    return {...out,delay:1,text:'<cairn_file path="sample.js">\n'+(fixed?'const valid = 1;':'const invalid = ;')+'\n</cairn_file>'};
  }
  if (userText.includes('[[source-cut]]')) return {...out,delay:1,finish:'length',text:'From [1] the answer is'};
  // ── repair pass: the server reports failed operations ──
  if (/could not be applied/.test(lastText)) {
    return { ...out, text: `Fixing it.\n\n<cairn_edit path="index.html">\n<<<<<<< SEARCH\n<h1>${heading}</h1>\n=======\n<h1>Hello again</h1>\n>>>>>>> REPLACE\n</cairn_edit>\n\nThe heading is updated to Hello again.` };
  }
  // ── continue after a cut ──
  if (/Your previous reply was cut off/.test(lastText)) return { ...out, text: ' …and here is the rest of the answer, finished properly.' };

  if (protocol && /\[\[bad-edit\]\]/.test(userText) && inProject) {
    return { ...out, text: 'Changing the heading.\n\n<cairn_edit path="index.html">\n<<<<<<< SEARCH\n<h1>This line does not exist</h1>\n=======\n<h1>Never applied</h1>\n>>>>>>> REPLACE\n</cairn_edit>\n\nDone.' };
  }
  if (protocol && inProject && /(change|fix|edit|add|update|rename|измени|добавь|исправь|поменяй|обнови|поправь|убери|увеличь|переделай|замени|не работает)/i.test(userText)) {
    return {
      ...out,
      text: `${ru ? 'Меняю заголовок.' : 'Updating the heading.'}\n\n<cairn_edit path="index.html">\n<<<<<<< SEARCH\n<h1>${heading}</h1>\n=======\n<h1>Hello, edited</h1>\n>>>>>>> REPLACE\n</cairn_edit>\n\n${ru ? 'Готово: заголовок обновлён, остальное не менялось.' : 'Done: only the heading changed, nothing else was touched.'}`
    };
  }
  if (protocol && /(create|build|make|app|page|game|создай|сделай|напиши|страниц|приложени)/i.test(userText)) {
    const intro = ru ? 'Создаю небольшую страницу с кнопкой-счётчиком.' : 'I will create a small page with a click counter.';
    const outro = ru ? 'Готово. Откройте предпросмотр, чтобы увидеть результат.' : 'Done. Open the preview to see it running.';
    const cut = /\[\[cut\]\]/.test(userText);
    const text = `${intro}\n\n<cairn_file path="index.html">\n${INDEX_HTML}\n</cairn_file>\n\n<cairn_file path="style.css">\n${STYLE_CSS}\n</cairn_file>\n\n<cairn_file path="app.js">\n${cut ? APP_JS.slice(0, 60) : APP_JS}\n${cut ? '' : '</cairn_file>\n\n' + outro}`;
    return { ...out, text, finish: cut ? 'length' : 'stop', delay: 6 };
  }

  if (images) {
    const names = /<images[^>]*>([\s\S]*?)<\/images>/.exec(lastText)?.[1]?.trim().split('\n') || [];
    return { ...out, text: `${ru ? 'Вижу изображений' : 'I can see'}: ${images}.\n\n${names.map(n => `- ${n}`).join('\n')}`.trim() };
  }
  if (/<attachment /.test(lastText)) {
    const names = [...lastText.matchAll(/<attachment name="([^"]+)" type="(\w+)"/g)].map(m => `${m[1]} (${m[2]})`);
    return { ...out, text: `${ru ? 'Получены файлы' : 'Attachments received'}: ${names.join(', ')}.` };
  }
  if (/<web_results>/.test(sys)) {
    return { ...out, text: `${ru ? 'По свежим источникам' : 'According to the fresh sources'} [1]: ${/\[1\] ([^\n—]+)/.exec(sys)?.[1]?.trim() || 'result'}.` };
  }
  if (/\[\[cut\]\]/.test(userText)) return { ...out, text: 'This answer will be cut in the middle of a sente', finish: 'length' };
  if (/\[\[slow\]\]/.test(userText)) return { ...out, text: Array.from({ length: 70 }, (_, i) => `word${i + 1}`).join(' '), delay: 140 };

  const voiceMode = /# Speaking aloud/.test(sys);
  if (voiceMode) return { ...out, text: ru ? 'Конечно. Это короткий голосовой ответ.' : 'Sure. This is a short spoken answer.' };

  const md = ru
    ? `## Ответ\n\nВот краткий пример с **выделением**, \`кодом\` и списком:\n\n- первый пункт\n- второй пункт\n- третий пункт\n\n\`\`\`js\nconst sum = (a, b) => a + b;\nconsole.log(sum(2, 3));\n\`\`\`\n\n| Модель | Лимит |\n|---|---|\n| Опал | 100 |\n| Кварц | 60 |\n\nВы написали: «${userText.slice(0, 120)}».`
    : `## Answer\n\nHere is a short example with **emphasis**, \`inline code\` and a list:\n\n- first item\n- second item\n- third item\n\n\`\`\`js\nconst sum = (a, b) => a + b;\nconsole.log(sum(2, 3));\n\`\`\`\n\n| Model | Limit |\n|---|---|\n| Opal | 100 |\n| Quartz | 60 |\n\nYou wrote: "${userText.slice(0, 120)}".`;
  return { ...out, text: md };
}

function sseChunks(res, p, model) {
  const id = `chatcmpl-${Math.random().toString(36).slice(2)}`;
  const send = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
  return (async () => {
    send({ role: 'assistant' });
    if (p.reasoning) for (const part of p.reasoning.match(/.{1,24}/gs)) { send({ reasoning_content: part }); await sleep(12); }
    const text = (p.inlineThink ? `<think>${p.inlineThink}</think>\n\n` : '') + (p.text || '');
    const step = Math.max(3, Math.ceil(text.length / 90));
    for (let i = 0; i < text.length; i += step) { if (res.destroyed) return; send({ content: text.slice(i, i + step) }); await sleep(p.delay ?? 18); }
    send({}, p.finish || 'stop', { usage: { prompt_tokens: 120, completion_tokens: Math.ceil(text.length / 4), total_tokens: 120 + Math.ceil(text.length / 4) } });
    res.write('data: [DONE]\n\n');
    res.end();
  })();
}

async function readBody(req) { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); }

export function startMocks(port = 9100) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
    try {
      if (url.pathname === '/_log') return send(200, log);
      if (url.pathname === '/_fish') return send(200, fishLog);
      if (url.pathname === '/_reset') { log.length = 0; fishLog.length = 0; return send(200, { ok: true }); }

      // chat completions: /<provider>/chat/completions
      const m = /^\/([a-z0-9_-]+)\/chat\/completions$/.exec(url.pathname);
      if (m && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8'));
        const provider = m[1];
        const p = plan(body, provider);
        let start = body.messages[0].content.match(/<cairn_batch id="[\w-]+">/)?.[0];
        if (start && p.ownId) start = '<cairn_batch id="made-up-1">';
        if (start && p.text?.includes('<cairn_')) {
          const i=p.text.indexOf('<cairn_'), j=p.text.lastIndexOf('</cairn_');
          const end = p.finish==='length'?p.text.length:p.text.indexOf('>',j)+1;
          p.text=p.text.slice(0,i)+start+'\n'+p.text.slice(i,end)+'\n</cairn_batch>'+p.text.slice(end);
        }
        log.push({ provider, model: body.model, effort: body.reasoning_effort || body.reasoning?.effort || body.thinking?.type || null, messages: body.messages.length, stream: !!body.stream, auth: req.headers.authorization ? 'yes' : 'no', t: Date.now(), failed: p.status || null });
        if (p.status) return send(p.status, { error: { message: p.status === 429 ? 'Rate limit reached for requests. Please try again in 2s.' : p.echoKey ? `Incorrect API key provided: ${String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')}. Find your key at https://example.com/keys` : 'mock failure', code: p.status } }, p.status === 429 ? { 'Retry-After': '2' } : {});
        if (!body.stream) return send(200, { id: 'x', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: p.text }, finish_reason: p.finish || 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 20 } });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        return await sseChunks(res, p, body.model);
      }

      // model catalogues: /<provider>/models lists every id the config uses for that provider (MOCK_MISSING=a,b hides some)
      const mm = /^\/([a-z0-9_-]+)\/models$/.exec(url.pathname);
      if (mm && req.method === 'GET') {
        const conf = JSON.parse(fs.readFileSync(new URL('../config/models.json', import.meta.url), 'utf8'));
        const hide = (process.env.MOCK_MISSING || '').split(',').filter(Boolean);
        const ids = new Set();
        for (const model of conf.models) for (const e of model.chain) if (e.provider === mm[1]) for (const id of e.models) if (!hide.includes(id)) ids.add(id);
        return send(200, { object: 'list', data: [...ids].map(id => ({ id: mm[1] === 'google' ? `models/${id}` : id, object: 'model' })) });
      }

      if (url.pathname === '/groq/audio/transcriptions' && req.method === 'POST') { await readBody(req); return send(200, { text: 'This is a mock transcription.', language: 'en', segments: [{ start: 5.2, text: 'This is a mock transcription.' }] }); }

      // Fish Audio
      if (url.pathname === '/fish/v1/tts' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        fishLog.push({ path: url.pathname, reference_id: body.reference_id ?? null, model: req.headers.model || null });
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); return res.end(silentMp3());
      }
      if (url.pathname.startsWith('/fish/')) fishLog.push({ path: url.pathname });
      if (url.pathname === '/fish/v1/asr' && req.method === 'POST') { await readBody(req); return send(200, { text: 'This is a mock Fish transcription.', language: 'en' }); }

      // search + pages
      if (url.pathname === '/search') {
        const q = url.searchParams.get('q') || '';
        return send(200, { results: [
          { title: `Mock result about ${q}`, url: `http://127.0.0.1:${port}/page/one`, snippet: 'A short snippet about the topic.' },
          { title: 'Second mock result', url: `http://127.0.0.1:${port}/page/two`, snippet: 'Another snippet.' }
        ] });
      }
      if (url.pathname.startsWith('/page/')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<!doctype html><title>Mock page ${url.pathname.slice(6)}</title><main><h1>Mock page</h1><p>${'This page contains mock facts about the topic. '.repeat(20)}</p></main>`);
      }
      send(404, { error: { message: 'not found' } });
    } catch (e) { try { send(500, { error: { message: e.message } }); } catch { /* closed */ } }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || process.env.MOCK_PORT || 9100);
  startMocks(port).then(() => console.log(`mock services on http://127.0.0.1:${port}`));
}
