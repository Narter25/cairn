import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import {attemptedOps,batchReply,joinText} from '../web/js/shared/protocol.js';
import {startServer,Client,ask} from './helpers.js';
function decodeMail(raw) {
  const head = raw.split(/\r?\n\r?\n/)[0];
  const subj = /Subject: (.*)/.exec(head)?.[1] || '';
  const subject = subj.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const part = /Content-Type: text\/plain[^\n]*\r?\n(?:Content-Transfer-Encoding: base64\r?\n)?\r?\n([\s\S]*?)\r?\n--/.exec(raw)?.[1] || '';
  const body = /base64/i.test(raw.slice(raw.indexOf('text/plain'), raw.indexOf('text/plain') + 200)) ? Buffer.from(part.replace(/\s+/g, ''), 'base64').toString('utf8') : part;
  return { to: /To: (.*)/.exec(head)?.[1]?.trim() || '', subject, body, text: `${subject}\n${body}` };
}
const outbox = (s) => { try { return fs.readdirSync(path.join(s.dir, 'outbox')).sort().map(f => decodeMail(openVault(s.dir).readSync(path.join(s.dir, 'outbox', f)).toString('utf8'))); } catch { return []; } };
const lastCode = (to, s) => {
  const mails = outbox(s).filter(m => m.to.toLowerCase().includes(to.toLowerCase()) && /\b\d{6}\b/.test(m.body));
  return /\b(\d{6})\b/.exec(mails[mails.length - 1]?.body || '')?.[1];
};
// A new account can do nothing until its e-mail address is confirmed: enter the code from the outbox
async function confirmEmail(client, email, s) {
  const r = await client.post('/api/auth/verify', { code: lastCode(email, s) });
  assert.equal(r.status, 200, `confirming ${email}`);
}

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cairn-regress-'));
Object.assign(process.env,{DATA_DIR:dir,DATA_KEY_FILE:'',CAIRN_ENV_FILE:'/nonexistent',CAIRN_TEST_ALLOW_PRIVATE:'1'});
const {openVault}=await import('../server/lib/vault.js');
const {getProject}=await import('../server/lib/project.js');
const {verifyFiles,containerArgs}=await import('../server/lib/checks.js');
const {safeFetch}=await import('../server/lib/search.js');
const {planTurn,decideSearch}=await import('../server/lib/plan.js');
const {openDoc,flushAll}=await import('../server/lib/store.js');
after(async()=>{await flushAll();fs.rmSync(dir,{recursive:true,force:true});});

