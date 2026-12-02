// Small regex-based syntax highlighter (no dependencies). highlight(code, lang) returns an HTML string
// made only of escaped text and <span class="t-…"> wrappers, so it is safe to assign with innerHTML.
// Token classes (coloured in css/markdown.css): t-k keyword, t-s string, t-c comment, t-n number, t-f function,
// t-t type / class, t-a attribute / property, t-v builtin / variable, t-g tag, t-m meta, t-add / t-del (diffs).

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const kw = (words) => `\\b(?:${words.trim().split(/\s+/).join('|')})\\b`;

const JS_KW = 'as async await break case catch class const continue debugger default delete do else enum export extends finally for from function get if implements import in instanceof interface let new of package private protected public return set static super switch this throw try typeof var void while with yield type namespace declare abstract readonly keyof satisfies';
const JS_BUILTIN = 'true false null undefined NaN Infinity console window document Math JSON Object Array String Number Boolean Promise Map Set Date RegExp Error Symbol process require module exports globalThis';
const C_LIKE_STR = String.raw`"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'`;
const NUM = String.raw`\b(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)n?\b`;
const SLASH_COMMENTS = String.raw`\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`;

const cLike = (keywords, builtins = '', extra = []) => [
  ['t-c', SLASH_COMMENTS],
  ...extra,
  ['t-s', C_LIKE_STR],
  ['t-k', kw(keywords)],
  ['t-v', builtins ? kw(builtins) : null],
  ['t-n', NUM],
  ['t-t', String.raw`\b[A-Z][A-Za-z0-9_]*\b`],
  ['t-f', String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`]
];

const LANGS = {
  javascript: [
    ['t-c', SLASH_COMMENTS],
    ['t-s', String.raw`\`(?:\\[\s\S]|[^\`\\])*\`|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'`],
    ['t-k', kw(JS_KW)], ['t-v', kw(JS_BUILTIN)], ['t-n', NUM],
    ['t-t', String.raw`\b[A-Z][A-Za-z0-9_]*\b`],
    ['t-f', String.raw`\b[A-Za-z_$][\w$]*(?=\s*\()`],
    ['t-a', String.raw`\b[A-Za-z_$][\w$]*(?=\s*:(?!:))`]
  ],
  json: [
    ['t-a', String.raw`"(?:\\.|[^"\\\n])*"(?=\s*:)`], ['t-s', String.raw`"(?:\\.|[^"\\\n])*"`], ['t-c', SLASH_COMMENTS],
    ['t-v', kw('true false null')], ['t-n', String.raw`-?\b\d[\d.]*(?:[eE][+-]?\d+)?\b`]
  ],
  python: [
    ['t-c', String.raw`#[^\n]*`],
    ['t-s', String.raw`(?:[rRbBfFuU]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')`],
    ['t-m', String.raw`(?<=^[ \t]*)@[\w.]+`],
    ['t-k', kw('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case')],
    ['t-v', kw('True False None self cls print len range int str float list dict set tuple bool open super isinstance')],
    ['t-n', NUM], ['t-t', String.raw`\b[A-Z][A-Za-z0-9_]*\b`], ['t-f', String.raw`\b[A-Za-z_]\w*(?=\s*\()`]
  ],
  bash: [
    ['t-c', String.raw`(?<=^|\s)#[^\n]*`],
    ['t-s', String.raw`"(?:\\[\s\S]|[^"\\])*"|'[^']*'`],
    ['t-v', String.raw`\$(?:\{[^}\n]*\}|[A-Za-z_]\w*|[0-9@#?*!$-])`],
    ['t-k', kw('if then else elif fi for while until do done case esac in function select return exit export local readonly set unset source alias')],
    ['t-a', String.raw`(?<=\s)--?[A-Za-z][\w-]*`],
    ['t-f', String.raw`(?<=^[ \t]*|[|;&(][ \t]*)[A-Za-z_./~][\w./~-]*`],
    ['t-n', NUM]
  ],
  sql: [
    ['t-c', String.raw`--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)`], ['t-s', String.raw`'(?:''|[^'])*'`],
    ['t-k', kw('select from where insert into values update set delete create table alter drop index join left right inner outer cross on group by order having limit offset and or not null as distinct primary key foreign union all case when then else end in like between exists references default unique check constraint view trigger begin commit rollback returning with asc desc is')],
    ['t-t', kw('INTEGER INT TEXT VARCHAR BOOLEAN REAL FLOAT DATE TIMESTAMP BLOB SERIAL')], ['t-n', NUM], ['t-f', String.raw`\b[A-Za-z_]\w*(?=\s*\()`]
  ],
  css: [
    ['t-c', String.raw`\/\*[\s\S]*?(?:\*\/|$)`], ['t-s', C_LIKE_STR], ['t-m', String.raw`@[\w-]+`],
    ['t-n', String.raw`#[\da-fA-F]{3,8}\b|-?\b\d*\.?\d+(?:px|em|rem|vh|vw|vmin|vmax|%|s|ms|deg|fr|ch|ex|pt|cm|mm|in)?\b`],
    ['t-v', String.raw`!important|\bvar\b(?=\()`],
    ['t-a', String.raw`--[\w-]+|(?<![\w-])[a-z-]+(?=\s*:(?!:)\s*[^;{}]*[;}])`],
    ['t-t', String.raw`[.#][A-Za-z_][\w-]*`], ['t-f', String.raw`\b[a-z-]+(?=\()`], ['t-k', String.raw`::?[a-z-]+(?:\([^)\n]*\))?(?=[^;{}]*\{)`]
  ],
  yaml: [
    ['t-c', String.raw`#[^\n]*`], ['t-s', String.raw`"(?:\\.|[^"\\\n])*"|'[^'\n]*'`],
    ['t-a', String.raw`(?<=^[ \t]*(?:-[ \t]+)*)[\w.\/-]+(?=[ \t]*:(?:\s|$))`], ['t-v', kw('true false null yes no on off')], ['t-n', NUM], ['t-m', String.raw`^---$|[&*]\w+`]
  ],
  toml: [
    ['t-c', String.raw`#[^\n]*`], ['t-s', String.raw`"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'[^'\n]*'`], ['t-t', String.raw`^[ \t]*\[\[?[^\]\n]+\]\]?`],
    ['t-a', String.raw`^[ \t]*[\w.-]+(?=[ \t]*=)`], ['t-v', kw('true false')], ['t-n', NUM]
  ],
  diff: [
    ['t-add', String.raw`^\+[^\n]*`], ['t-del', String.raw`^-[^\n]*`], ['t-m', String.raw`^@@[^\n]*|^(?:diff|index)[^\n]*`]
  ],
  markdown: [
    ['t-k', String.raw`^#{1,6}[^\n]*`], ['t-c', String.raw`^>[^\n]*`], ['t-s', String.raw`\`[^\`\n]+\``], ['t-f', String.raw`^\s*(?:[-*+]|\d+\.)\s`]
  ]
};
LANGS.go = cLike('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var', 'true false nil iota string int int64 float64 bool byte error any fmt', [['t-s', String.raw`\`[^\`]*\``]]);
LANGS.rust = cLike('as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while', 'true false None Some Ok Err Vec String Option Result Box println', [['t-m', String.raw`#!?\[[^\]\n]*\]`]]);
LANGS.java = cLike('abstract assert break case catch class const continue default do else enum extends final finally for if implements import instanceof interface native new package private protected public return static super switch synchronized this throw throws try void volatile while record var', 'true false null String Integer System List Map', [['t-m', String.raw`@\w+`]]);
LANGS.kotlin = cLike('as break class continue do else for fun if in interface is null object override package private protected public return super this throw try typealias val var when while data sealed open abstract suspend', 'true false null println listOf mapOf', [['t-m', String.raw`@\w+`]]);
LANGS.swift = cLike('as break case class continue default defer do else enum extension fallthrough for func guard if import in init let nil private protocol public return self static struct subscript super switch throw try typealias var where while async await', 'true false nil print', [['t-m', String.raw`@\w+`]]);
LANGS.c = cLike('auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool', 'NULL true false size_t printf malloc free', [['t-m', String.raw`^[ \t]*#\s*\w+`]]);
LANGS.cpp = cLike('alignas auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while override final', 'std string vector map cout cin endl nullptr', [['t-m', String.raw`^[ \t]*#\s*\w+`]]);
LANGS.csharp = cLike('abstract as base bool break byte case catch char class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while async await record', 'true false null Console', [['t-m', String.raw`\[[A-Z]\w*\]`]]);
LANGS.php = cLike('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof interface isset list namespace new or print private protected public require require_once return static switch throw trait try unset use var while yield', 'true false null TRUE FALSE NULL', [['t-v', String.raw`\$[A-Za-z_]\w*`], ['t-c', String.raw`#[^\n]*`]]);
LANGS.ruby = cLike('alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield', 'puts print require attr_accessor', [['t-c', String.raw`#[^\n]*`], ['t-v', String.raw`[@$]{1,2}[A-Za-z_]\w*|:[A-Za-z_]\w*`]]);
LANGS.dart = cLike('abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield', 'print String int double bool List Map');
LANGS.lua = [['t-c', String.raw`--\[\[[\s\S]*?\]\]|--[^\n]*`], ['t-s', C_LIKE_STR], ['t-k', kw('and break do else elseif end for function goto if in local not or repeat return then until while')], ['t-v', kw('true false nil self print require')], ['t-n', NUM], ['t-f', String.raw`\b[A-Za-z_]\w*(?=\s*\()`]];

