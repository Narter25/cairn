import {spawn} from 'node:child_process';
import {bad,HttpError} from './http.js';
const config=JSON.parse(process.env.CAIRN_MCP_SERVERS || '{}');
const protocolVersion='2025-06-18';
let active=0;

// Only trusted local processes configured by the operator. Chat text is never dispatched.
export async function callMcp(name,{tool,args={}}={}) {
  const spec=Object.hasOwn(config,name) && config[name];
  if (!spec || typeof spec.command!=='string' || !Array.isArray(spec.tools) ||
      (tool!==undefined && (!spec.tools.includes(tool) || typeof tool!=='string')))
    throw bad('tool_unavailable','Tool not configured');
  if (!args || typeof args!=='object' || Array.isArray(args)) throw bad('tool_arguments','Invalid input');
  if (active>=3) throw new HttpError(429,'busy','Tool queue full');
  active++;
  try {
    return await new Promise((resolve,reject)=>{
      const p=spawn(spec.command,spec.args || [],{stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH,LANG:'C.UTF-8'}});
      let buffer='',size=0,finished=false,id=1;
      const timer=setTimeout(()=>end(null),15000);
      function end(result) {
        if (finished) return;
        finished=true; clearTimeout(timer); p.stdin.end(); p.kill('SIGKILL');
        if (result) resolve(result); else reject(bad('tool_failed','MCP request failed'));
      }
      const send=(method,params,id)=>p.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
      p.on('error',()=>end(null));p.stdin.on('error',()=>end(null));p.on('close',()=>end(null));
      p.stdout.setEncoding('utf8');
      p.stdout.on('data',chunk=>{
        size+=chunk.length;
        if (size>1000000) return end(null);
        buffer+=chunk;
        while (!finished && buffer.includes('\n')) {
          const at=buffer.indexOf('\n'),line=buffer.slice(0,at); buffer=buffer.slice(at+1);
          try {
            const msg=JSON.parse(line);
            if (msg.id!==id || msg.jsonrpc!=='2.0') continue;
            if (msg.error || !msg.result) return end(null);
            if (id===1) {
              if (msg.result.protocolVersion!==protocolVersion || !msg.result.capabilities?.tools) return end(null);
              send('notifications/initialized',{});
              send('tools/list',{},++id);
            } else if (id===2) {
              const tools=msg.result.tools.filter(t=>spec.tools.includes(t.name));
              if (!tool) return end({tools});
              if (!tools.some(t=>t.name===tool)) return end(null);
              send('tools/call',{name:tool,arguments:args},++id);
            } else end(msg.result);
          } catch { end(null); }
        }
      });
      send('initialize',{protocolVersion,capabilities:{},clientInfo:{name:'Cairn',version:'1.4.0'}},id);
    });
  } finally { active--; }
}
