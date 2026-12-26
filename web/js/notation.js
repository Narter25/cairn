// Small offline MathML subset. Unknown input stays readable as source.
const SYMBOLS={pi:'π',alpha:'α',beta:'β',theta:'θ',gamma:'γ',delta:'δ',sigma:'σ',lambda:'λ',infty:'∞',
  pm:'±',le:'≤',ge:'≥',ne:'≠',times:'×',cdot:'·',to:'→',sum:'∑',int:'∫',approx:'≈'};
export function mathTree(source) {
  if (!source || source.length>800) return null;
  const t=source.match(/\\[a-zA-Z]+|\d+(?:[.,]\d+)?|[^\s]/gu)||[];
  let p=0;
  const atom=()=>{
    const s=t[p++];
    if (!s || ['}','^','_'].includes(s)) throw Error();
    if (s==='{') { const group=row(); if(t[p++]!=='}') throw Error(); return group; }
    if (s==='\\frac') return ['mfrac',atom(),atom()];
    if (s==='\\sqrt') return ['msqrt',atom()];
    if (s.startsWith('\\')) {
      if (!Object.hasOwn(SYMBOLS,s.slice(1))) throw Error();
      return ['mo',SYMBOLS[s.slice(1)]];
    }
    return [/^\d/.test(s)?'mn':/^\p{L}$/u.test(s)?'mi':'mo',s];
  };
  const row=()=>{
    const r=['mrow'];
    while(p<t.length && t[p]!=='}') {
      let node=atom();
      while (['^','_'].includes(t[p])) node=[t[p++]==='_'?'msub':'msup',node,atom()];
      r.push(node);
    }
    if (r.length<2) throw Error();
    return r;
  };
  try { const r=row(); return p===t.length?r:null; } catch { return null; }
}
export function mathNode(source,display=false) {
  const tree=mathTree(source);
  if (!tree || !document.createElementNS) return null;
  const build=([tag,...children])=>{
    const el=document.createElementNS('http://www.w3.org/1998/Math/MathML',tag);
    el.append(...children.map(x=>typeof x==='string'?x:build(x)));
    return el;
  };
  const el=build(['math',tree]);
  if(display) el.setAttribute('display','block');
  el.setAttribute('aria-label',source);
  return el;
}
export function flowEdges(source) {
  const lines=source.trim().split(/\r?\n/);
  if(!/^(?:graph|flowchart)\s+(?:LR|RL|TD|TB|BT)\s*;?\s*$/.test(lines.shift()) || !lines.length || lines.length>50) return null;
  const labels=new Map(),edges=[];
  for(const line of lines) {
    const m=/^\s*(\w+)(?:\[([^\]\n]{1,80})\])?\s*-->\s*(\w+)(?:\[([^\]\n]{1,80})\])?\s*;?\s*$/.exec(line);
    if(!m) return null;
    if(m[2]) labels.set(m[1],m[2]);
    if(m[4]) labels.set(m[3],m[4]);
    edges.push([m[1],m[3]]);
  }
  return edges.map(edge=>edge.map(id=>labels.get(id)||id));
}
