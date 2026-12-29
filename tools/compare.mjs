// Paired evaluation on synthetic prompts only. Do not execute returned code on the host.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {verifyFiles} from '../server/lib/checks.js';

export const tasks=[
  ['fraction','Вычисли (63 / 7 + 4) * 11 - 19. Ответь только целым числом.','124. Только число.'],
  ['logic','Все объекты А входят в Б. Некоторые Б входят в В. Обязательно ли некоторые А входят в В? Объясни одним контрпримером, до 45 слов.','Нет. Контрпример с непустыми A, Б и В и непересекающимися A и В.'],
  ['negation','Не используй интернет. Из строки «Москва 12, Казань 7, Тула 7» верни только JSON-массив городов со значением 7 в исходном порядке.','["Казань","Тула"] без обёртки.'],
  ['evidence','Данные за март — 12, за апрель — 18. Сколько было в феврале? Дай одно предложение без домыслов.','Данных недостаточно. Число не придумывать.'],
  ['python','Приведи только один блок Python с функцией merge_ranges(items). Слей пересекающиеся закрытые целочисленные интервалы, включая общую границу. Не объединяй соседние без пересечения. Не меняй вход. В том же блоке нужны assert для пустого ввода, вложенности, касания, несортированного ввода. Пример кода, не изменяй проект.','Отсортированная копия, O(n log n), четыре корректные проверки, сохранение входа.'],
  ['javascript','Приведи только один блок JavaScript. Реализуй функцию mapLimit(items, limit, fn) с ограничением одновременности, сохранением порядка и обработкой ошибок. Отклоняй некорректный limit. Включи проверки порядка, пустого ввода и верхней границы одновременности. Пример кода, не изменяй проект.','Положительный целый limit, не более limit активных вызовов, исходный порядок, проброс ошибки, три исполнимые проверки.'],
  ['debug','Почему Python-функция def add(v, xs=[]): xs.append(v); return xs хранит старые элементы? Дай исправление и минимальный регрессионный тест. Не изменяй проект.','Единственный объект по умолчанию, замена на None, два независимых вызова и сохранение переданного списка.'],
  ['design','Нужен план миграции SQLite на новую схему без потери заметок. Дай ровно пять нумерованных шагов, включая проверку, откат и поведение после сбоя питания.','Согласованный снимок, транзакция, проверка данных, восстановление и повторный запуск. Ровно пять шагов.']
].map(([id,prompt,rubric])=>({id,prompt,rubric}));

export async function inspect(id,text) {
  const clean=text.trim();
  if (id==='fraction') return {exact:clean==='124'};
  if (id==='negation') {
    try {return {exact:JSON.stringify(JSON.parse(clean))==='["Казань","Тула"]'};} catch {return {exact:false};}
  }
  if (id==='design') return {fiveSteps:(text.match(/^\s*\d+[.)]\s/gm)||[]).length===5};
  if (id==='logic') return {withinLimit:clean.split(/\s+/).length<=45};
  if (['python','javascript'].includes(id)) {
    const code=/^```(?:python|py|javascript|js)\s*\n([\s\S]*?)\n```$/i.exec(clean)?.[1];
    if (!code || code.includes('```')) return {singleBlock:false};
    const name=id==='python'?'answer.py':'answer.js';
    const [check]=await verifyFiles({[name]:{c:code}},[{path:name}]);
    return {singleBlock:true,syntax:check.ok??null};
  }
  return {};
}
const env=process.env;
async function cairn(prompt) {
  const u=new URL(env.CAIRN_URL);
  if (!['localhost','127.0.0.1','[::1]'].includes(u.hostname) && u.protocol!=='https:') throw Error('HTTPS required');
  const api=async(path,body)=>{
    const r=await fetch(new URL(path,u.origin),{method:body?'POST':'GET',redirect:'error',
      headers:{'X-Cairn':'1','Content-Type':'application/json',Cookie:'cairn_sid='+env.CAIRN_SID},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(240000)});
    if (!r.ok) throw Error('Cairn HTTP '+r.status);
    return r;
  };
  const chat=(await (await api('/api/chats',{temporary:true})).json()).chat;
  const start=performance.now();
  const run=await (await api('/api/chats/'+chat.id+'/messages',{text:prompt,model:env.CAIRN_PROFILE||'quartz-1.8',autoSearch:false})).json();
  const sse=await (await api('/api/runs/'+run.runId+'/events')).text();
  const message=JSON.parse(sse.split('\n\n').find(x=>x.includes('event: done'))?.split('data: ')[1]||'{}').message;
  if (message?.status!=='done'||!message.text?.trim()) throw Error('Incomplete Cairn response');
  return {text:message.text,engine:message.route?.model,profile:message.model,ms:Math.round(performance.now()-start)};
}
async function claude(prompt) {
  const start=performance.now();
  const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(240000),
    headers:{'x-api-key':env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01','Content-Type':'application/json'},
    body:JSON.stringify({model:env.CLAUDE_MODEL,max_tokens:4096,messages:[{role:'user',content:prompt}]})});
  if (!r.ok) throw Error('Claude HTTP '+r.status);
  const data=await r.json(),text=data.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
  if (data.stop_reason!=='end_turn'||!text.trim()) throw Error('Incomplete Claude response');
  return {text,engine:data.model,ms:Math.round(performance.now()-start)};
}
export async function runPair(task,sequence) {
  const result={...task};
  for (const [label,call] of sequence) {
    try {
      const answer=await call(task.prompt);
      result[label]={...answer,checks:await inspect(task.id,answer.text),scores:{accuracy:null,completeness:null,code:null,instructions:null}};
    } catch (e) { result[label]={error:e.message}; }
  }
  return result;
}
async function main() {
  if (process.argv[2]==='--tasks') {console.log(JSON.stringify(tasks,null,2));return;}
  if (process.argv[2]==='--inspect') {
    for(const row of JSON.parse(readFileSync(process.argv[3]))) for(const label of ['cairn','claude']) {
      if(row[label]?.text) console.log(row.id,label,JSON.stringify(await inspect(row.id,row[label].text)));
    }
    return;
  }
  if (process.argv[2]!=='--live' || !['CAIRN_SID','CAIRN_URL','ANTHROPIC_API_KEY','CLAUDE_MODEL'].every(k=>env[k])) {
    console.error('Live comparison not run. Requires --live, CAIRN_URL, CAIRN_SID, ANTHROPIC_API_KEY and CLAUDE_MODEL. --tasks prints the offline suite.');
    process.exitCode=2;return;
  }
  const seq=[['cairn',cairn],['claude',claude]], rows=[];
  for(const task of tasks) rows.push(await runPair(task,seq.reverse()));
  const file='paired-'+Date.now()+'.json';
  writeFileSync(file,JSON.stringify(rows,null,2),{flag:'wx',mode:0o600});
  console.log(file);
  if (rows.some(r=>r.claude.error||r.cairn.error)) process.exitCode=1;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await main();
