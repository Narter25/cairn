import { spawn, spawnSync } from 'node:child_process';
const python = process.env.CAIRN_PYTHON || 'python3';
const hasPython = spawnSync(python,['-I','-S','-V'],{stdio:'ignore',timeout:2000}).status===0;
const podman = process.env.CAIRN_PODMAN || 'podman';
const images = {python:process.env.CAIRN_PY_IMAGE,javascript:process.env.CAIRN_JS_IMAGE};
const pinned = s=>/^[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(s||'');
export const sandboxLanguages = Object.keys(images).filter(k=>pinned(images[k]) &&
  spawnSync(podman,['image','exists',images[k]],{timeout:3000}).status===0);
let active=0;
export async function bounded(command,args,source,signal,timeout=5000,env={}) {
  if (active>=3) throw new Error('Check queue full');
  active++;
  try {
    return await new Promise((resolve,reject)=>{
      const child=spawn(command,args,{signal,timeout,killSignal:'SIGKILL',env:{PATH:process.env.PATH,LANG:'C.UTF-8',...env},stdio:['pipe','pipe','pipe']});
      let output='',overflow=false;
      const add=chunk=>{
        if (overflow) return;
        output+=chunk;
        if (output.length>12000) { overflow=true; child.kill('SIGKILL'); }
      };
      child.stderr.on('data',add); child.stdout.on('data',add);
      child.on('error',reject);
      child.once('close',(code,why)=>resolve({ok:code===0&&!overflow,code,output:overflow?'Output limit exceeded':(why||output.slice(0,4000))}));
      child.stdin.on('error',()=>{});
      child.stdin.end(source);
    });
  } finally { active--; }
}
export function containerArgs(language,image) {
  if (!['javascript','python'].includes(language)||!pinned(image)) throw new Error('No pinned runtime');
  return ['run','--rm','--pull=never','--network=none','--read-only','--read-only-tmpfs=false','--user=65534:65534',
    '--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=24','--memory=192m','--memory-swap=192m','--cpus=0.5',
    '--ulimit=cpu=3:4','--ulimit=nofile=64:64','--timeout=7','--http-proxy=false','--log-driver=none','-i',
    '--entrypoint',language==='python'?'python3':'node',image,...(language==='python'?['-I','-S','-B','-']:['--max-old-space-size=64','-'])];
}
export async function runIsolated(language,source,signal) {
  if (!sandboxLanguages.includes(language)) throw new Error('Isolated runtime is unavailable');
  if (typeof source!=='string'||Buffer.byteLength(source)>160000) throw new Error('Invalid source length');
  return bounded(podman,containerArgs(language,images[language]),source,signal,13000,{HOME:process.env.HOME,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR});
}
export async function verifyFiles(work,changes,{signal,execute=false}={}) {
  const tests=[];
  for (const name of new Set(changes.map(c=>c.to||c.path))) {
    const file=work[name];
    if (!file || file.b || !/\.(?:m?js|cjs|py|json)$/i.test(name)) continue;
    if (tests.length>=12) { tests.push({name,kind:'skipped',reason:'check limit'}); break; }
    const source=file.c;
    const lang=/\.py$/i.test(name)?'python':/\.json$/i.test(name)?'json':'javascript';
    signal?.throwIfAborted();
    let result;
    if (lang==='json') {
      try { JSON.parse(source); result={ok:true}; } catch(e) { result={ok:false,output:e.message}; }
    } else if (lang==='python') {
      if (!hasPython) { tests.push({name,kind:'skipped',reason:'python3 missing'}); continue; }
      result=await bounded(python,['-I','-S','-c','import sys; compile(sys.stdin.buffer.read(),"<input>","exec")'],source,signal);
    } else {
      const mode=name.endsWith('.cjs')?'commonjs':'module';
      result=await bounded(process.execPath,['--check','--input-type='+mode],source,signal);
      if (!result.ok && name.endsWith('.js')) result=await bounded(process.execPath,['--check','--input-type=commonjs'],source,signal);
    }
    tests.push({name,kind:'syntax',...result});
    if (result.ok && execute && /(?:^|\/)(?:test_.*\.py|.*(?:\.test\.[cm]?js|_test\.py))$/.test(name)) {
      if (sandboxLanguages.includes(lang)) tests.push({name,kind:'runtime',...await runIsolated(lang,source,signal)});
      else tests.push({name,kind:'skipped',reason:'runtime unavailable'});
    }
    if (tests.some(t=>t.ok===false)) break;
  }
  return tests;
}
