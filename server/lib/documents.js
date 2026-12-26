import {execFile,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {bad,HttpError} from './http.js';
const python=process.env.CAIRN_PYTHON || 'python3';
const worker=fileURLToPath(new URL('../../tools/document_worker.py',import.meta.url));
const mime={docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',pdf:'application/pdf'};
const probe=spawnSync(python,['-I','-c',`import importlib.util
for fmt, mod in [('docx','docx'),('xlsx','openpyxl'),('pdf','fitz'),('pptx','pptx')]:
 if importlib.util.find_spec(mod):print(fmt)`],{timeout:3000,encoding:'utf8'});
export const formats=(probe.stdout||'').trim().split(/\s+/).filter(x=>Object.hasOwn(mime,x));
let active=0;
export async function makeDocument(format,body,original) {
  if (!formats.includes(format)) throw bad('format_unavailable','Document renderer unavailable');
  if (typeof body!=='string' || !body.trim() || body.length>150000 || original?.length>12000000)
    throw bad('invalid_document','Check document size and text');
  if (active>=2) throw new HttpError(429,'busy','Document queue full');
  active++;
  try {
    const data=await new Promise((resolve,reject)=>{
      const p=execFile(python,['-I',worker],{timeout:20000,maxBuffer:16000000,killSignal:'SIGKILL',
        env:{PATH:process.env.PATH,LANG:'C.UTF-8'},encoding:'buffer'},(err,data)=>{
        if (err || !data?.length) reject(bad('render_error','Could not process this document'));
        else resolve(data);
      });
      p.stdin.on('error',()=>{});
      p.stdin.end(JSON.stringify({format,body,original:original?.toString('base64')}));
    });
    return {data,mime:mime[format]};
  } finally { active--; }
}
