import {normPath} from '../../web/js/shared/protocol.js';

// Display names and URL paths have different constraints. Keep Unicode titles,
// remove directional controls and never turn user input into a directory.
export function topicName(title, fallback='document') {
  const clean=String(title || '').normalize('NFC')
    .replace(/\.(?:docx|xlsx|pptx|pdf|zip|html?)$/i,'')
    .replace(/[^\p{L}\p{N}_-]+/gu,'-').replace(/-+/g,'-');
  const name=[...clean].slice(0,60).join('').replace(/^[-_]+|[-_]+$/g,'');
  return name || fallback;
}

export function disposition(name, inline=false) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  const basic = name.replace(/[^A-Za-z0-9._ +()-]/g,'_');
  return `${inline?'inline':'attachment'}; filename="${basic}"; filename*=UTF-8''${encoded}`;
}

export const pagePath = name => /\.html?$/i.test(name);

// Only adjust an unambiguous NEW root page in a fully validated file batch.
// Leave existing files, nested projects, self references and explicit names alone.
export function nameNewPage(ops, text) {
  if (!ops.every(op=>op.type==='file' && op.path)) return;
  const pages=ops.filter(op=>pagePath(op.path));
  if (pages.length!==1) return;
  const page=pages[0];
  if (page.path.includes('/')) return;
  const named = /(?:^|[\s"“«'`(])([\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,80}\.html?)(?=$|[\s,;!?'`"”».:)])/iu.exec(text)?.[1];
  if (!named && !/^(?:index|page|main|file|untitled|test|app)\.html?$/i.test(page.path)) return;
  if (ops.some(op=>op.content.toLowerCase().includes(page.path.toLowerCase()))) return;
  const heading=/<title\b[^>]*>([^<>]{2,100})<\/title>/i.exec(page.content)?.[1];
  const subject=text.replace(/^(?:(?:please|a|an|the|build|make|create|write|html|сделай|создай|разработай|напиши|мне|пожалуйста|страницу|сайт|для|приложение)[,:\s-]+)+/iu,'').split(/[\n!?,;:]/)[0];
  const target=named || topicName(subject || heading,'website').toLowerCase()+'.html';
  if (normPath(target)===target && page.path!==target && !ops.some(op=>op.path.toLowerCase()===target.toLowerCase())) {
    const from=page.path;
    page.path=target;
    return {from,to:target,index:page.index};
  }
}