const block='<cairn_file path="a.js">\nconst a=1;\n</cairn_file>';
const batch='<cairn_batch id="x">\n'+block+'\n</cairn_batch>';
test('only complete authorized batches can modify a project',()=>{
  assert.equal(batchReply(batch,'x').ops.length,1);
  for (const raw of [block,'```xml\n'+batch+'\n```','```js a.js\nalert()\n```',batch.slice(0,-5),batch+batch,'Example: `'+block+'`',batch.replace('a.js','a.js')+'\n'+block])
    assert.equal(batchReply(raw,'x').ops.length,0);
  assert.equal(batchReply(batch,'other').ops.length,0);
  assert.equal(batchReply(batch).ops.length,0);
});
test('inline code or a closed fence before the block does not drop the files',()=>{
  for (const lead of ['I wrote `a.js`.','```sh\nnpm start\n```','Fences look like ``` in Markdown.'])
    assert.equal(batchReply(lead+'\n\n'+batch,'x').ops.length,1,lead);
  assert.equal(batchReply('~~~\n'+batch,'x').ops.length,0);
});
test('only a reply that meant to change files is asked again',()=>{
  for (const raw of [batch.replace('id="x"','id="made-up"'),'```xml\n'+batch+'\n```','Done:\n'+block])
    assert.equal(attemptedOps(raw),true,raw);
  for (const raw of ['The format is:\n```\n'+block+'\n```','Use `'+block.split('\n')[0]+'` tags.','No files here.'])
    assert.equal(attemptedOps(raw),false,raw);
});
test('continuation preserves repeated lines, word parts and indentation',()=>{
  const line='    const item = queue.shift();\n';
  assert.equal(joinText(line,line),line+line);
  assert.equal(joinText('прове','рка'),'проверка');
  assert.equal(joinText('```js\n  let x = ','1;\n```'),'```js\n  let x = 1;\n```');
});
test('batch rollback, stale and aborted operations do not change state',async()=>{
  const p=getProject('sample','project1');
  await p.setFile('a.js','manual');
  const ops=batchReply(batch,'x').ops;
  const r=await p.applyOps([...ops,{index:1,type:'delete',path:'missing'}]);
  assert.equal(r.changed,false);
  assert.ok(r.results.every(x=>x.status==='failed'));
  assert.equal((await p.applyOps(ops,{check:async()=>'invalid'})).changed,false);
  await assert.rejects(p.applyOps(ops,{expected:0}));
  await assert.rejects(p.applyOps(ops,{signal:AbortSignal.abort()}));
  assert.equal(p.version,1); assert.equal(p.text('a.js'),'manual');
});
test('20 concurrent project writes have only one winner',async()=>{
  const p=getProject('sample','project2');
  const results=await Promise.allSettled(Array.from({length:20},(_,i)=>p.setFile('x.md',String(i))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(p.version,1);
});
test('state rename failure keeps previous snapshot and subsequent writes work',async()=>{
  const p=getProject('sample','project3');
  await p.setFile('x.md','before');
  const original=fsp.rename;
  fsp.rename=async(a,b)=>{if(b===p.doc.file) throw new Error('injected disk failure');return original(a,b);};
  try { await assert.rejects(p.setFile('x.md','after'),/disk failure/); }
  finally { fsp.rename=original; }
  assert.equal(p.text('x.md'),'before');
  assert.equal(openDoc(p.doc.file).data.version,1);
  await p.setFile('x.md','retry');assert.equal(p.version,2);
});
test('strict flush reports IO failures and retries with the most recent content',async()=>{
  const blocked=path.join(dir,'blocked');
  fs.writeFileSync(blocked,'x');
  const doc=openDoc(path.join(dir,'retry.json'),{});
  doc.file=path.join(blocked,'data.json');
  doc.data.v=1; doc.save(); await assert.rejects(doc.flush({strict:true}));
  fs.unlinkSync(blocked);
  doc.data.v=2; await doc.flush({strict:true});
  assert.equal(openDoc(doc.file).data.v,2);
});
test('DNS and complete decompression with decoded byte limit',async t=>{
  const raw=Buffer.from('Сведения '.repeat(4096));
  const codecs={gzip:zlib.gzipSync,br:zlib.brotliCompressSync,deflate:zlib.deflateSync};
  const server=http.createServer((req,res)=>{
    const coding=req.url.slice(1);
    res.writeHead(200,{'content-encoding':coding});
    res.end(codecs[coding]?.(raw)||Buffer.from('bad'));
  });
  await new Promise(resolve=>server.listen(0,resolve));
  t.after(()=>server.close());
  const base='http://localhost:'+server.address().port+'/';
  for (const name of Object.keys(codecs)) assert.deepEqual((await safeFetch(base+name)).body,raw);
  await assert.rejects(safeFetch(base+'gzip',{maxBytes:100}));
  await assert.rejects(safeFetch(base+'unknown'));
});
test('Russian prohibitions take precedence over explicit research and project triggers',()=>{
  for (const text of ['Не ищи в интернете, даже новости 2026','Не используй внешние источники https://example.com','Без веб-поиска найди курс','do not browse, latest news'])
    assert.equal(decideSearch(text,'high',true).mode,'off');
  assert.equal(decideSearch('Search the web','high',false).mode,'off');
  for (const text of ['Не изменяй проект, объясни код','Без правок, добавь пример кода','do not edit app.js'])
    assert.equal(planTurn({text,hasProject:true,model:{efforts:['high']}}).projectMode,false);
});
test('syntax results, standalone runtime opt-in, no host execution',async()=>{
  const source='throw new Error("must not run")';
  const checks=await verifyFiles({'a.test.js':{c:source},'x.json':{c:'{'}},[{path:'a.test.js'},{path:'x.json'}]);
  assert.deepEqual(checks.map(t=>t.ok),[true,false]);
  assert.throws(()=>containerArgs('python','latest'));
  const opts=containerArgs('javascript','local/node@sha256:'+'1'.repeat(64));
  for (const key of ['--network=none','--read-only','--cap-drop=ALL','--pull=never','--pids-limit=24']) assert.ok(opts.includes(key));
});
test('branch restoration, attachment retention, snapshot isolation, replays and concurrent reads',async t=>{
  const srv=await startServer();
  t.after(()=>srv.stop());
  const c=new Client(srv.base),anon=new Client(srv.base);
  const reg=await c.post('/api/auth/register',{username:'sample',password:'correct-horse-9',email:'sample@example.com',birth:'1990-05-17',lang:'ru'});
  assert.equal(reg.status,201);
  await confirmEmail(c,'sample@example.com',srv);
  const newChat=async opts=>(await c.post('/api/chats',opts)).data.chat.id;
  const a=await newChat({workspace:'one'}), b=await newChat({workspace:'one'}), temp=await newChat({temporary:true});
  assert.equal((await c.post(`/api/chats/${temp}/share`)).status,400);
  const upload=await c.call('POST','/api/files?name=notes.txt',Buffer.from('sample'));
  const id=upload.data.file.id,prefix='/api/chats/'+a;
  const r=await ask(c,a,'Original',{attachments:[id],requestId:'same-request-001'});
  assert.equal(r.message.status,'done');
  const replay=await c.post(prefix+'/messages',{text:'Original',attachments:[id],requestId:'same-request-001'});
  assert.equal(replay.data.replay,true);assert.equal(replay.data.quota.used,1);
  await ask(c,b,'Duplicate',{attachments:[id]});
  await c.del('/api/chats/'+b);
  assert.equal((await c.get('/api/files/'+id)).status,200);
  const snap=(await c.post(prefix+'/share',{snapshot:true,days:2})).data;
  const page=await ask(c,a,'Create a small page with a click counter');
  assert.equal(page.message.status,'done');
  assert.equal((await c.put(prefix+'/project/file',{path:'notes.md',content:'manual'})).status,200);
  const stale=(await c.get(prefix+'/project/file?path=notes.md')).data;
  assert.equal((await c.put(prefix+'/project/file',{...stale,version:stale.version-1,content:'lost'})).status,409);
  const token=(await c.post(prefix+'/preview-token')).data;
  const edit=await c.post(prefix+'/messages/'+r.data.userMessage.id+'/edit',{text:'Updated',attachments:[]});
  await c.sse('/api/runs/'+edit.data.runId+'/events');
  const response=(await c.get(prefix)).data;
  assert.equal(response.branches[0].count,4);
  assert.equal((await c.put(prefix+'/project/file',{path:stale.path,content:'lost',branch:stale.branch})).status,409);
  assert.equal((await c.post(prefix+'/messages',{text:'stale',branch:stale.branch})).status,409);
  assert.equal((await anon.raw('GET',token.url+'index.html')).status,403);
  assert.equal((await c.get(prefix+'/project/file?path=notes.md')).data.content,'manual');
  assert.equal((await c.del('/api/files/'+id)).status,409);
  assert.ok((await c.get('/api/history?q=Original')).data.hits.some(h=>h.id===a));
  assert.equal((await anon.get('/api/shared/'+snap.token)).data.messages.length,2);
  assert.equal((await anon.get('/api/shared/'+snap.token+'/file?path=notes.md')).status,404);
  await c.put(prefix+'/project/file',{path:'notes.md',content:'alternative'});
  await c.post(prefix+'/branches/'+response.branches[0].id);
  assert.equal((await c.get(prefix)).data.messages.length,4);
  assert.equal((await c.get(prefix+'/project/file?path=notes.md')).data.content,'manual');
  const res=await Promise.all(Array.from({length:48},()=>c.get(prefix)));
  assert.ok(res.every(r=>r.status===200&&r.data.messages.length===4));
  const bad=await ask(c,a,'Create an app [[cut]]');
  assert.equal(bad.message.status,'error');assert.equal(bad.message.truncated,true);
  assert.equal((await c.get(prefix+'/project/file?path=notes.md')).data.content,'manual');
  const code=await ask(c,a,'Create a script [[syntax-repair]]');
  assert.equal(code.message.status,'done');
  assert.deepEqual(code.message.checks.map(x=>x.ok),[false,true]);
  assert.ok(code.message.stages.some(x=>x.phase==='repairing'));
  assert.equal((await c.get(prefix+'/project/file?path=sample.js')).data.content.trim(),'const valid = 1;');
  const sourced=await ask(c,a,'Search the web for news [[source-cut]]');
  assert.equal(sourced.message.status,'error'); assert.ok(sourced.message.sources.length);
  const cont=await c.post(prefix+'/continue');
  const finish=(await c.sse('/api/runs/'+cont.data.runId+'/events')).find(e=>e.event==='done').data.message;
  assert.equal(finish.status,'done');assert.deepEqual(finish.sources,sourced.message.sources);
  assert.equal(finish.usage.prompt_tokens,sourced.message.usage.prompt_tokens+120);
  assert.ok(finish.text.startsWith(sourced.message.text));
  const prefs=await c.patch('/api/me/settings',{memory:'текст '.repeat(700),providers:[],autoSearch:false});
  assert.equal(prefs.status,200);assert.deepEqual(prefs.data.settings.providers,[]);
  const denied=await ask(c,a,'Hello');
  assert.equal(denied.message.status,'error');
  const capabilities=await c.get('/api/capabilities');
  const {features}=(await c.get('/api/me')).data;
  assert.deepEqual(features.formats,capabilities.data.formats);
  assert.deepEqual(features.sandboxLanguages,capabilities.data.sandboxLanguages);
  if (capabilities.data.formats.includes('xlsx')) {
    const file=await c.raw('POST','/api/documents',{format:'xlsx',body:'left\tright'});
    assert.equal(file.status,200);
    assert.match(xlsxText(readZip(Buffer.from(await file.arrayBuffer()))),/B1: right/);
  }
  assert.equal((await c.post('/api/tools/unconfigured',{tool:'unknown'})).status,400);
  const sse=await c.raw('GET','/api/stream');
  const reader=sse.body.getReader();
  await reader.read();
  assert.equal((await c.post('/api/auth/logout')).status,200);
  assert.ok((await reader.read()).done);
  assert.equal((await c.get(prefix)).status,401);
});

const {writeZip,readZip}=await import('../server/lib/zip.js');
const {archiveText,xlsxText}=await import('../server/lib/files.js');
const {rank,retrieve,recall}=await import('../server/lib/retrieval.js');

test('search finds a file after 450k characters and reports actual coverage',async()=>{
  const files=Array.from({length:158},(_,i)=>({path:'src/'+i+'.js',data:Buffer.from(i===157?"import {finish} from './0.js';\nconst lastToken = 'уникальный';":'a '.repeat(2100))}));
  files.push({path:'asset.png',data:Buffer.from([0,2,7])});
  const result=archiveText(writeZip(files),'project.zip');
  assert.equal(result.coverage.textFiles,158);
  assert.equal(result.coverage.binary,1); assert.equal(result.coverage.skipped,0);
  assert.match(result.text,/157\.js → \.\/0\.js/);
  const hits=await retrieve(result.index,'уникальный',1800);
  assert.equal(hits.hits[0].name,'src/157.js');
});
test('hybrid search can rank a synonym above an irrelevant match',()=>{
  const items=[{piece:'широкое окно'},{piece:'сломался автомобиль'}];
  assert.equal(rank(items,'машина',[[1,0],[0,1],[1,0]])[0].piece,'сломался автомобиль');
  assert.equal(rank(items,'окно')[0].piece,'широкое окно');
});
test('user memory and workspace context stay out of temporary chats',async()=>{
  const chats=await import('../server/lib/chats.js');
  const uid='sampleUser', a=chats.createChat(uid,{workspace:'Cairn'}), other=chats.createChat(uid,{workspace:'B'});
  chats.chatDoc(uid,a.id).data.messages.push({role:'user',text:'окно версии Альфа'});
  chats.chatDoc(uid,other.id).data.messages.push({role:'user',text:'окно чужого проекта'});
  const memory={memory:'окно справа'};
  const context=await recall(uid,{workspace:'Cairn'},memory,[],'окно');
  assert.match(context,/Альфа/); assert.match(context,/справа/);assert.doesNotMatch(context,/чужого/);
  assert.equal(await recall(uid,{temporary:true,workspace:'Cairn'},memory,[],'окно'),'');
});
test('ZIP body corruption is reported',()=>{
  const buf=writeZip([{path:'a.txt',data:Buffer.from('data')}]);
  buf[buf.indexOf(Buffer.from([0x50,0x4b,1,2]))+16]^=1;
  assert.throws(()=>readZip(buf)[0].read(),/Corrupt/);
});
test('XLSX preserves sparse references, uncalculated formulas and cached values',()=>{
  const entries=[['xl/workbook.xml','<sheet name="Wide" r:id="r1"/>'],
    ['xl/_rels/workbook.xml.rels','<Relationship Id="r1" Target="/xl/worksheets/sheet1.xml"/>'],
    ['xl/worksheets/sheet1.xml','<row r="7"><c r="AAA7"><f>SUM(AB1:AZ1)</f></c><c r="XFD7"><f>2+2</f><v>4</v></c></row>']];
  const result=xlsxText(readZip(writeZip(entries.map(([path,text])=>({path,data:Buffer.from(text)})))));
  assert.match(result,/AAA7: =SUM\(AB1:AZ1\)/);assert.match(result,/XFD7: =2\+2 \(cached 4\)/);
});

const {makeDocument,formats}=await import('../server/lib/documents.js');
for (const format of ['docx','xlsx','pptx','pdf']) test('create, edit and read '+format,{skip:!formats.includes(format)},async()=>{
  const created=await makeDocument(format,'# Первая\nДанные');
  const edited=await makeDocument(format,format==='xlsx'?'ZZ9\tОбновлено':'Обновлено',created.data);
  if (format==='pdf') {
    const {execFileSync}=await import('node:child_process');
    const page=execFileSync(process.env.CAIRN_PYTHON||'python3',['-I','-c','import fitz,sys; print(" ".join(p.get_text() for p in fitz.open(stream=sys.stdin.buffer.read(),filetype="pdf")))'],{input:edited.data}).toString();
    assert.match(page,/Первая/); assert.match(page,/Обновлено/);
  } else {
    const zip=readZip(edited.data);
    const text=zip.filter(z=>/\.xml$/.test(z.path)).map(z=>z.read().toString()).join(' ');
    if (format==='xlsx') { assert.match(xlsxText(zip),/ZZ9: Обновлено/); assert.match(xlsxText(zip),/Первая/); }
    else { assert.match(text,/Первая/); assert.match(text,/Обновлено/); }
  }
});
test('MCP stdio negotiates protocol, lists and calls only permitted tools',async()=>{
  const code=`const rl=require('node:readline').createInterface({input:process.stdin});
  rl.on('line',line=>{const {id,method,params}=JSON.parse(line); if(id==null)return;
  const result=method==='initialize'?{protocolVersion:params.protocolVersion,capabilities:{tools:{}}}
    : method==='tools/list'?{tools:[{name:'sum'},{name:'other'}]}:{content:[{type:'text',text:String(params.arguments.x+params.arguments.y)}]};
  console.log(JSON.stringify({id,jsonrpc:'2.0',result}));});`;
  process.env.CAIRN_MCP_SERVERS=JSON.stringify({local:{command:process.execPath,args:['-e',code],tools:['sum']}});
  const {callMcp}=await import('../server/lib/mcp.js');
  assert.deepEqual((await callMcp('local')).tools,[{name:'sum'}]);
  assert.equal((await callMcp('local',{tool:'sum',args:{x:4,y:3}})).content[0].text,'7');
  await assert.rejects(callMcp('local',{tool:'other'}));
});
test('basic math notation, raw fallback and labelled directed edges',async()=>{
  const {mathTree,flowEdges}=await import('../web/js/notation.js');
  assert.equal(mathTree('\\frac{x^2}{\\sqrt{a}}')[1][0],'mfrac');
  assert.equal(mathTree('\\unknown{x}'),null);
  assert.equal(mathTree('\\frac{a}{b'),null);
  assert.deepEqual(flowEdges('flowchart TD\nA[Запрос] --> B[Ответ]\nB --> C'),[['Запрос','Ответ'],['Ответ','C']]);
  assert.equal(flowEdges('flowchart LR\nclick A action'),null);
});
test('exact arithmetic rejects code and handles decimal and rational values',async()=>{
  const {calculate}=await import('../server/lib/verification.js');
  assert.equal(calculate('Вычисли (4+5)*3/2').value,'27/2');
  assert.equal(calculate('0,1+0.2').value,'3/10');
  assert.equal(calculate('3*(1-3)').value,'-6');
  for(const expr of ['3/0','eval("5")','1 2+3','(3+2','1+3;return 5']) assert.equal(calculate(expr),null);
});
test('citation validation flags unmatched numbers, ignoring code',async()=>{
  const {citationCheck}=await import('../server/lib/verification.js');
  const sources=[{n:1,access:'page'},{n:2,access:'failed'}];
  assert.ok(citationCheck('[1] `array[7]`',sources).ok);
  assert.equal(citationCheck('[2]',sources).ok,false);
  assert.equal(citationCheck('[8]',sources).ok,false);
});
test('restart preserves partial text and refunds empty answer exactly once',async()=>{
  const {execFileSync}=await import('node:child_process');
  const data=fs.mkdtempSync(path.join(dir,'restart-'));
  const child=lines=>execFileSync(process.execPath,['--input-type=module','-e',`
    import * as chats from './server/lib/chats.js';
    import * as limits from './server/lib/limits.js';
    import {flushAll} from './server/lib/store.js';
    const uid='restart-user', model='quartz-1.7';
    ${lines}
    await flushAll();
  `],{env:{...process.env,DATA_DIR:data}}).toString().trim();
  child(`
    for (const [charge,text] of [['one',''],['two','partial']]) {
      const m=chats.createChat(uid,{model});
      limits.reserve(uid,model,charge);
      chats.touch(uid,m.id,{running:'interrupted',pendingCharge:charge});
      const d=chats.chatDoc(uid,m.id);
      d.data.messages=[{role:'user',text:'Question'},{role:'assistant',status:'running',charge,text,model}];
      d.save();
    }`);
  const resume=`
    const n=chats.recoverInterrupted((uid,id,m)=>limits.refund(uid,m.model,m.charge));
    const replies=chats.listChats(uid).map(c=>chats.chatDoc(uid,c.id).data.messages.at(-1));
    console.log(JSON.stringify({n,replies,used:limits.status(uid,model).used}));`;
  const first=JSON.parse(child(resume)),second=JSON.parse(child(resume));
  assert.equal(first.n,2); assert.equal(second.n,0);
  assert.equal(first.used,1); assert.equal(second.used,1);
  assert.equal(second.replies.find(r=>r.text==='partial').truncated,true);
  assert.ok(second.replies.every(r=>r.status==='error'));
});
test('paired benchmark uses identical prompts and leaves subjective scores blank',async()=>{
  const {tasks,inspect,runPair}=await import('../tools/compare.mjs');
  const prompts=[];
  const capture=async prompt=>{prompts.push(prompt); return {text:'124'};};
  const row=await runPair(tasks[0],[['cairn',capture],['claude',capture]]);
  assert.deepEqual(prompts,[tasks[0].prompt,tasks[0].prompt]);
  assert.ok(row.cairn.checks.exact && row.claude.checks.exact);
  assert.equal(row.cairn.scores.code,null);
  assert.equal((await inspect('negation','["Тула","Казань"]')).exact,false);
  assert.equal((await inspect('javascript','```js\nconst = ;\n```')).syntax,false);
});

test('older messages keep their coverage and warnings without private route or diagnostic fields', async () => {
  const {visibleMessage} = await import('../server/lib/chats.js');
  const route = { provider:'private-id', label:'Private endpoint', model:'hidden',
    fallback:true, reduced:true, capped:true, maxTokens:1234, budget:{coverage:[{name:'file.txt'}]} };
  const msg = {role:'assistant', text:'Saved text', model:'topaz-1.7', route, usage:{output:6},
    error:{code:'engines_busy', details:[route], message:'Private endpoint hidden',retryAfter:10}};
  const before = structuredClone(msg);
  const out = visibleMessage(msg);
  assert.deepEqual(msg,before);
  assert.doesNotMatch(JSON.stringify(out),/private-id|Private endpoint|hidden/);
  assert.equal(out.model,msg.model);
  assert.equal(out.text,msg.text);
  assert.deepEqual(out.usage,msg.usage);
  assert.equal(out.error.retryAfter,10);
  for(const key of ['budget','maxTokens','reduced','fallback','capped']) assert.deepEqual(out.route[key],route[key]);
});

test('project instructions respect the offline preview and its disabled dialogs', async () => {
  const {buildSystem}=await import('../server/lib/prompts.js');
  const text=buildSystem({model:{name:'Quartz',version:'1.7'},user:{username:'test'},tz:'UTC',protocol:true});
  assert.match(text,/load nothing from CDNs or other sites/);
  assert.match(text,/ship any assets as project files/);
  assert.match(text,/do not submit forms or call alert, confirm or prompt/);
  assert.doesNotMatch(text,/Load libraries only from|cdn\.jsdelivr\.net|unpkg\.com/);
});

test('the public name is independent of route identifiers in the model prompt', async () => {
  const {buildSystem}=await import('../server/lib/prompts.js');
  for (const name of ['Opal','Quartz','Topaz','Sapphire']) {
    const text=buildSystem({model:{name,version:'1.7'},user:{username:'test'},tz:'UTC',engine:'private-endpoint/id'});
    assert.ok(text.includes(name+' 1.7'));
    assert.ok(!text.includes('private-endpoint'));
  }
});

test('1.4 Russian project instructions request a long file response without web results',()=>{
  const model={efforts:['low','medium','high'],maxOutput:24000};
  const turn=text=>planTurn({text,model,hasProject:true});
  for (const text of ['Поправь счётчик','Убери последний пункт','Замени курсор','Переделай','Увеличь','Мне замени курсор','Поправь счётчик, не меняй дизайн',
      'Не работает','Кнопки не работают','Пожалуйста, поправьте фон','Уменьшите отступ']) {
    const plan=turn(text);
    assert.ok(plan.projectMode && plan.expectLong && plan.intent==='code',text);
    assert.equal(plan.effort,'high',text);
    assert.ok(plan.maxTokens>1800,text);
    assert.equal(plan.search.mode,'off',text);
  }
  for(const text of ['Почему не работает кнопка?', 'Только объясни, как убрать курсор', 'Объясни, как заменить курсор',
    'Всё работает исправно','Как мне увеличить шрифт?',
    'Не нужно увеличивать шрифт', 'Не заменяй файл', 'Не добавляй ничего', 'Без изменений, переделай пример'])
    assert.equal(turn(text).projectMode,false,text);
  assert.equal(planTurn({text:'Увеличь',model,attachKinds:['archive']}).projectMode,true);
  assert.equal(planTurn({text:'Убери молоко из списка',model}).projectMode,false);
  assert.equal(planTurn({text:'Не работает счётчик воды',model}).projectMode,false);
});
test('1.4 local words do not trigger search, genuine news and rates still do',()=>{
  for (const text of ['Счётчик','Почему не работает счетчик посетителей?', 'Курсор не двигается', 'последний пункт', 'Объясни последний пункт этого списка подробнее?'])
    assert.equal(decideSearch(text,'high',true).mode,'off',text);
  for (const text of ['Последние новости', 'Счёт матча Ливерпуля','Курс доллара сегодня','Последний релиз Node.js'])
    assert.equal(decideSearch(text,'high',true).mode,'yes',text);
  assert.equal(decideSearch('Найди в интернете документацию по CSS','high',true,true).mode,'yes');
  assert.equal(decideSearch('Найди в интернете документацию по CSS','high',false,true).mode,'off');
});
test('1.4 name selection preserves explicit paths, self references, assets and multiple pages',async()=>{
  const {nameNewPage,topicName,disposition}=await import('../server/lib/names.js');
  const op=(path='index.html',content='<title>Expenses</title>')=>({type:'file',content,path,index:0});
  assert.equal(nameNewPage([op(),op('app.js','')],'Create an expense tracker').to,'expense-tracker.html');
  assert.equal(nameNewPage([op()],'Создай сайт «Расходы.html»').to,'Расходы.html');
  assert.equal(nameNewPage([op('calc.html')],'Создай калькулятор'),undefined);
  assert.equal(nameNewPage([op(),op('pages/info.html')],'Create a blog'),undefined);
  assert.equal(nameNewPage([op('pages/index.html')],'Create a blog'),undefined);
  assert.equal(nameNewPage([op(),op('app.js','return "index.html"')],'Create a blog'),undefined);
  assert.equal(topicName('../Итоги 2026.pdf'),'Итоги-2026');
  assert.doesNotMatch(disposition('отчёт\r\n".zip'),/[^\x20-\x7e]/);
});
test('1.4 temporary documents are session-bound, expire and can be revoked',async()=>{
  const {stageDownload,getDownload,clearDownloads}=await import('../server/lib/downloads.js');
  const now=Date.now();
  const ticket=stageDownload('one','file.pdf',{data:Buffer.from('content')},now);
  const id=ticket.url.split('/').pop();
  assert.equal(getDownload('two',id),null);
  assert.ok(getDownload('one',id,ticket.expires-1));
  assert.equal(getDownload('one',id,ticket.expires),null);
  clearDownloads('one');
  assert.equal(getDownload('one',id),null);
});

test('1.4 online checks refuse a simulated endpoint and do not silently pass without keys',async()=>{
  const {spawnSync}=await import('node:child_process');
  const check=(flag,endpoint='')=>spawnSync(process.execPath,['tools/live-140.mjs',flag],{encoding:'utf8',
    env:{PATH:process.env.PATH,TMPDIR:os.tmpdir(),CAIRN_ENV_FILE:'/nonexistent',CAIRN_TEST_PROVIDER_BASE:endpoint}});
  const offline=check('--check');
  assert.equal(offline.status,0,offline.stderr);
  assert.equal(offline.stdout.match(/Prepared only/g)?.length,2);
  const missing=check('--live');
  assert.equal(missing.status,2);
  assert.match(missing.stderr,/No configured provider keys/);
  const redirected=check('--live','http://127.0.0.1:1');
  assert.equal(redirected.status,2);
  assert.match(redirected.stderr,/Refusing to use a test endpoint/);
});
