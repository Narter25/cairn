// One visual language for uploads, generated documents and committed code.
import { h, icon, iconButton, registerIcons, fileIcon } from './ui.js';
import { t, fmtBytes } from './i18n.js';

registerIcons({
  'format-web':'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18"/>',
  'format-page':'<path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 15h8M8 18h4"/>',
  'format-pdf':'<path d="M4 3h12l4 4v14H4zM15 3v5h5M7 17c5-3 6-10 4-9-2 2 3 10 6 8 0-3-10-1-10 1Z"/>',
  'format-table':'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 9v11M15 9v11"/>',
  'format-slide':'<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4M8 21h8M7 13v-2m5 2V8m5 5V6"/>',
  'format-archive':'<path d="M4 3h16v18H4zM10 3v3h4v3h-4v3h4v3h-4v3h4v-3"/>'
});
const groups = {
  web:['html','htm'], page:['doc','docx','odt','rtf'], pdf:['pdf'],
  table:['xls','xlsx','csv','tsv','ods'], slide:['ppt','pptx','odp'],
  archive:['zip','tar','gz','7z','rar'], code:['js','ts','jsx','tsx','py','java','kt','css','json','sh','xml','sql','go','rs','svg']
};
export function fileStyle(name='',kind='') {
  const ext=/\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toLowerCase() || '';
  const type=Object.keys(groups).find(k=>groups[k].includes(ext)) || (kind==='code'?'code':'other');
  const glyph=type==='other'?fileIcon(kind,name):type==='code'?'code':'format-'+type;
  return {type,glyph,label:ext.toUpperCase()};
}
export function fileBadge(name,kind) {
  const {type,glyph}=fileStyle(name,kind);
  return h('span',{class:'file-badge fmt-'+type,'aria-hidden':'true'},icon(glyph,{size:23,stroke:1.65}));
}
export function fileCard({name,size,kind,detail,onOpen,download,cls=''}) {
  const {label}=fileStyle(name,kind);
  const meta=[label,Number.isFinite(size) && fmtBytes(size),detail].filter(Boolean).join(' · ');
  const action=t('common.download')+' · '+name;
  return h('div',{class:['file-card',cls]},
    h('button',{type:'button',class:'file-body',title:name,onclick:onOpen || download},
      fileBadge(name,kind),
      h('span',{class:'file-name'},h('b',{dir:'auto'},name),h('small',null,meta))),
    download && iconButton('download',{cls:'file-download',title:action,size:19,onclick:download}));
}