const ALIAS = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'javascript', tsx: 'javascript', typescript: 'javascript', node: 'javascript',
  py: 'python', python3: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', terminal: 'bash', fish: 'bash',
  yml: 'yaml', jsonc: 'json', json5: 'json', scss: 'css', less: 'css', sass: 'css', rs: 'rust', kt: 'kotlin', kts: 'kotlin', cs: 'csharp', 'c#': 'csharp',
  'c++': 'cpp', cc: 'cpp', hpp: 'cpp', h: 'c', rb: 'ruby', golang: 'go', md: 'markdown', patch: 'diff', mysql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql',
  htm: 'html', svg: 'html', xml: 'html', vue: 'html', svelte: 'html', xhtml: 'html', ini: 'toml', env: 'bash', dockerfile: 'bash'
};

const CASE_INSENSITIVE = new Set(['sql']);
const compiled = new Map();
function engine(name) {
  if (compiled.has(name)) return compiled.get(name);
  const rules = (LANGS[name] || []).filter(r => r[1]);
  let re = null;
  try { re = rules.length ? new RegExp(rules.map(r => `(${r[1]})`).join('|'), CASE_INSENSITIVE.has(name) ? 'gmi' : 'gm') : null; } catch (e) { console.warn(`[highlight] bad rule set for ${name}`, e); }
  const out = { re, classes: rules.map(r => r[0]) };
  compiled.set(name, out);
  return out;
}

