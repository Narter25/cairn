import {words} from './text.js';
import * as chats from './chats.js';

export function chunks(name,text) {
  const out=[];
  let line=1;
  for (let at=0; at<text.length;) {
    let end=Math.min(text.length,at+2000);
    if (end<text.length) {
      const nl=text.lastIndexOf('\n',end-1);
      if (nl>=at+800) end=nl+1;
      if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
    }
    const part=text.slice(at,end);
    out.push({name,line,piece:`[${name} L${line}]\n${part}`});
    line+=(part.match(/\n/g)||[]).length;
    at=end;
  }
  return out;
}
const tokenize=s=>words(s.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ')).map(x=>x.replaceAll('ё','е'));
function cosine(a,b) {
  if (!a || !b || a.length!==b.length) return 0;
  let dot=0,aa=0,bb=0;
  for (let i=0;i<a.length;i++) { dot+=a[i]*b[i]; aa+=a[i]**2; bb+=b[i]**2; }
  return dot/Math.sqrt(aa*bb)||0;
}
export function rank(items,query,vectors=null) {
  const keys=new Set(tokenize(query.slice(0,2000)).slice(0,80));
  const freq=new Map();
  let total=0;
  const rows=items.map((item,i)=>{
    const terms=tokenize(item.piece);
    total+=terms.length;
    const counts=new Map();
    for (const w of terms) if(keys.has(w)) counts.set(w,(counts.get(w)||0)+1);
    for (const key of counts.keys()) freq.set(key,(freq.get(key)||0)+1);
    return {i,item,counts,len:terms.length};
  });
  const avg=total/rows.length||1;
  return rows.map(({item,i,counts,len})=>{
    let bm=0;
    for (const [k,n] of counts) {
      const df=freq.get(k);
      bm+=Math.log(1+(items.length-df+0.5)/(df+0.5))*n*2.2/(n+1.2*(0.25+0.75*len/avg));
    }
    const sim=vectors?cosine(vectors[0],vectors[i+1]):0;
    return {...item,score:bm/(3+bm)+Math.max(0,sim)*0.85};
  }).sort((a,b)=>b.score-a.score);
}
const endpoint=process.env.CAIRN_EMBEDDINGS_URL;
export const semanticAvailable=!!endpoint && /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/v1\/embeddings$/.test(endpoint);
export async function retrieve(items,query,limit,semantic=false) {
  let ranked=rank(items,query),method='BM25';
  if (semantic && semanticAvailable && query && ranked.length) {
    // Re-rank a bounded shortlist with an explicitly configured local embedding service.
    const short=ranked.slice(0,48);
    try {
      const r=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({input:[query.slice(0,2000),...short.map(x=>x.piece)],model:process.env.CAIRN_EMBEDDING_MODEL || 'local'}),signal:AbortSignal.timeout(6000)});
      if (!r.ok) throw Error();
      const vectors=(await r.json()).data.sort((a,b)=>a.index-b.index).map(d=>d.embedding);
      if (vectors.length!==short.length+1 || vectors.some(v=>!Array.isArray(v)||!v.length||v.length!==vectors[0].length||!v.every(Number.isFinite))) throw Error();
      ranked=[...rank(short,query,vectors),...ranked.slice(short.length)];
      method+=' + cosine';
    } catch { method+=' (embedding service unavailable)'; }
  }
  const hits=[];
  for (const r of ranked) {
    if (limit<=0) break;
    hits.push({...r,piece:r.piece.slice(0,limit)});
    limit-=r.piece.length+2;
  }
  return {hits,method};
}

export async function recall(uid,meta,settings,history,query,files) {
  if (meta.temporary || /не используй (?:долгосрочную )?память|без памяти|do not use memory|ignore previous chats/i.test(query)) return '';
  const items=[];
  if (settings?.memory) items.push(...chunks('User notes',settings.memory));
  const add=messages=>{
    for (const m of messages.slice(-150)) {
      if (m.status==='running' || !m.text) continue;
      items.push(...chunks(m.role+' '+m.id,m.text.slice(0,2200)));
    }
  };
  if (history.length>12) add(history.slice(0,-8));
  const seen=new Set();
  if (meta.workspace) for (const c of chats.listChats(uid)) {
    if (c.id===meta.id || c.temporary || c.workspace!==meta.workspace) continue;
    const messages=chats.chatDoc(uid,c.id).data.messages;
    add(messages);
    if (files && seen.size<8) for (const msg of messages.slice(-30).reverse()) {
      if (seen.size>=8) break;
      for (const part of msg.attachments || []) {
        if (seen.size>=8 || seen.has(part.id) || !part.chars) continue;
        seen.add(part.id);
        const file=await files.getMeta(uid,part.id);
        if (!file?.chars) continue;
        if (file.indexed) {
          const result=await files.retrieveFile(uid,file,query,7000,false);
          items.push(...result.hits);
        } else items.push(...chunks(file.name,(await files.readText(uid,file.id)).slice(0,12000)));
      }
    }
    if (items.length>=1200) break;
  }
  if (!items.length) return '';
  const {hits}=await retrieve(items,query,9000,settings?.semantic);
  return hits.filter(x=>x.name==='User notes'||x.score>0).map(x=>x.piece).join('\n');
}
