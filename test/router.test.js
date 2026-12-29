// The model router: tells a per-minute limit from a daily quota, keeps a prompt-token guard, and waits out a short rate limit
// instead of calling a healthy engine "busy".   node --test test/router.test.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freePort } from './helpers.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-router-'));
const port = await freePort();
Object.assign(process.env, {
  DATA_DIR: dir, CAIRN_ENV_FILE: '/nonexistent', GEMINI_API_KEY: 'test-key', GROQ_API_KEY: 'test-key', CAIRN_TEST_PROVIDER_BASE: `http://127.0.0.1:${port}`
});
const { route, classify429, LlmError } = await import('../server/lib/llm.js');

// a scripted provider: each model name has a queue of replies, the last one repeats
const script = new Map();
const calls = [];
const google429 = (quotaId, message = 'You exceeded your current quota, please check your plan and billing details.') => ({
  status: 429, headers: { 'retry-after': '1' },
  body: { error: { code: 429, message, status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] }] } }
});
let server;
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const provider = req.url.split('/')[1];
      const model = JSON.parse(body || '{}').model;
      calls.push(`${provider}/${model}`);
      const q = script.get(model) || [{ ok: true }];
      const step = q.length > 1 ? q.shift() : q[0];
      if (step.status) { res.writeHead(step.status, { 'Content-Type': 'application/json', ...(step.headers || {}) }); res.end(JSON.stringify(step.body || {})); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (step.prefix) res.write(`data: ${JSON.stringify({choices:[{delta:{content:step.prefix}}]})}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: step.delta || {content: step.text ?? 'ok'} }] })}\n\n`);
      if (step.cut) return res.end();
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  }).listen(port, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(async () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const plan = { effort: 'low', needsVision: false, expectLong: false, maxTokens: 500, temperature: 0.2 };
const build = (tokens = 600) => () => ({ messages: [{ role: 'user', content: 'hi' }], tokens });
const chain = (...entries) => ({ id: 'test', maxOutput: 1000, chain: entries });
const entry = (provider, name, extra = {}) => ({ provider, models: [name], vision: false, reasoning: 'prompt', ctx: 100000, ...extra });
const failureOf = async (model, o = {}) => { try { await route({ model, plan, build: build(), ...o }); } catch (e) { return e; } return null; };

describe('classify429', () => {
  it('reads Google\'s structured details: a per-minute limit is short, a per-day limit is a quota', () => {
    const msg = 'You exceeded your current quota, please check your plan and billing details.';
    assert.equal(classify429(msg, '[{"violations":[{"quotaId":"GenerateContentInputTokensPerModelPerMinute-FreeTier"}]}]'), 'rate');
    assert.equal(classify429(msg, '[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]'), 'quota');
  });
  it('treats unclear and per-minute messages as a short limit, and daily or paid-credit messages as a quota', () => {
    assert.equal(classify429('Resource has been exhausted (e.g. check quota).'), 'rate');
    assert.equal(classify429('Rate limit reached for model on tokens per minute (TPM): Limit 8000'), 'rate');
    assert.equal(classify429('Rate limit reached on requests per day (RPD): Limit 1000'), 'quota');
    assert.equal(classify429('Rate limit exceeded: free-models-per-day'), 'quota');
    assert.equal(classify429('Insufficient credits: top up your account'), 'quota');
  });
});

describe('route()', () => {
  it('prefers native reasoning for Topaz code work, keeps the full-size specialist and the compact fallback', async()=>{
    const {modelsConfig}=await import('../server/config.js');
    const topaz=modelsConfig.models.find(m=>m.id==='topaz-1.7');
    for (const provider of ['google','nvidia'])
      assert.ok(topaz.chain.some(e=>e.provider===provider && e.skills.includes('code') && e.reasoning==='native'));
    const specialist=entry('google','specialist',{skills:['code']});
    const native=entry('groq','reasoner',{reasoning:'native'});
    const small=entry('groq','small-edit',{skills:['code'],reasoning:'native',maxOutput:1800});
    const edit={...plan,intent:'code',projectMode:true,effort:'low',maxTokens:16000};
    const run=(...entries)=>route({plan:edit,model:{...chain(...entries),family:'topaz',maxOutput:24000},build:build()});
    assert.equal((await run(small,specialist,native)).route.model,'reasoner');
    assert.equal((await run(small,specialist)).route.model,'specialist');
    const last=await run(small);
    assert.equal(last.route.model,'small-edit');
    assert.equal(last.route.maxTokens,1800);
    assert.equal(last.route.capped,true);
  });
  it('prefers a larger engine for deep work and retains the compact fallback', async () => {
    const small = entry('groq', 'compact', { maxOutput: 2800 });
    const model = chain(small, entry('google', 'large'));
    const deep = { ...plan, effort: 'high' };
    assert.equal((await route({ model, plan: deep, build: build() })).route.model, 'large');
    assert.equal((await route({ model, plan, build: build() })).route.model, 'compact');
    assert.equal((await route({ model: chain(small), plan: { ...deep, expectLong: true }, build: build() })).route.model, 'compact');
  });

  it('keeps one big request from using up the prompt-token guard of the next one (tpmIn), and fails over without calling the engine', async () => {
    const model = chain(entry('google', 'guard-a', { tpmIn: 1000 }), entry('groq', 'guard-b'));
    const first = await route({ model, plan, build: build(600) });
    assert.equal(first.route.model, 'guard-a');
    const second = await route({ model, plan, build: build(600) });
    assert.equal(second.route.model, 'guard-b', 'the second prompt would pass 92% of the per-minute input limit');
    assert.deepEqual(calls.filter(c => c.endsWith('guard-a')), ['google/guard-a']);
  });

  it('waits out a short rate limit when nothing else is free, instead of reporting overload', async () => {
    script.set('wait-a', [google429('GenerateContentInputTokensPerModelPerMinute-FreeTier'), { ok: true, text: 'second try' }]);
    const t0 = Date.now();
    const r = await route({ model: chain(entry('google', 'wait-a')), plan, build: build(), patience: 10_000 });
    assert.equal(r.text, 'second try');
    assert.ok(Date.now() - t0 >= 1500, 'it really waited for the cool-down to pass');
    assert.equal(calls.filter(c => c.endsWith('wait-a')).length, 2);
  });

  it('without patience the same situation is reported at once, and as a rate limit', async () => {
    script.set('nowait-a', [google429('GenerateContentInputTokensPerModelPerMinute-FreeTier')]);
    const e = await failureOf(chain(entry('google', 'nowait-a')));
    assert.ok(e instanceof LlmError && e.kind === 'exhausted');
    assert.equal(e.details[0].kind, 'rate');
  });

  it('does not wait for a daily quota', async () => {
    script.set('daily-a', [google429('GenerateRequestsPerDayPerProjectPerModel-FreeTier')]);
    const t0 = Date.now();
    const e = await failureOf(chain(entry('google', 'daily-a')), { patience: 10_000 });
    assert.equal(e.kind, 'exhausted');
    assert.equal(e.details[0].kind, 'quota');
    assert.ok(Date.now() - t0 < 1500);
  });

  it('a wrong model name falls through to the next engine', async () => {
    script.set('gone-a', [{ status: 404, body: { error: { message: 'models/gone-a is not found' } } }]);
    const r = await route({ model: chain(entry('google', 'gone-a'), entry('groq', 'gone-b')), plan, build: build() });
    assert.equal(r.route.model, 'gone-b');
  });
});

describe('provider completion boundary',()=>{
  for (const [name,step] of Object.entries({empty:{text:''},thought:{delta:{reasoning_content:'private'}},cut:{text:'half',cut:true},openTag:{text:'<think>private'}}))
    it('rejects '+name,async()=>{
      script.set(name,[step]);
      const shown=[];
      const e=await failureOf(chain(entry('google',name)),{hooks:{onText:t=>shown.push(t)}});
      assert.ok(e instanceof LlmError);
      assert.ok(!shown.join('').includes('private'));
      if (name==='cut') assert.equal(e.partial,true);
    });
  it('keeps leading whitespace split over SSE events',async()=>{
    script.set('indent',[{prefix:'\n    ',text:'return answer'}]);
    const r=await route({model:chain(entry('google','indent')),plan,build:build()});
    assert.equal(r.text,'\n    return answer');
  });
});
describe('routing controls',()=>{
  it('uses the configured speciality and reports the actual output budget',async()=>{
    const model=chain(entry('google','ordinary'),entry('groq','special',{skills:['code'],maxOutput:300}));
    const r=await route({model,plan:{...plan,intent:'code'},build:build()});
    assert.equal(r.route.model,'special');
    assert.equal(r.route.maxTokens,300);
    assert.ok(r.route.capped);
    assert.ok(await failureOf(model,{plan:{...plan,intent:'code',strict:true}}));
  });
  it('never sends a request outside the permitted providers',async()=>{
    const model=chain(entry('google','restricted'),entry('groq','permitted'));
    const r=await route({model,plan:{...plan,providers:['groq']},build:build()});
    assert.equal(r.route.model,'permitted'); assert.ok(r.route.fallback);
    assert.ok(await failureOf(model,{plan:{...plan,providers:[]}}));
    assert.ok(!calls.includes('google/restricted'));
  });
});
