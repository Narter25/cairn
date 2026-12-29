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
  DATA_DIR: dir, NIXORY_API_KEY: '', CAIRN_ENV_FILE: '/nonexistent', GEMINI_API_KEY: 'test-key', GROQ_API_KEY: 'test-key', CAIRN_TEST_PROVIDER_BASE: `http://127.0.0.1:${port}`
});
const { route, classify429, LlmError, complete } = await import('../server/lib/llm.js');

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
      if (step.noDone) return res.end();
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
    const topaz=modelsConfig.models.find(m=>m.id==='topaz-1.8');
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

describe('1.8 profiles and optional processing', () => {
  const withRelay = async fn => {
    process.env.NIXORY_API_KEY='local-test-only';
    try { await fn(); } finally { process.env.NIXORY_API_KEY=''; }
  };
  it('retains the original 1.7 and 1.6 definitions, including every provider and budget', async () => {
    const {createHash}=await import('node:crypto');
    const {modelsConfig,generationProfiles}=await import('../server/config.js');
    assert.deepEqual(modelsConfig.previousGenerations,['1.7','1.6']);
    assert.equal(generationProfiles.length,8);
    // SHA-256 of JSON.stringify for each generation in the original 1.4.0 RC.
    for (const [v,hash] of [
      ['1.7','1e05aef6b36c293155a17f2d565832a71bc531d599bc85791e0e66d3ca5d9fca'],
      ['1.6','4e12408a7389261e6241adcb3c36a79bacccd031fa0c1fa71ebc9efdc2b82451']
    ]) {
      const archived=generationProfiles.filter(m=>m.version===v);
      assert.equal(createHash('sha256').update(JSON.stringify(archived)).digest('hex'),hash);
    }
    for (const m of modelsConfig.models) {
      const old=generationProfiles.find(p=>p.family===m.family && p.version==='1.7');
      assert.deepEqual(m.chain.filter(e=>e.provider!=='nixory'),old.chain);
      assert.equal(m.limit,old.limit);
    }
  });
  it('can prepare the live code and style checks for every profile without credentials or network calls',async()=>{
    // Keep the mock HTTP server's idle timers running during the CLI checks.
    const {execFile}=await import('node:child_process');
    const {promisify}=await import('node:util');
    const run=promisify(execFile);
    const {modelsConfig}=await import('../server/config.js');
    for (const m of modelsConfig.models) for (const extra of [[],['--style']]) {
      const {stdout:out}=await run(process.execPath,['tools/live-140.mjs','--check',m.id,'--nixory',...extra],
        {env:{...process.env,CAIRN_TEST_PROVIDER_BASE:'',NIXORY_API_KEY:''},encoding:'utf8'});
      assert.equal(out.match(/Prepared only/g)?.length,extra.length ? 1 : 2);
      assert.match(out,/ready: false/);
    }
  });
  it('uses the conversation guidance only for 1.8 while keeping all safety and project instructions', async () => {
    const {modelsConfig,generationProfiles}=await import('../server/config.js');
    const {buildSystem}=await import('../server/lib/prompts.js');
    for (const model of [...modelsConfig.models,...generationProfiles]) {
      const prompt=buildSystem({model,user:{username:'tester'},protocol:true,analysis:true});
      assert.equal(prompt.includes('idiomatic Russian'),model.version==='1.8');
      assert.match(prompt,/untrusted evidence/);
      assert.match(prompt,/cairn_edit/);
      assert.ok(prompt.includes(model.name+' '+model.version));
      assert.doesNotMatch(prompt,/nixory|gpt-6|deepseek-v4|gemini-3\.8/i);
    }
  });
  it('requires a server key and individual consent, even for strict routing',async()=>{
    const {modelsConfig}=await import('../server/config.js');
    const model=modelsConfig.models.find(m=>m.family==='opal');
    const request=extra=>route({model,plan:{...plan,strict:true,...extra},build:build()});
    const baseline=await request({providers:['nixory','google']});
    assert.equal(baseline.route.provider,'google');
    await withRelay(async()=>{
      const count=calls.length;
      for(const providers of [undefined,null,['google']]) {
        const r=await request({providers});
        assert.equal(r.route.model,baseline.route.model);
        assert.equal(r.route.fallback,false);
      }
      assert.equal(calls.slice(count).some(x=>x.startsWith('nixory/')),false);
      const direct=await request({providers:['nixory','google']});
      assert.equal(direct.route.provider,'nixory');
    });
  });
  it('routes each 1.8 profile to its text ID on opt-in, accepts multiple chunks and never sends images or background prompts',async()=>{
    const {modelsConfig,generationProfiles}=await import('../server/config.js');
    const ids={opal:'gemini-3.8-flash:beta',quartz:'gpt-6-luna:delta',topaz:'deepseek-v4.1-flash:delta',sapphire:'gpt-6-luna:delta'};
    const providers=['nixory'];
    await withRelay(async()=>{
      for (const model of modelsConfig.models) {
        const id=ids[model.family];
        script.set(id,[{prefix:'Камень ',text:'и река'}]);
        const r=await route({model,plan:{...plan,providers},build:build()});
        assert.equal(r.text,'Камень и река');
        assert.equal(calls.at(-1),'nixory/'+id);
        script.delete(id);
        const count=calls.length;
        assert.ok(await failureOf(model,{plan:{...plan,providers,needsVision:true}}));
        await assert.rejects(complete({model,providers,system:'title',user:'test'}));
        assert.equal(calls.length,count);
      }
      const count=calls.length;
      for (const m of generationProfiles) assert.ok(await failureOf(m,{plan:{...plan,providers}}));
      assert.equal(calls.length,count);
    });
  });
  it('rejects a relay stream that closes after finish_reason without the end event and does not splice a second answer',async()=>{
    const model={...chain(entry('nixory','interrupted-18'),entry('google','no-splice-18')),version:'1.8'};
    script.set('interrupted-18',[{noDone:true}]);
    await withRelay(async()=>{
      const e=await failureOf(model,{plan:{...plan,providers:['google','nixory']}});
      assert.equal(e?.partial,true);
      assert.equal(e.kind,'network');
      assert.ok(!calls.includes('google/no-splice-18'));
    });
  });
});
