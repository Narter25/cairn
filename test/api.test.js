// End-to-end API tests against the real server with mock providers.   node --test test/
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openVault } from '../server/lib/vault.js';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { startServer, Client, ask, sleep } from './helpers.js';

let srv;
let c;            // the main user
const PW = 'correct-horse-9';

// .eml files hold base64 parts: decode the readable text (subject + text/plain body) so tests can look inside
function decodeMail(raw) {
  const head = raw.split(/\r?\n\r?\n/)[0];
  const subj = /Subject: (.*)/.exec(head)?.[1] || '';
  const subject = subj.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const part = /Content-Type: text\/plain[^\n]*\r?\n(?:Content-Transfer-Encoding: base64\r?\n)?\r?\n([\s\S]*?)\r?\n--/.exec(raw)?.[1] || '';
  const body = /base64/i.test(raw.slice(raw.indexOf('text/plain'), raw.indexOf('text/plain') + 200)) ? Buffer.from(part.replace(/\s+/g, ''), 'base64').toString('utf8') : part;
  return { to: /To: (.*)/.exec(head)?.[1]?.trim() || '', subject, body, text: `${subject}\n${body}` };
}
const outbox = (s = srv) => { try { return fs.readdirSync(path.join(s.dir, 'outbox')).sort().map(f => decodeMail(openVault(s.dir).readSync(path.join(s.dir, 'outbox', f)).toString('utf8'))); } catch { return []; } };
const lastCode = (to, s = srv) => {
  const mails = outbox(s).filter(m => m.to.toLowerCase().includes(to.toLowerCase()) && /\b\d{6}\b/.test(m.body));
  return /\b(\d{6})\b/.exec(mails[mails.length - 1]?.body || '')?.[1];
};
// A new account can do nothing until its e-mail address is confirmed: enter the code from the outbox
async function confirmEmail(client, email, s = srv) {
  const r = await client.post('/api/auth/verify', { code: lastCode(email, s) });
  assert.equal(r.status, 200, `confirming ${email}`);
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

before(async () => { srv = await startServer({ env: { LIMIT_OPAL_1_6: '3' } }); c = new Client(srv.base); });
after(async () => { await srv.stop(); });

describe('basics and security', () => {
  it('carries the existing 1.6 window into 1.8 without resetting usage if 1.6 has been retired', () => {
    const dir = fs.mkdtempSync(path.join(srv.dir, 'migration-'));
    const start = Date.now() - 1500;
    const db = openVault(dir, '', true), usage = path.join(dir, 'usage.json');
    fs.writeFileSync(usage, db.seal(usage, JSON.stringify({ u: { one: { 'topaz-1.6': { start, count: 2 } } } })));
    const script = `
      import { modelsConfig } from './server/config.js';
      modelsConfig.previousGenerations = [];
      const { resolveModelId, status, reserve, flushLimits } = await import('./server/lib/limits.js');
      const id = resolveModelId('topaz-1.6');
      const before = status('one', id);
      reserve('one', id);
      await flushLimits();
      console.log(JSON.stringify({ id, before, after: status('one', id) }));`;
    const r = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DATA_DIR: dir, LIMIT_TOPAZ_1_6: '4', LIMIT_TOPAZ_1_7: '5' }
    }));
    assert.equal(r.id, 'topaz-1.8');
    assert.equal(r.before.remaining, 3);
    assert.equal(r.before.resetsAt, start + r.before.windowMs);
    assert.equal(r.after.used, 3);
    assert.deepEqual(JSON.parse(db.readSync(usage)).u.one, { 'topaz-1.8': { start, count: 3 } });
  });

  it('keeps exact generation IDs while sharing the existing 1.6 window', () => {
    const dir = fs.mkdtempSync(path.join(srv.dir, 'parallel-'));
    const start = Date.now() - 1500;
    const db = openVault(dir, '', true), usage = path.join(dir,'usage.json');
    fs.writeFileSync(usage,db.seal(usage,JSON.stringify({u:{one:{'topaz-1.6':{start,count:2}}}})));
    const script = `
      import { resolveModelId, modelById, status, reserve, flushLimits } from './server/lib/limits.js';
      import { generationProfiles } from './server/config.js';
      import assert from 'node:assert/strict';
      for (const profile of generationProfiles) {
        assert.equal(resolveModelId(profile.id),profile.id);
        assert.equal(modelById(profile.id),profile);
      }
      assert.equal(resolveModelId('topaz'),'topaz-1.8');
      assert.equal(resolveModelId(null),'quartz-1.8');
      assert.equal(status('one','topaz-1.7').remaining,3);
      assert.equal(status('one','topaz-1.6').remaining,3);
      reserve('one','topaz-1.6'); reserve('one','topaz-1.7');
      await flushLimits();`;
    execFileSync(process.execPath,['--input-type=module','-e',script],{
      env:{...process.env, DATA_DIR:dir, LIMIT_TOPAZ_1_6:'4', LIMIT_TOPAZ_1_7:'5'}
    });
    const account = JSON.parse(db.readSync(usage)).u.one;
    assert.deepEqual(account,{'topaz-1.8':{start,count:4}});
  });

  it('merges live windows once, preserves older counts, and refunds the correct family across restarts', () => {
    const dir=fs.mkdtempSync(path.join(srv.dir,'windows-'));
    const db=openVault(dir,'',true), file=path.join(dir,'usage.json');
    const start=Date.now()-4000;
    fs.writeFileSync(file,db.seal(file,JSON.stringify({u:{one:{
      'sapphire-1':{start:start-5*3600000,count:12},
      'sapphire-1.5':{start:start-100,count:1,charges:['same']},
      'sapphire-1.6':{start,count:2,charges:['same','second']},
      'sapphire-1.7':{start:start-500,count:2}
    }}})));
    const run=body=>execFileSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {status,reserve,refund,flushLimits,resetUser} from './server/lib/limits.js';
      const versions=['1.8','1.7','1.6','1.5','1'].map(v=>'sapphire-'+v);
      const start=${start};
      const check=n=>{for(const id of versions){
        const q=status('one',id);
        assert.equal(q.used,n);assert.equal(q.remaining,4-n);assert.equal(q.model,id);
        assert.equal(q.resetsAt,n ? start+q.windowMs : null);
      }};
      ${body}
      await flushLimits();`],{env:{...process.env,DATA_DIR:dir,LIMIT_SAPPHIRE_1_7:'4',LIMIT_SAPPHIRE_1_6:'100'}});
    run(`check(4);
      for (const id of versions) assert.throws(()=>reserve('one',id,'new'),{status:429,code:'limit'});
      assert.equal(status('two','sapphire-1.6').remaining,4);
      assert.equal(status('one','quartz-1.7').used,0);
      reserve('one','sapphire-1','second');
      refund('one','sapphire-1.5','same'); refund('one','sapphire-1.6','same');
      check(3);`);
    assert.deepEqual(JSON.parse(db.readSync(file)).u.one,{'sapphire-1.8':{start,count:3,charges:['second']}});
    run(`check(3);
      reserve('one','sapphire-1','new');check(4);
      const reset=status('one','sapphire-1.7').resetsAt;
      Date.now=()=>reset;check(0);
      reserve('one','sapphire-1.5','next');assert.equal(status('one','sapphire-1.7').used,1);
      resetUser('one','sapphire-1.6');check(0);`);
  });

  it('upgrades 1.6 selections once even after an interrupted boot, preserving history and later manual choices', () => {
    const dir=fs.mkdtempSync(path.join(srv.dir,'selections-'));
    const db=openVault(dir,'',true);
    const write=(name,data)=>{
      const file=path.join(dir,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,db.seal(file,typeof data==='string'?data:JSON.stringify(data)));
    };
    write('secret.key','a'.repeat(64));
    write('users.json',{users:{
      alpha:{id:'alpha',username:'alpha',settings:{model:'quartz-1.6',lang:'ru'}},
      beta:{id:'beta',username:'beta',settings:{model:'opal-1.5'}}
    }});
    const chats={chat01:{id:'chat01',model:'topaz-1.6',updatedAt:123,workspace:'demo',pinned:true},
      chat02:{id:'chat02',model:'sapphire-1.5'},chat03:{id:'chat03',model:null}};
    write('chats/alpha/index.json',{chats});
    write('chats/alpha/chat01.json',{messages:[{model:'topaz-1.6',text:'Исходный ответ'}],summary:'resumé',branches:[{id:'v1'}]});
    const file=path.join(dir,'chats/alpha/chat01.json'),before=fs.readFileSync(file);
    const run=body=>execFileSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import * as auth from './server/lib/auth.js';
      import * as chats from './server/lib/chats.js';
      import {previousModels} from './server/lib/limits.js';
      const models = previousModels.filter(m=>m.version==='1.7');
      import {flushAll} from './server/lib/store.js';
      const boot=()=>auth.upgradeSelections17(models,chats.upgradeIndex);
      ${body}
      await flushAll();`],{env:{...process.env,DATA_DIR:dir}});
    run(`await assert.rejects(auth.upgradeSelections17(models,async(uid,moves)=>{
        await chats.upgradeIndex(uid,moves);throw Error('interrupted');
      }),/interrupted/);
      assert.equal(auth.getUser('alpha').settings.model,'quartz-1.6');`);
    run(`await boot();
      assert.deepEqual(auth.getUser('alpha').settings,{model:'quartz-1.7',lang:'ru'});
      assert.equal(auth.getUser('beta').settings.model,'opal-1.5');
      assert.deepEqual(chats.getMeta('alpha','chat01'),{...${JSON.stringify(chats.chat01)},model:'topaz-1.7'});
      assert.equal(chats.getMeta('alpha','chat02').model,'sapphire-1.5');
      assert.equal(chats.getMeta('alpha','chat03').model,null);
      auth.updateSettings(auth.getUser('alpha'),{model:'quartz-1.6'});
      chats.touch('alpha','chat01',{model:'topaz-1.6'});`);
    run(`await boot();
      assert.equal(auth.getUser('alpha').settings.model,'quartz-1.6');
      assert.equal(chats.getMeta('alpha','chat01').model,'topaz-1.6');`);
    assert.deepEqual(fs.readFileSync(file),before);
  });

  it('updates 1.7 defaults once, preserves manual choices and never rewrites chats for 1.8', () => {
    const dir=fs.mkdtempSync(path.join(srv.dir,'defaults-'));
    const db=openVault(dir,'',true);
    const write=(name,data)=>{
      const file=path.join(dir,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,db.seal(file,typeof data==='string'?data:JSON.stringify(data)));
    };
    write('secret.key','a'.repeat(64));
    write('users.json',{users:{
      ada:{id:'ada',username:'ada',settings:{model:'quartz-1.7',lang:'ru'}},
      bob:{id:'bob',username:'bob',settings:{model:'opal-1.6'}}
    }});
    write('chats/ada/index.json',{chats:{old:{id:'old',model:'sapphire-1.7'}}});
    const file=path.join(dir,'chats/ada/index.json'), before=fs.readFileSync(file);
    const boot=body=>execFileSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import * as auth from './server/lib/auth.js';
      import {models,resolveModelId} from './server/lib/limits.js';
      await auth.upgradeDefaults18(models);
      assert.equal(auth.getUser('bob').settings.model,'opal-1.6');
      assert.equal(resolveModelId('topaz-1.5'),'topaz-1.8');
      assert.equal(resolveModelId('opal-1'),'opal-1.8');
      assert.equal(resolveModelId('sapphire-1.7'),'sapphire-1.7');
      ${body}
      await auth.flushAuth();`],{env:{...process.env,DATA_DIR:dir}});
    boot(`assert.deepEqual(auth.getUser('ada').settings,{model:'quartz-1.8',lang:'ru'});
      auth.updateSettings(auth.getUser('ada'),{model:'quartz-1.7'});`);
    boot(`assert.equal(auth.getUser('ada').settings.model,'quartz-1.7');`);
    assert.deepEqual(fs.readFileSync(file),before);
  });

  it('health and anonymous session', async () => {
    const h = await c.get('/api/health');
    assert.equal(h.data.ok, true);
    const s = await c.get('/api/session');
    assert.equal(s.data.user, null);
    assert.deepEqual(s.data.features.paidFamilies,[]);
    assert.equal(s.data.models.length, 4);
    assert.deepEqual(s.data.models.map(m => m.label), ['Opal 1.8', 'Quartz 1.8', 'Topaz 1.8', 'Sapphire 1.8']);
    assert.ok(!JSON.stringify(s.data).includes('mock-key'));
  });
  it('requires sign-in and the CSRF header', async () => {
    assert.equal((await c.get('/api/chats')).status, 401);
    const r = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    const r2 = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cairn': '1', Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(r2.status, 403);
  });
});

describe('accounts', () => {
  it('validates registration', async () => {
    const base = { username: 'alice', password: PW, email: 'alice@example.com', birth: '1990-05-17' };
    assert.equal((await c.post('/api/auth/register', { ...base, password: 'short' })).data.error.code, 'weak_password');
    assert.equal((await c.post('/api/auth/register', { ...base, email: 'nope' })).data.error.code, 'bad_email');
    assert.equal((await c.post('/api/auth/register', { ...base, username: 'a b' })).data.error.code, 'bad_username');
    const young = new Date(Date.now() - 5 * 365 * 864e5).toISOString().slice(0, 10);
    assert.equal((await c.post('/api/auth/register', { ...base, birth: young })).data.error.code, 'too_young');
  });
  it('registers, keeps the session and sends a confirmation code', async () => {
    const r = await c.post('/api/auth/register', { username: 'alice', password: PW, email: 'alice@example.com', birth: '1990-05-17', lang: 'ru' });
    assert.equal(r.status, 201);
    assert.equal(r.data.codeMail, 'sent');
    assert.equal(r.data.user.role, 'owner');
    assert.equal(r.data.user.settings.lang, 'ru');
    assert.ok(r.data.quota['opal-1.7'].remaining === 3);
    const me = await c.get('/api/me');
    assert.equal(me.data.user.username, 'alice');
    await sleep(400);
    const code = lastCode('alice@example.com');
    assert.match(code, /^\d{6}$/);
    assert.equal((await c.post('/api/auth/verify', { code: '000000' })).status, 400);
    const v = await c.post('/api/auth/verify', { code });
    assert.equal(v.data.user.emailVerified, true);
  });
  it('rejects duplicates, bad logins and sends a sign-in notice', async () => {
    const d = new Client(srv.base);
    assert.equal((await d.post('/api/auth/register', { username: 'ALICE', password: PW, email: 'x@example.com', birth: '1990-05-17' })).data.error.code, 'username_taken');
    assert.equal((await d.post('/api/auth/login', { username: 'alice', password: 'wrong-password' })).status, 401);
    const before = outbox().length;
    const ok = await d.post('/api/auth/login', { username: 'alice@example.com', password: PW });
    assert.equal(ok.status, 200);
    await sleep(400);
    const added = outbox().slice(before).map(m => m.text).join('\n');
    assert.match(added, /sign-in|Вход|вход|входа/i);
    await d.post('/api/auth/logout');
    assert.equal((await d.get('/api/me')).status, 401);
  });
  it('recovers a password by e-mail code and ends old sessions', async () => {
    const d = new Client(srv.base);
    const f = await d.post('/api/auth/forgot', { identifier: 'alice' });
    assert.equal(f.data.ok, true);
    assert.equal((await d.post('/api/auth/forgot', { identifier: 'nobody' })).data.ok, true);      // does not reveal accounts
    await sleep(500);
    const code = lastCode('alice@example.com');
    assert.equal((await d.post('/api/auth/reset', { identifier: 'alice', code: '123456', password: 'brand-new-pass-1' })).status, 400);
    const r = await d.post('/api/auth/reset', { identifier: 'alice', code, password: 'brand-new-pass-1' });
    assert.equal(r.status, 200);
    assert.equal((await c.get('/api/me')).status, 401);                                            // the old session is gone
    assert.equal((await c.post('/api/auth/login', { username: 'alice', password: PW })).status, 401);
    assert.equal((await c.post('/api/auth/login', { username: 'alice', password: 'brand-new-pass-1' })).status, 200);
  });
  it('stores settings and profile changes', async () => {
    const s = await c.patch('/api/me/settings', { theme: 'dark', glass: false, chatBackground: false, lang: 'ru', voiceSpeed: 1.2 });
    assert.equal(s.data.settings.theme, 'dark');
    assert.equal((await c.patch('/api/me/settings', { theme: 'pink' })).status, 400);
    const me = await c.get('/api/me');
    assert.equal(me.data.user.settings.glass, false);
    assert.equal(me.data.user.settings.chatBackground, false);
    assert.equal((await c.patch('/api/me/settings', { chatBackground: 'false' })).status, 400);
    const p = await c.patch('/api/me', { username: 'alice2' });
    assert.equal(p.data.user.username, 'alice2');
    const av = await c.call('POST', '/api/me/avatar', png, { 'Content-Type': 'image/png' });
    assert.equal(av.data.user.hasAvatar, true);
    const got = await c.raw('GET', '/api/me/avatar');
    assert.equal(got.status, 200);
    assert.equal((await c.raw('GET', '/api/me/avatar')).headers.get('content-type'), 'image/png');
    assert.equal((await c.del('/api/me/avatar')).data.user.hasAvatar, false);
    assert.equal((await c.get('/api/me/sessions')).data.sessions.length >= 1, true);
    await c.patch('/api/me/settings', { theme: 'auto', glass: true, chatBackground: true, lang: 'en' });
  });
});

describe('Cairn 1.4.0 presentation', () => {
  it('publishes the two retained generations independently of the current list, without internal names', async () => {
    const names = ['Opal', 'Quartz', 'Topaz', 'Sapphire'];
    const catalogue = (await c.get('/api/models')).data;
    const { previousModels, quota } = catalogue;
    assert.deepEqual(previousModels.map(m => m.label), ['1.7','1.6'].flatMap(v => names.map(name => name+' '+v)));
    assert.deepEqual(previousModels, (await c.get('/api/me')).data.previousModels);
    for (const m of previousModels) {
      assert.equal(m.id,m.family+'-'+m.version);
      assert.equal(quota[m.id].model,m.id);
      assert.ok(m.configured && !m.access.locked && !m.chain);
    }
    assert.doesNotMatch(JSON.stringify(previousModels), /gemini|gemma|deepseek|openrouter|nvidia|groq|mistral|google|gpt-oss|qwen/i);
  });

  it('streams, charges and stores each historical ID verbatim, including an old chat with no explicit override', async () => {
    const app = await startServer({env:{LIMIT_OPAL_1_8:'2',LIMIT_OPAL_1_7:'3'}});
    try {
      const client = new Client(app.base);
      const email = 'generation@example.com';
      const reg = await client.post('/api/auth/register',{username:'Generations',email,password:PW,birth:'1994-06-11',lang:'ru'});
      assert.equal(reg.status,201);
      await confirmEmail(client,email,app);
      const {previousModels} = (await client.get('/api/models')).data;
      const chat = (await client.post('/api/chats',{title:'Versions',model:previousModels[0].id})).data.chat;
      for (const [i,m] of previousModels.entries()) {
        const reply = await ask(client,chat.id,'Explain a short example '+i, i ? {model:m.id} : {});
        assert.equal(reply.status,201,m.id);
        assert.equal(reply.message.status,'done',m.id);
        assert.equal(reply.message.model,m.id);
        assert.equal(reply.done.quota.model,m.id);
        assert.equal(reply.done.quota.used,Math.floor(i/4)+1);
      }
      const { messages } = (await client.get('/api/chats/'+chat.id)).data;
      assert.deepEqual(messages.filter(m=>m.role==='assistant').map(m=>m.model),previousModels.map(m=>m.id));
      const {quota,models}=(await client.get('/api/models')).data;
      assert.ok([...models,...previousModels].every(m=>quota[m.id].used===2));
      const next = (await client.post('/api/chats',{})).data.chat;
      for (const model of ['opal-1.8','opal-1.7','opal-1.6']) {
        const blocked=await ask(client,next.id,'Another chat',{model});
        assert.equal(blocked.status,429);
        assert.equal(blocked.data.error.code,'limit');
      }
    } finally { await app.stop(); }
  });

  it('keeps stable channel permissions and only lists the public profiles', async () => {
    const { features, models, app, user } = (await c.get('/api/me')).data;
    assert.equal(app.version, '1.4.0');
    assert.deepEqual(models.map(m => m.label), ['Opal 1.8','Quartz 1.8','Topaz 1.8','Sapphire 1.8']);
    const { channels } = features;
    const { models: configured } = JSON.parse(fs.readFileSync('config/models.json', 'utf8'));
    assert.equal(new Set(channels.map(x=>x.number)).size, channels.length);
    assert.deepEqual(channels.slice(0,6).map(x=>x.id), ['google','groq','nvidia','openrouter','mistral','deepseek']);
    assert.ok(channels.every(({id, profiles}) => {
      const expected = configured.filter(m=>m.chain.some(e=>e.provider===id)).map(m=>m.name);
      return profiles.join() === expected.join();
    }));
    const allow = channels.slice(1).map(x=>x.id);
    try {
      assert.equal((await c.patch('/api/me/settings', {providers: allow})).status, 200);
      assert.deepEqual((await c.get('/api/me')).data.user.settings.providers, allow);
    } finally { await c.patch('/api/me/settings', {providers: user.settings.providers ?? null}); }
  });
  it('reports the text-only channel on configured hosts and refreshes access on consent changes',async()=>{
    assert.ok(!(await c.get('/api/me')).data.features.channels.some(x=>x.optIn));
    const app=await startServer({env:{NIXORY_API_KEY:'local-test-only'}});
    try {
      const client=new Client(app.base),email='channels@example.com';
      const reg=await client.post('/api/auth/register',{username:'Channels',email,password:PW,birth:'1994-06-11',lang:'ru'});
      assert.equal(reg.status,201);
      await confirmEmail(client,email,app);
      const me=(await client.get('/api/me')).data;
      assert.deepEqual(me.features.channels.filter(x=>x.optIn),[{
        number:7,id:'nixory',optIn:true,profiles:['Opal','Quartz','Topaz','Sapphire']
      }]);
      assert.ok(!me.user.settings.providers?.includes('nixory'));
      const legacy=(await client.patch('/api/me/settings',{providers:me.features.channels.map(c=>c.id)})).data;
      assert.ok(!legacy.settings.providers.includes('nixory'));
      const updated=(await client.patch('/api/me/settings',{providers:['nixory'],confirmOptional:true})).data;
      assert.ok(updated.models.every(m=>m.configured && !m.vision));
      assert.ok(updated.previousModels.every(m=>!m.configured));
      assert.doesNotMatch(JSON.stringify(updated.models),/nixory|luna|gemini|deepseek/i);
      const id=(await client.post('/api/chats',{})).data.chat.id;
      const r=await ask(client,id,'Два слова о весне',{model:'quartz-1.8',autoSearch:false});
      assert.equal(r.message.status,'done');
      assert.equal(r.message.model,'quartz-1.8');
      assert.doesNotMatch(JSON.stringify(r.message.route),/nixory|luna|gemini|deepseek/i);
      const disabled=(await client.patch('/api/me/settings',{providers:[]})).data;
      assert.ok(disabled.models.every(m=>!m.configured));
    } finally { await app.stop(); }
  });

  it('serves the announcement locally in both codecs with no login or redirect', async () => {
    for (const [ext,type] of [['mp4','video/mp4'],['webm','video/webm'],['jpg','image/jpeg']]) {
      const response = await fetch(srv.base+'/media/cairn-17.'+ext, {redirect:'error'});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type').split(';')[0], type);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync('web/media/cairn-17.'+ext));
    }
  });
});

describe('chats and runs', () => {
  let chat;
  it('creates a chat, streams a reply with reasoning, titles it and counts the quota', async () => {
    chat = (await c.post('/api/chats', { model: 'opal-1.7' })).data.chat;
    // Unknown retired IDs still fall back to the latest version of the family.
    const r = await ask(c, chat.id, 'Hello there, explain closures', { model: 'opal-1.4', effort: 'medium' });
    assert.equal(r.status, 201);
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /## Answer/);
    assert.ok(r.message.stages.some(s=>s.phase==='writing'));
    assert.equal(r.message.reasoning,undefined);
    assert.ok(!r.events.some(e=>e.event==='reasoning'));
    assert.equal(r.message.model, 'opal-1.8');
    const history = (await c.get('/api/chats/'+chat.id)).data.messages.at(-1);
    const routes = r.events.map(e=>e.event==='route' ? e.data : e.data?.route).filter(Boolean);
    assert.ok(routes.length > 0);
    for (const route of [...routes, r.message.route, history.route]) {
      assert.ok(route.maxTokens > 0);
      assert.ok(!('label' in route || 'model' in route || 'provider' in route));
    }
    const kinds = new Set(r.events.map(e => e.event));
    for (const k of ['snapshot', 'text', 'done']) assert.ok(kinds.has(k), `missing event ${k}`);   // plan/route may already be inside the snapshot for a late subscriber
    assert.ok(r.events.find(e => e.event === 'snapshot').data.effort);
    assert.equal(r.done.quota.used, 1);
    await sleep(900);
    const list = (await c.get('/api/chats')).data.chats;
    assert.equal(list[0].title, 'Test chat');
    const full = (await c.get(`/api/chats/${chat.id}`)).data;
    assert.equal(full.messages.length, 2);
    assert.equal(full.messages[0].role, 'user');
  });
  it('answers in the language of the message and keeps the context', async () => {
    const r = await ask(c, chat.id, 'Привет! Расскажи про замыкания', { model: 'opal-1.7' });
    assert.match(r.message.text, /## Ответ/);
    const log = await (await fetch(`${srv.mock}/_log`)).json();
    assert.ok(log.at(-1).messages >= 4);
  });
  it('blocks a model whose limit is spent in every chat, but not other models', async () => {
    const r1 = await ask(c, chat.id, 'third message', { model: 'opal-1.7' });
    assert.equal(r1.message.status, 'done');
    const r2 = await c.post(`/api/chats/${chat.id}/messages`, { text: 'fourth', model: 'opal-1.7' });
    assert.equal(r2.status, 429);
    assert.equal(r2.data.error.code, 'limit');
    assert.ok(r2.data.error.resetsAt > Date.now());
    const other = (await c.post('/api/chats', {})).data.chat;
    assert.equal((await c.post(`/api/chats/${other.id}/messages`, { text: 'again', model: 'opal-1.7' })).status, 429);
    const q = await ask(c, other.id, 'a different model', { model: 'quartz-1.7' });
    assert.equal(q.message.status, 'done');
    assert.equal(q.done.quota.used, 1);
  });
  it('fails over to the next engine when one is rate-limited', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    await fetch(`${srv.mock}/_reset`);
    const r = await ask(c, ch.id, 'please [[fail:429:google]] answer anyway', { model: 'topaz-1.7' });
    assert.equal(r.message.status, 'done');
    const log = await (await fetch(`${srv.mock}/_log`)).json();
    assert.ok(log.some(l => l.failed === 429) || log.length >= 1);
  });
  it('reports exhausted engines clearly and refunds the message', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const before = (await c.get('/api/me')).data.quota['sapphire-1.7'].used;
    const r = await ask(c, ch.id, 'this will fail [[fail:500]]', { model: 'sapphire-1.7' });
    assert.equal(r.message.status, 'error');
    assert.equal(r.message.error.code, 'engines_busy');
    assert.equal(r.message.error.details, undefined);
    const after = (await c.get('/api/me')).data.quota['sapphire-1.7'].used;
    assert.equal(after, before);
  });
  it('can be stopped, and the partial text is kept', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await c.post(`/api/chats/${ch.id}/messages`, { text: 'slow one [[slow]]', model: 'quartz-1.7' });
    assert.equal(r.status, 201);
    const events = c.sse(`/api/runs/${r.data.runId}/events`);
    await sleep(900);
    assert.equal((await c.post(`/api/runs/${r.data.runId}/stop`)).status, 200);
    const ev = await events;
    const done = ev.find(e => e.event === 'done').data;
    assert.equal(done.message.status, 'stopped');
    assert.match(done.message.text, /word1/);
    // a second message may follow
    assert.equal((await ask(c, ch.id, 'next question', { model: 'quartz-1.7' })).message.status, 'done');
  });
  it('re-attaches to a running reply (snapshot) and rejects a parallel send', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await c.post(`/api/chats/${ch.id}/messages`, { text: 'slow again [[slow]]', model: 'quartz-1.7' });
    await sleep(700);
    assert.equal((await c.post(`/api/chats/${ch.id}/messages`, { text: 'parallel', model: 'quartz-1.7' })).data.error.code, 'busy');
    const mid = (await c.get(`/api/chats/${ch.id}`)).data;
    assert.equal(mid.run.id, r.data.runId);
    const ev = await c.sse(`/api/runs/${r.data.runId}/events`);
    const snap = ev[0];
    assert.equal(snap.event, 'snapshot');
    assert.match(snap.data.raw, /word1/);
    assert.equal(ev.at(-1).event, 'done');
    assert.equal(ev.at(-1).data.message.status, 'done');
  });
  it('edits a user message, regenerates and continues a cut reply', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const a = await ask(c, ch.id, 'first question', { model: 'quartz-1.7' });
    await ask(c, ch.id, 'second question', { model: 'quartz-1.7' });
    const ed = await c.post(`/api/chats/${ch.id}/messages/${a.r?.id || a.data.userMessage.id}/edit`, { text: 'first question, edited', model: 'quartz-1.7' });
    assert.equal(ed.status, 201);
    await c.sse(`/api/runs/${ed.data.runId}/events`);
    const after = (await c.get(`/api/chats/${ch.id}`)).data.messages;
    assert.equal(after.length, 2);
    assert.equal(after[0].edited, true);
    assert.match(after[0].text, /edited/);
    const rg = await c.post(`/api/chats/${ch.id}/regenerate`, { model: 'quartz-1.7' });
    assert.equal(rg.status, 201);
    await c.sse(`/api/runs/${rg.data.runId}/events`);
    const cut = await ask(c, ch.id, 'cut this [[cut]]', { model: 'quartz-1.7' });
    assert.equal(cut.message.truncated, true);
    const cont = await c.post(`/api/chats/${ch.id}/continue`);
    assert.equal(cont.status, 201);
    const ev = await c.sse(`/api/runs/${cont.data.runId}/events`);
    const fin = ev.find(e => e.event === 'done').data.message;
    assert.match(fin.text, /sente/);
    assert.match(fin.text, /finished properly/);
  });
  it('searches the web when the question needs fresh facts and lists sources', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    const r = await ask(c, ch.id, 'What is the latest news about the mock topic?', { model: 'quartz-1.7' });
    assert.equal(r.message.status, 'done');
    assert.ok(r.message.sources.length >= 1);
    assert.equal(r.message.sources[0].n, 1);
    assert.match(r.message.text, /\[1\]/);
  });
  it('renames, pins, exports, shares and deletes', async () => {
    const ch = (await c.post('/api/chats', {})).data.chat;
    await ask(c, ch.id, 'share me please', { model: 'quartz-1.7' });
    const p = await c.patch(`/api/chats/${ch.id}`, { title: 'My renamed chat', pinned: true });
    assert.equal(p.data.chat.title, 'My renamed chat');
    const list = (await c.get('/api/chats')).data.chats;
    assert.equal(list[0].id, ch.id);
    assert.equal(list[0].pinned, true);
    const ex = await c.raw('GET', `/api/chats/${ch.id}/export`);
    assert.match(await ex.text(), /share me please/);
    const sh = await c.post(`/api/chats/${ch.id}/share`);
    assert.match(sh.data.url, /\/s\/[\w-]+$/);
    const anon = new Client(srv.base);
    const view = await anon.get(`/api/shared/${sh.data.token}`);
    assert.equal(view.status, 200);
    assert.equal(view.data.messages.length, 2);
    assert.ok(!('reasoning' in view.data.messages[1]));
    assert.ok(!('route' in view.data.messages[1]));
    const page = await anon.raw('GET', `/s/${sh.data.token}`);                  // the web client answers share links (single-page app)
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') || '', /text\/html/);
    await c.del(`/api/chats/${ch.id}/share`);
    assert.equal((await anon.get(`/api/shared/${sh.data.token}`)).status, 404);
    assert.equal((await c.del(`/api/chats/${ch.id}`)).status, 200);
    assert.equal((await c.get(`/api/chats/${ch.id}`)).status, 404);
  });
});

describe('files and attachments', () => {
  let chat;
  before(async () => { chat = (await c.post('/api/chats', {})).data.chat; });
  it('extracts text from uploads and passes it to the model', async () => {
    const up = await c.call('POST', `/api/files?name=${encodeURIComponent('notes.txt')}&mime=text/plain`, Buffer.from('Remember: the launch is on Friday.\n'.repeat(400)), { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.status, 201);
    assert.equal(up.data.file.kind, 'text');
    assert.ok(up.data.file.chars > 1000);
    const r = await ask(c, chat.id, 'summarise the attached notes', { model: 'quartz-1.7', attachments: [up.data.file.id] });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /notes\.txt/);
    const t = await c.get(`/api/files/${up.data.file.id}/text`);
    assert.match(t.data.text, /launch is on Friday/);
  });
  it('sends images and video frames as vision inputs with timestamps', async () => {
    const up = await c.call('POST', `/api/files?name=photo.png&mime=image/png`, png, { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.data.file.kind, 'image');
    assert.equal(up.data.file.w, 1);
    const r = await ask(c, chat.id, 'what is in this picture?', { model: 'quartz-1.7', attachments: [up.data.file.id] });
    assert.match(r.message.text, /I can see: 1/);
    const f1 = await c.call('POST', `/api/files?name=${encodeURIComponent('clip @ 0:05.png')}&mime=image/png&group=v1&at=5&label=clip.mp4`, png, { 'Content-Type': 'application/octet-stream' });
    const f2 = await c.call('POST', `/api/files?name=${encodeURIComponent('clip @ 0:10.png')}&mime=image/png&group=v1&at=10&label=clip.mp4`, png, { 'Content-Type': 'application/octet-stream' });
    assert.equal(f2.data.file.at, 10);
    const rv = await ask(c, chat.id, 'describe the video', { model: 'quartz-1.7', attachments: [f1.data.file.id, f2.data.file.id] });
    assert.match(rv.message.text, /I can see: 2/);
    assert.match(rv.message.text, /video frame at 0:05 of "clip\.mp4"/);
  });
  it('keeps the soundtrack and original after 12 frames and reuses vision for a follow-up', async () => {
    const ids = [];
    async function add(name, params, data) {
      const up = await c.call('POST', `/api/files?name=${name}&group=clip&${params}`, data, { 'Content-Type': 'application/octet-stream' });
      assert.equal(up.status, 201);
      ids.push(up.data.file.id);
    }
    for (let i = 0; i < 12; i++) await add(`f${i}.png`, `at=${i + 0.3}&label=walk.mp4&mime=image/png`, png);
    await add('walk.wav', 'mime=audio/wav&transcribe=1', Buffer.from('mock speech'));
    await add('walk.mp4', 'mime=video/mp4', Buffer.from('mock video'));
    const r = await ask(c, chat.id, 'Describe my clip', { model: 'quartz-1.7', attachments: ids });
    assert.match(r.message.text, /I can see: 12/);
    assert.match(r.message.text, /0:11\.3 of "walk.mp4"/);
    const doc = (await c.get(`/api/chats/${chat.id}`)).data;
    assert.equal(doc.messages.at(-2).attachments.length, 14);
    assert.equal(doc.messages.at(-2).attachments[12].transcript, true);
    assert.match((await c.get(`/api/files/${ids[12]}/text`)).data.text, /\[0:05\] This is a mock transcription/);
    const follow = await ask(c, chat.id, 'And at the end?', { model: 'quartz-1.7' });
    assert.match(follow.message.text, /I can see: 12/);
    const bad = await c.post(`/api/chats/${chat.id}/messages`, { text: 'Too many', attachments: Array(61).fill(ids[0]) });
    assert.equal(bad.data.error.code, 'too_many_parts');
  });
  it('serves files back only to their owner, with safe headers', async () => {
    const up = await c.call('POST', `/api/files?name=page.html&mime=text/html`, Buffer.from('<script>alert(1)</script>'), { 'Content-Type': 'application/octet-stream' });
    const got = await c.raw('GET', `/api/files/${up.data.file.id}`);
    assert.match(got.headers.get('content-disposition'), /attachment/);
    assert.match(got.headers.get('content-security-policy'), /sandbox/);
    const other = new Client(srv.base);
    await other.post('/api/auth/register', { username: 'bob', password: PW, email: 'bob@example.com', birth: '1991-01-01' });
    await confirmEmail(other, 'bob@example.com');
    assert.equal((await other.raw('GET', `/api/files/${up.data.file.id}`)).status, 404);
    assert.equal((await other.get(`/api/chats/${chat.id}`)).status, 404);
  });
});

describe('1.4 projects and downloads', () => {
  let client, second;
  const credentials={username:'CairnFiles',password:PW};
  before(async () => {
    client=new Client(srv.base);
    second=new Client(srv.base);
    const email='docs@example.com';
    assert.equal((await client.post('/api/auth/register',{...credentials,email,birth:'1990-05-17'})).status,201);
    await confirmEmail(client,email);
    assert.equal((await second.post('/api/auth/login',credentials)).status,200);
  });
  const create = async () => (await client.post('/api/chats',{title:'Расходы за месяц',model:'quartz-1.7'})).data.chat.id;
  it('previews a named page, serves server filenames and preserves the snapshot on undo',async()=>{
    const id=await create(), prefix='/api/chats/'+id;
    const {message:m}=await ask(client,id,'Создай страницу для учёта расходов expense-tracker.html');
    assert.match(m.text,/⟦cairn\|created\|expense-tracker\.html\|/);
    assert.ok(m.project.changes.find(ch=>ch.path==='expense-tracker.html').size>0);
    const p=(await client.get(prefix+'/project')).data;
    assert.equal(p.entry,'expense-tracker.html');
    const token=(await client.post(prefix+'/preview-token')).data;
    assert.match(await (await new Client(srv.base).raw('GET',token.url)).text(),/Hello, Cairn/);
    const share=(await client.post(prefix+'/share',{})).data;
    const publicFile='/api/shared/'+share.token+'/file?path=expense-tracker.html&download=1';
    const shared=await new Client(srv.base).raw('GET',publicFile);
    assert.match(shared.headers.get('content-disposition'),/filename\*=UTF-8''expense-tracker\.html/);
    assert.match(await shared.text(),/Hello, Cairn/);
    assert.equal((await client.del(prefix+'/share')).status,200);
    assert.equal((await second.raw('GET',publicFile)).status,404);
    const zip=await client.raw('GET',prefix+'/project.zip');
    assert.match(decodeURIComponent(zip.headers.get('content-disposition')),/filename\*=UTF-8''Расходы-за-месяц.zip/);
    await zip.arrayBuffer();
    const action={version:0,expected:1,branch:'main',messageId:m.id};
    const restore=b=>client.post(prefix+'/project/restore',b);
    assert.equal((await restore({...action,branch:'elsewhere'})).status,409);
    assert.equal((await restore({...action,messageId:'other'})).status,409);
    const undo=await restore(action);
    assert.equal(undo.status,200);
    assert.equal(undo.data.version,2);
    assert.deepEqual(undo.data.files,[]);
    assert.equal((await restore(action)).status,409);
    const file=prefix+'/project/file?path=expense-tracker.html&v=1&download=1&branch=';
    assert.equal((await client.raw('GET',file+'other')).status,409);
    const f=await client.raw('GET',file+'main');
    assert.match(f.headers.get('content-disposition'),/filename\*=UTF-8''expense-tracker\.html/);
    assert.match(await f.text(),/Hello, Cairn/);
  });
  it('keeps index for multiple pages and refuses stale undo after a manual edit',async()=>{
    const id=await create(), prefix='/api/chats/'+id+'/project';
    await ask(client,id,'Создай сайт из двух страниц [[two-pages]]');
    const project=(await client.get(prefix)).data;
    assert.equal(project.entry,'index.html');
    assert.equal(project.files.length,2);
    const {message:m}=await ask(client,id,'Поправь заголовок, убери последний пункт со счётчиком');
    assert.equal(m.project.changed,true);
    assert.match((await client.get(prefix+'/file?path=index.html')).data.content,/Hello, edited/);
    assert.equal((await client.put(prefix+'/file',{path:'index.html',content:'manual'})).status,200);
    const {before:version,after:expected}=m.project;
    const stale=await client.post(prefix+'/restore',{version,expected,branch:'main',messageId:m.id});
    assert.equal(stale.status,409);
    assert.equal((await client.get(prefix+'/file?path=index.html')).data.content,'manual');
  });
  for (const format of ['docx','xlsx','pptx','pdf']) it('generates and downloads '+format+' twice from just the originating session',async t=>{
    if (!(await client.get('/api/capabilities')).data.formats.includes(format)) return t.skip(format+' library unavailable');
    const chatId=await create();
    const response=await client.post('/api/documents',{chatId,format,delivery:'link',body:'Раздел\tСумма\nПроезд\t120'});
    assert.equal(response.status,201);
    const {name,url,size}=response.data;
    assert.equal(name,'Расходы-за-месяц.'+format);
    assert.match(url,/^\/api\/documents\/[a-f0-9]{48}$/);
    assert.equal((await new Client(srv.base).raw('GET',url)).status,401);
    assert.equal((await second.raw('GET',url)).status,404);
    const web=await client.raw('GET',url);
    assert.equal(web.status,200);
    assert.ok(web.headers.get('content-disposition').includes("filename*=UTF-8''"+encodeURIComponent(name)));
    assert.match(web.headers.get('cache-control'),/no-store/);
    const bytes=Buffer.from(await web.arrayBuffer());
    assert.equal(bytes.length,size);
    assert.equal(bytes.toString('ascii',0,2),format==='pdf'?'%P':'PK');
    assert.deepEqual(Buffer.from(await (await client.raw('GET',url)).arrayBuffer()),bytes);
  });
});

describe('projects', () => {
  let chat;
  let first;
  before(async () => { chat = (await c.post('/api/chats', {})).data.chat; });
  it('turns the reply into project files and a live preview', async () => {
    const r = await ask(c, chat.id, 'Create a small page named index.html with a click counter', { model: 'quartz-1.7' });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /⟦cairn\|created\|index\.html\|/);
    assert.ok(!r.message.text.includes('<cairn_file'));
    assert.equal(r.message.project.changed, true);
    first = r.message.project;
    const p = (await c.get(`/api/chats/${chat.id}/project`)).data;
    assert.deepEqual(p.files.map(f => f.path), ['app.js', 'index.html', 'style.css']);
    assert.equal(p.entry, 'index.html');
    const tok = (await c.post(`/api/chats/${chat.id}/preview-token`)).data;
    const anon = new Client(srv.base);
    const page = await anon.raw('GET', tok.url);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /Hello, Cairn/);
    assert.match(html, /postMessage/);                                           // console shim injected
    assert.match(page.headers.get('content-security-policy'), /sandbox/);
    assert.ok(!page.headers.get('content-security-policy').includes('allow-same-origin'));
    const css = await anon.raw('GET', `${tok.url}style.css`);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.equal((await anon.raw('GET', '/preview/bogus.token/index.html')).status, 403);
  });
  it('applies precise edits to one file and leaves the others alone', async () => {
    const before = (await c.get(`/api/chats/${chat.id}/project/file?path=style.css`)).data.content;
    const r = await ask(c, chat.id, 'Change the heading please', { model: 'quartz-1.7' });
    assert.match(r.message.text, /⟦cairn\|edited\|index\.html\|/);
    assert.equal((await c.get(`/api/chats/${chat.id}/project/file?path=style.css`)).data.content, before);
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, edited/);
    const d = (await c.get(`/api/chats/${chat.id}/project/diff`)).data;
    assert.deepEqual(d.files.map(f => f.path), ['index.html']);
    const dd = (await c.get(`/api/chats/${chat.id}/project/diff?path=index.html`)).data;
    assert.equal(dd.added, 1);
    assert.equal(dd.removed, 1);
  });
  it('repairs a failed edit automatically', async () => {
    const r = await ask(c, chat.id, 'Fix the heading [[bad-edit]]', { model: 'quartz-1.7' });
    assert.equal(r.message.status, 'done');
    assert.match(r.message.text, /Hello again|⟦cairn\|failed\|index\.html/);
    assert.ok(r.events.some(e => e.event === 'pass'));
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello again/);
  });
  it('asks again when the model invents its own block id, instead of showing raw files', async () => {
    const other = (await c.post('/api/chats', {})).data.chat;
    const r = await ask(c, other.id, 'Create a small page with a click counter [[own-id]]', { model: 'quartz-1.7' });
    assert.equal(r.message.status, 'done');
    assert.ok(r.events.some(e => e.event === 'pass'));
    assert.match(r.message.text, /⟦cairn\|created\|/);
    assert.ok(!r.message.text.includes('<cairn_'));
    assert.equal((await c.get(`/api/chats/${other.id}/project`)).data.files.length, 3);
  });
  it('supports manual edits, rename, versions, restore and ZIP download', async () => {
    const put = await c.put(`/api/chats/${chat.id}/project/file`, { path: 'notes/readme.md', content: '# Hi\n' });
    assert.equal(put.status, 200);
    assert.equal((await c.post(`/api/chats/${chat.id}/project/move`, { from: 'notes/readme.md', to: 'README.md' })).status, 200);
    const list = (await c.get(`/api/chats/${chat.id}/project`)).data;
    assert.ok(list.files.some(f => f.path === 'README.md'));
    assert.ok(list.history.length >= 4);
    const zip = await c.raw('GET', `/api/chats/${chat.id}/project.zip`);
    const buf = Buffer.from(await zip.arrayBuffer());
    const tmp = path.join(srv.dir, 'p.zip');
    fs.writeFileSync(tmp, buf);
    execFileSync('unzip', ['-tq', tmp]);
    const names = execFileSync('unzip', ['-Z1', tmp]).toString().trim().split('\n').sort();
    assert.ok(names.includes('index.html') && names.includes('README.md'));
    const restored = await c.post(`/api/chats/${chat.id}/project/restore`, { version: first.after });
    assert.equal(restored.status, 200);
    assert.ok(!restored.data.files.some(f => f.path === 'README.md'));
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, Cairn/);
    assert.equal((await c.put(`/api/chats/${chat.id}/project/file`, { path: '../evil.js', content: 'x' })).status, 400);
  });
  it('rolls the project back when a reply is regenerated', async () => {
    await ask(c, chat.id, 'Change the heading again', { model: 'quartz-1.7' });
    const v1 = (await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content;
    assert.match(v1, /Hello, edited/);
    const rg = await c.post(`/api/chats/${chat.id}/regenerate`, { model: 'quartz-1.7' });
    await c.sse(`/api/runs/${rg.data.runId}/events`);
    assert.match((await c.get(`/api/chats/${chat.id}/project/file?path=index.html`)).data.content, /Hello, edited/);   // re-applied exactly once
  });
  it('imports a ZIP archive attached to the chat', async () => {
    const tmp = path.join(srv.dir, 'in');
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'a.js'), 'console.log(1)\n');
    fs.writeFileSync(path.join(tmp, 'b.js'), 'console.log(2)\n');
    execFileSync('zip', ['-qj', path.join(srv.dir, 'in.zip'), path.join(tmp, 'a.js'), path.join(tmp, 'b.js')]);
    const up = await c.call('POST', `/api/files?name=in.zip&mime=application/zip`, fs.readFileSync(path.join(srv.dir, 'in.zip')), { 'Content-Type': 'application/octet-stream' });
    assert.equal(up.data.file.kind, 'archive');
    const ch2 = (await c.post('/api/chats', {})).data.chat;
    const imp = await c.post(`/api/chats/${ch2.id}/project/import`, { fileId: up.data.file.id });
    assert.equal(imp.data.count, 2);
    assert.deepEqual(imp.data.files.map(f => f.path), ['a.js', 'b.js']);
  });
});

describe('voice, notifications and housekeeping', () => {
  it('speaks with exactly two voices, one male and one female, and with nothing else', async () => {
    await fetch(`${srv.mock}/_reset`);
    const v = (await c.get('/api/voices')).data;
    assert.equal(v.available, true);
    assert.equal(v.model, undefined);
    assert.deepEqual(v.voices.map(x => [x.name, x.gender, x.id]), [
      ['Ethan', 'male', '536d3a5e000945adb7038665781a4aca'],
      ['Laura', 'female', 'e3cd384158934cc9a01029cd7d278634']
    ]);
    const [male, female] = v.voices.map(x => x.id);
    const say = (text, body = {}) => c.raw('POST', '/api/tts', { text, ...body });
    const first = await say('Hello **world**, this is `code`.', { voiceId: female });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('content-type'), 'audio/mpeg');
    assert.ok((await first.arrayBuffer()).byteLength > 500);
    assert.equal((await say('Hello **world**, this is `code`.', { voiceId: male })).status, 200);       // the same words in the other voice: never the cached clip of the first
    assert.equal((await say('Any voice at all.', { voiceId: 'abcdef0123456789abcdef0123456789' })).status, 200);   // not one of the two: the first voice speaks
    assert.equal((await say('No voice chosen.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: 'abcdef0123456789abcdef0123456789' })).status, 200);  // a choice saved long ago
    assert.equal((await say('A voice saved long ago.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: female, voiceName: 'Laura' })).status, 200);
    assert.equal((await say('The saved choice is honoured.')).status, 200);
    assert.equal((await c.patch('/api/me/settings', { voiceId: null, voiceName: null })).status, 200);
    const asked = await (await fetch(`${srv.mock}/_fish`)).json();
    assert.ok(asked.every(x => x.path === '/fish/v1/tts'), 'the voice library is never browsed');
    assert.deepEqual(asked.map(x => x.reference_id), [female, male, male, male, male, female]);
    assert.equal(asked[0].model, 's2.1-pro-free');
    assert.equal((await say('x', { voiceId: 'x' })).status, 400);
    assert.equal((await c.post('/api/tts', { text: '   ' })).data.error.code, 'empty_text');
  });
  it('transcribes audio', async () => {
    const r = await c.call('POST', '/api/asr?lang=en', Buffer.alloc(5000, 1), { 'Content-Type': 'audio/webm' });
    assert.equal(r.status, 200);
    assert.match(r.data.text, /mock/i);
    assert.equal(r.data.provider, undefined);
  });
  it('accepts push subscriptions and exposes the VAPID key', async () => {
    const k = (await c.get('/api/push/key')).data.key;
    assert.ok(k.length > 60);
    assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'http://x', keys: {} } })).status, 400);
    assert.equal((await c.post('/api/push/subscribe', { subscription: { endpoint: 'https://push.example/abc', keys: { p256dh: 'BNc', auth: 'abc' } } })).status, 200);
    assert.equal((await c.post('/api/push/unsubscribe', { endpoint: 'https://push.example/abc' })).status, 200);
  });
  it('shows detailed health only to the owner', async () => {
    const full = await c.get('/api/health/full');
    assert.equal(full.status, 200);
    assert.equal(full.data.models.length, 4);
    const b = new Client(srv.base);
    await b.post('/api/auth/login', { username: 'bob', password: PW });
    assert.equal((await b.get('/api/health/full')).status, 403);
  });
  it('deletes an account with all its data', async () => {
    const b = new Client(srv.base);
    await b.post('/api/auth/login', { username: 'bob', password: PW });
    const ch = (await b.post('/api/chats', {})).data.chat;
    await ask(b, ch.id, 'hello bob', { model: 'quartz-1.7' });
    assert.equal((await b.del('/api/me', { password: 'wrong' })).status, 403);
    assert.equal((await b.del('/api/me', { password: PW })).status, 200);
    assert.equal((await b.get('/api/me')).status, 401);
    assert.equal((await b.post('/api/auth/login', { username: 'bob', password: PW })).status, 401);
  });
});

describe('behind a reverse proxy (TRUST_PROXY=1, PUBLIC_URL not set)', () => {
  let px;
  before(async () => { px = await startServer({ env: { TRUST_PROXY: '1', PUBLIC_URL: '' } }); });
  after(async () => { await px.stop(); });

  it('believes the address its own proxy appended, not the one the client made up', async () => {
    // Seven wrong passwords for seven different names. Every request claims a different "client" in front of the address
    // 203.0.113.9 that the proxy really saw. If the first (forgeable) entry were trusted, the IP limit would never trip.
    let last;
    for (let i = 0; i < 7; i++) {
      last = await fetch(`${px.base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cairn': '1', 'X-Forwarded-For': `10.9.${i}.1, 203.0.113.9` },
        body: JSON.stringify({ username: `ghost${i}`, password: 'wrong-password-1' })
      });
      if (i < 6) assert.equal(last.status, 401);
    }
    assert.equal(last.status, 429);
    assert.equal((await last.json()).error.code, 'locked');
  });

  it('builds the share link from the address in use when PUBLIC_URL is not set', async () => {
    const own = new Client(px.base);
    const r = await own.post('/api/auth/register', { username: 'carol', password: PW, email: 'carol@example.com', birth: '1991-03-02' });
    assert.equal(r.status, 201);
    await confirmEmail(own, 'carol@example.com', px);
    const ch = (await own.post('/api/chats', {})).data.chat;
    const sh = await own.post(`/api/chats/${ch.id}/share`, {}, { 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(sh.status, 200);
    assert.equal(sh.data.url, `https://127.0.0.1:${px.port}/s/${sh.data.token}`);
  });
});