function runRules(code, name) {
  const { re, classes } = engine(name);
  if (!re) return esc(code);
  let out = ''; let last = 0; let m;
  re.lastIndex = 0;
  while ((m = re.exec(code))) {
    if (!m[0]) { re.lastIndex++; continue; }
    if (m.index > last) out += esc(code.slice(last, m.index));
    let gi = 1; while (gi < m.length && m[gi] === undefined) gi++;
    out += `<span class="${classes[gi - 1]}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}

// HTML: tags, attributes, comments; the content of <script> and <style> is highlighted as JavaScript / CSS.
const HTML_RULES = [
  ['t-c', String.raw`<!--[\s\S]*?(?:-->|$)`], ['t-m', String.raw`<![A-Za-z][^>]*>|<\?[\s\S]*?\?>`],
  ['t-g', String.raw`<\/?[A-Za-z][\w:.-]*`], ['t-g', String.raw`\/?>`], ['t-s', String.raw`"[^"]*"|'[^']*'`],
  ['t-a', String.raw`[A-Za-z_:@#][\w:.@-]*(?=\s*=)`], ['t-n', String.raw`&[#\w]+;`]
];
LANGS.__tag = HTML_RULES;
function highlightHtml(code) {
  let out = ''; let pos = 0;
  const block = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>|$)/gi;
  let m;
  while ((m = block.exec(code))) {
    if (!m[0]) { block.lastIndex++; continue; }
    out += runRules(code.slice(pos, m.index), '__tag') + runRules(m[1], '__tag');
    out += runRules(m[3], m[2].toLowerCase() === 'script' ? 'javascript' : 'css');
    out += m[4] ? runRules(m[4], '__tag') : '';
    pos = m.index + m[0].length;
  }
  return out + runRules(code.slice(pos), '__tag');
}

export const normLang = (lang = '') => { const l = String(lang).toLowerCase().trim().replace(/^language-/, ''); return ALIAS[l] || l; };
export const canHighlight = (lang) => { const l = normLang(lang); return l === 'html' || !!LANGS[l]; };

/** highlight(code, 'js') → safe HTML. Unknown languages come back escaped and unstyled. */
export function highlight(code, lang = '') {
  const l = normLang(lang);
  try {
    if (l === 'html') return highlightHtml(code);
    if (LANGS[l] && !l.startsWith('__')) return runRules(code, l);
  } catch (e) { console.warn('[highlight]', e); }
  return esc(code);
}
