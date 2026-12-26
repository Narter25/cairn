// A deliberately small exact arithmetic grammar. Only an entire, unambiguous expression is accepted.
export function calculate(text) {
  const expr=text.trim().replace(/^(?:вычисли(?:те)?|сколько будет|посчитай|calculate|compute)\s*[:=]?\s+/i,'')
    .replace(/[=?]\s*$/,'').replace(/×/g,'*').replace(/÷/g,'/').replace(/−/g,'-');
  if (expr.length>280 || !/^[\s0-9.,()+*/-]+$/.test(expr) || !/\d\s*[+*/-]|\)\s*[+*/-]/.test(expr)) return null;
  const tokens=expr.match(/\d+(?:[.,]\d+)?|[^\s]/g)||[];
  let pos=0;
  function atom() {
    const t=tokens[pos++];
    if (t==='(') { const result=sum(); if(tokens[pos++]!==')') throw Error(); return result; }
    if (t==='-') { const [x,y]=atom(); return [-x,y]; }
    if (!/^\d+(?:[.,]\d+)?$/.test(t)) throw Error();
    const [a,b='']=t.split(/[.,]/);
    return [BigInt(a+b),10n**BigInt(b.length)];
  }
  function product() {
    let [a,b]=atom();
    while (['*','/'].includes(tokens[pos])) {
      const div=tokens[pos++]==='/';
      const [x,y]=atom();
      if (div && !x) throw Error();
      a*=div?y:x; b*=div?x:y;
    }
    return [a,b];
  }
  function sum() {
    let [a,b]=product();
    while (['+','-'].includes(tokens[pos])) {
      const neg=tokens[pos++]==='-';
      const [x,y]=product();
      a=a*y+(neg?-x:x)*b; b*=y;
    }
    return [a,b];
  }
  try {
    let [n,d]=sum();
    if (pos!==tokens.length || !d) return null;
    if (d<0n) {n=-n;d=-d;}
    let x=n<0n?-n:n,y=d;
    while(y) [x,y]=[y,x%y];
    n/=x; d/=x;
    return {expr,value:d===1n?String(n):n+'/'+d};
  } catch { return null; }
}

export function citationCheck(text,sources) {
  if (!sources.length) return null;
  const refs=new Set([...text.replace(/```[\s\S]*?```|`[^`]*`/g,'').matchAll(/\[(\d{1,3})\](?!\()/g)].map(m=>Number(m[1])));
  if (!refs.size) return {name:'[ ]',kind:'references',reason:'No references'};
  const missing=[...refs].filter(n=>!sources.some(s=>s.n===n&&s.access!=='failed'));
  return {name:[...refs].map(n=>'['+n+']').join(' '),kind:'references',ok:!missing.length,
    output:missing.length?'Unavailable references: '+missing.join(', '):'Referenced records exist. Claim accuracy not established.'};
}
