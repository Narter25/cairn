// Independent opt-in smoke test. Never read an account, chat or project from the installation.
// Real calls use the configured provider quotas. Do not execute provider-generated code.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args=process.argv.slice(2);
const style=args.includes('--style');
const [mode,profile='topaz-1.8',channel,...rest]=args.filter(x=>x!=='--style');
if (!['--live','--check'].includes(mode) || (channel && channel!=='--nixory') || rest.length) {
  console.error('Use --check for local preparation, or --live [topaz-1.8] [--nixory] [--style]. Default: two project tasks. --style: one short Russian reply.');
  process.exit(2);
}
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cairn-live-'));
try {
  process.env.DATA_DIR=path.join(temp,'data');
  process.env.DATA_KEY_FILE=path.join(temp,'key');
  fs.writeFileSync(process.env.DATA_KEY_FILE,randomBytes(32).toString('hex'),{mode:0o600});
  const {modelsConfig,providers,providerKeys,cfg}=await import('../server/config.js');
  const model=modelsConfig.models.find(m=>m.id===profile);
  if (!model) throw Error('Unknown profile');
  if (cfg.testing.providerBase) throw Error('Refusing to use a test endpoint');
  const candidates=model.chain.filter(e=>channel ? e.provider==='nixory' : !providers[e.provider]?.optIn);
  const ready=candidates.some(e=>providerKeys(e.provider).length);
  if (mode==='--live' && !ready) throw Error('No configured provider keys for '+profile);
  const {planTurn}=await import('../server/lib/plan.js');
  const {route}=await import('../server/lib/llm.js');
  const {prepare,makeBuilder}=await import('../server/lib/context.js');
  const {getProject}=await import('../server/lib/project.js');
  const {nameNewPage}=await import('../server/lib/names.js');
  const {verifyFiles}=await import('../server/lib/checks.js');
  const {batchReply}=await import('../web/js/shared/protocol.js');
  const uid='0000000000000001';
  const user={username:'CairnTest',settings:{lang:'ru'}};
  const items=style ? [
    {text:'В журнале три коротких ответа, по одному от каждого сервера. Все верные. Можно ли считать сервис стабильным? Ответь по-русски, без списка, максимум в трёх предложениях. Подскажи, что проверить дальше.'}
  ] : [
    {text:'Создай в одном файле expense-tracker.html страницу учёта расходов. Заголовок «Мои расходы», кнопка «Добавить». Без внешних ресурсов.',
      check:p=>{
        assert.deepEqual(Object.keys(p.files),['expense-tracker.html']);
        assert.match(p.text('expense-tracker.html'),/Мои расходы/);
        assert.match(p.text('expense-tracker.html'),/Добавить/);
      }},
    {text:'Поправь счётчик в counter.js. Замени шаг с 1 на 3 и убери последний пункт «Архив» из массива tabs. Сохрани имя функции и остальные файлы.',
      setup:async p=>{
        await p.setFile('counter.js','const tabs = ["Главная", "Архив"];\nfunction next(n) { return n + 1; }\n');
        await p.setFile('notes.txt','Keep this note.');
      },
      check:p=>{
        const code=p.text('counter.js');
        assert.equal(p.text('notes.txt'),'Keep this note.');
        assert.match(code,/function\s+next\b/);
        assert.match(code,/\+\s*3\b/);
        assert.match(code,/Главная/);
        assert.doesNotMatch(code,/Архив/);
      }}
  ];
  let failed=0;
  for (const [i,item] of items.entries()) {
    const project=getProject(uid,String(i+1).padStart(16,'0'),'main');
    await item.setup?.(project);
    const {text}=item;
    const plan=planTurn({text,model,hasProject:!project.empty});
    if (channel) plan.providers=['nixory'];
    assert.equal(!!plan.projectMode,!style);
    assert.equal(plan.search.mode,'off');
    if (style) plan.maxTokens = Math.min(plan.maxTokens, 800);
    else plan.nonce=randomBytes(15).toString('hex');
    plan.contextDemand=text.length/3;
    const prep=await prepare({uid,current:[],history:[],query:text});
    const build=makeBuilder({user,model,plan,prep,text,history:[],project,tz:'UTC'});
    const usable=candidates.filter(e=>!build(e).skip);
    assert.ok(usable.length);
    if (mode==='--check') {
      console.log(profile,i+1,'Prepared only. No provider call.',{ready,effort:plan.effort,maxTokens:plan.maxTokens});
      continue;
    }
    try {
      const signal=AbortSignal.timeout(180000);
      const result=await route({model,plan,build,signal,patience:10000});
      const {provider,model:engine,ms,maxTokens,capped,fallback,reduced}=result.route;
      console.log(profile,i+1,{provider,engine,ms,maxTokens,capped,fallback,reduced});
      if (style) {
        const answer=result.text.trim();
        assert.equal(result.finish,'stop');
        assert.match(answer,/[а-яё]/i);
        // Print an escaped sample for human review, never a style score.
        const {redact}=await import('../server/config.js');
        console.log('Реплика для ручной оценки',JSON.stringify(redact(answer)).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,''));
        assert.doesNotMatch(answer,/^\s*(?:[-*•]|\d+[.)])\s|<cairn_/mi);
        continue;
      }
      const batch=batchReply(result.text,plan.nonce);
      assert.ok(result.finish==='stop' && !batch.truncated && batch.ops.length);
      if (project.empty) nameNewPage(batch.ops,text);
      const applied=await project.applyOps(batch.ops,{signal,check:async(work,changes)=>{
        const checks=await verifyFiles(work,changes,{signal,execute:false});
        if (checks.some(c=>c.ok===false)) return 'syntax';
      }});
      assert.ok(applied.changed);
      item.check(project);
      console.log('PASS',i+1);
    } catch (e) {
      console.error('FAIL',i+1,e.kind || e.code || e.name);
      failed++;
    }
  }
  if (failed) process.exitCode=1;
} catch (e) {
  console.error('NOT RUN:',e.message);
  process.exitCode=2;
} finally {
  fs.rmSync(temp,{recursive:true,force:true});
}
