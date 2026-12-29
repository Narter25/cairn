// WebView and its native save picker both fetch a document. The same bytes must
// remain available to that session for both requests without rerendering it.
import { randomBytes } from 'node:crypto';
import { HttpError } from './http.js';

const TTL=15*60*1000;
const tickets=new Map();
function purge(now) {
  for (const [id,item] of tickets) if (item.expires<=now) tickets.delete(id);
}
setInterval(()=>purge(Date.now()),60000).unref();

export function stageDownload(session, name, result, now=Date.now()) {
  purge(now);
  let total=result.data.length, own=total, count=0;
  for (const item of tickets.values()) {
    total+=item.data.length;
    if (item.session===session) { own+=item.data.length; count++; }
  }
  if (count>=24 || tickets.size>=128 || total>64*1024*1024 || own>32*1024*1024)
    throw new HttpError(429,'busy','Temporary download space is full. Please retry later.');
  const id=randomBytes(24).toString('hex'), expires=now+TTL;
  tickets.set(id,{...result,name,session,expires});
  return {url:'/api/documents/'+id,name,size:result.data.length,expires};
}

export function getDownload(session,id,now=Date.now()) {
  const ticket=tickets.get(id);
  if (!ticket || ticket.session!==session || ticket.expires<=now) return null;
  return ticket;
}
export function clearDownloads(session) {
  for (const [id,item] of tickets) if (item.session===session) tickets.delete(id);
}
