// Chat view: message list, live replies over SSE (survives reloads and other tabs), message actions, editing,
// the project panel next to the conversation and the composer.
import { h, icon, iconButton, button, openMenu, openModal, confirmDialog, saveAs, toast, copyText, autosize, rafThrottle, isTouch, onBack } from '../ui.js';
import { register, t, getLang, onLang, fmtDate, fmtClock, fmtDuration, errorText } from '../i18n.js';
import { on, setting, setQuota, upsertChat, navigate, reportError, modelLabel, applyPayload, setBilling, takeProjectIntent } from '../state.js';
import { fileCard } from '../file-card.js';
import { api, urls, openRun } from '../api.js';
import { logo } from '../logo.js';
import { MarkdownView, replyToCopyText } from '../markdown.js';
import { liveDisplay } from '../shared/protocol.js';
import { createComposer } from './composer.js';
import { markerCard, createProjectPanel } from './project.js';
import { attachmentChips } from '../attachments.js';
import { openPlans } from './billing.js';
import { speak, speakingId } from '../voice.js';
import { getShell } from './shell.js';

register({
  en: {
    'chat.select': 'Select text', 'chat.select_all': 'Select all', 'chat.copy_failed': 'Use the system Copy action for the selected text.',
    'chat.project': 'Project', 'chat.edited': 'edited', 'chat.voice_msg': 'Voice message', 'chat.show_more': 'Show more', 'chat.show_less': 'Show less',
    'chat.read_aloud': 'Read aloud', 'chat.stop_reading': 'Stop reading', 'chat.regenerate': 'Regenerate', 'chat.info': 'Details', 'chat.save_resend': 'Save and resend',
    'chat.stopped': 'Stopped. You can continue the answer from here.', 'chat.cut_off': 'The answer was cut off.', 'chat.try_other': 'Try another model',
    'chat.thinking_s': 'Thinking… {n} s', 'chat.thought_for': 'Thought for {n} s', 'chat.reasoning': 'Reasoning', 'chat.jump': 'Scroll to the latest message',
    'chat.limit_toast': '{model} is used up for now. It resets in {time}.', 'chat.load_failed': 'Couldn’t load this chat',
    'chat.phase.queued': 'Waiting in the queue…', 'chat.phase.searching': 'Searching the web…', 'chat.phase.searching_q': 'Searching the web: {query}',
    'chat.phase.reading': 'Reading sources…', 'chat.phase.preparing': 'Preparing…', 'chat.phase.thinking': 'Thinking…', 'chat.phase.reasoning': 'Thinking…',
    'chat.phase.writing': 'Writing…', 'chat.phase.applying': 'Applying changes…', 'chat.phase.repairing': 'Fixing a failed edit…',
    'chat.info.model': 'Model', 'chat.info.effort': 'Reasoning effort', 'chat.info.search': 'Web search', 'chat.info.time': 'Time',
    'chat.info.duration': 'Duration', 'chat.info.tokens': 'Tokens', 'chat.info.sources': 'Sources', 'chat.info.reasoning': 'Reasoning text'
  },
  ru: {
    'chat.select': 'Выделить текст', 'chat.select_all': 'Выделить всё', 'chat.copy_failed': 'Скопируйте выделенный текст через системное меню.',
    'chat.project': 'Проект', 'chat.edited': 'изменено', 'chat.voice_msg': 'Голосовое сообщение', 'chat.show_more': 'Показать полностью', 'chat.show_less': 'Свернуть',
    'chat.read_aloud': 'Озвучить', 'chat.stop_reading': 'Остановить озвучивание', 'chat.regenerate': 'Повторить ответ', 'chat.info': 'Подробности', 'chat.save_resend': 'Сохранить и отправить',
    'chat.stopped': 'Остановлено. Можно продолжить ответ с этого места.', 'chat.cut_off': 'Ответ оборвался.', 'chat.try_other': 'Другая модель',
    'chat.thinking_s': 'Думаю… {n} с', 'chat.thought_for': 'Размышлял {n} с', 'chat.reasoning': 'Рассуждение', 'chat.jump': 'К последнему сообщению',
    'chat.limit_toast': 'Лимит {model} исчерпан. Обновится через {time}.', 'chat.load_failed': 'Не удалось загрузить чат',
    'chat.phase.queued': 'Запрос в очереди…', 'chat.phase.searching': 'Ищу в интернете…', 'chat.phase.searching_q': 'Ищу в интернете: {query}',
    'chat.phase.reading': 'Читаю источники…', 'chat.phase.preparing': 'Готовлюсь…', 'chat.phase.thinking': 'Думаю…', 'chat.phase.reasoning': 'Думаю…',
    'chat.phase.writing': 'Пишу…', 'chat.phase.applying': 'Применяю изменения…', 'chat.phase.repairing': 'Исправляю неудачную правку…',
    'chat.info.model': 'Модель', 'chat.info.effort': 'Глубина рассуждений', 'chat.info.search': 'Поиск в интернете', 'chat.info.time': 'Время',
    'chat.info.duration': 'Длительность', 'chat.info.tokens': 'Токены', 'chat.info.sources': 'Источники', 'chat.info.reasoning': 'Ход рассуждений'
  }
});

const tr=(ru,en)=>getLang()==='ru'?ru:en;
const PHASES = ['queued', 'searching', 'reading', 'preparing', 'thinking', 'reasoning', 'writing', 'applying', 'repairing'];
const phaseLabel = (phase, query) => phase==='testing' ? tr('Проверяю код…','Checking code…') : (phase === 'searching' && query ? t('chat.phase.searching_q', { query }) : t(`chat.phase.${PHASES.includes(phase) ? phase : 'thinking'}`));
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };
const stages=m=>[...(m.stages || []).map(x=>phaseLabel(x.phase)).filter((s,i,a)=>i===0||s!==a[i-1]),
  ...(m.checks || []).map(c=>`${c.ok===false?'×':c.ok?'✓':'–'} ${c.name} · ${c.kind} ${c.reason || ''}`)].join('\n');
const vmFromMsg = (m) => ({ route:m.route,status: m.status || 'done', text: m.text || '', phase: 'done', reasoning: stages(m), reasoningMs: m.reasoningMs || 0, sources: m.sources || [], error: m.error || null, truncated: !!m.truncated });
const sendBody = (p) => ({ requestId:p.requestId,text: p.text, attachments: p.attachments || [], model: p.model, effort: p.effort, voice: !!p.voice, tz: timeZone(), autoSearch: setting('autoSearch') !== false });

/** Explains why a message could not be sent (a spent model gets the reset time). */
function notifySendError(e) {
  if (e?.code === 'plan_required') {
    const { family, model } = e.extra || {};
    api.get('/api/billing').then(setBilling).catch(() => {});                      // the lock may be out of date: bring it in line with the server
    openPlans({ family, model: modelLabel(model) });
    return;
  }
  if (e?.code === 'limit') {
    const { model, resetsAt } = e.extra || {};
    toast(t('chat.limit_toast', { model: modelLabel(model), time: resetsAt ? fmtDuration(Math.max(0, resetsAt - Date.now())) : '…' }), { type: 'error', ms: 6500 });
    api.get('/api/models').then(applyPayload).catch(() => {});        // bring the local counters in line with the server
    return;
  }
  reportError(e);
}

/** Home → first message: creates the chat, sends, opens it. Rejects after telling the person, so the composer keeps the draft. */
export async function startNewChat(p = {}) {
  let created = null;
  try {
    const r = await api.post('/api/chats', { model: p.model, effort: p.effort });
    created = r.chat;
    const sent = await api.post(`/api/chats/${created.id}/messages`, sendBody(p));
    if (sent?.quota) setQuota(sent.quota);
  } catch (e) {
    if (created) {
      // A lost acknowledgement must never delete an accepted turn.
      const current=await api.get(`/api/chats/${created.id}`).catch(()=>null);
      if (current?.messages?.length) { navigate(`/c/${created.id}`); return; }
      if (current && !current.run && e.status>=400 && e.status<500) await api.del(`/api/chats/${created.id}`).catch(()=>{});
    }
    notifySendError(e);
    throw e;
  }
  navigate(`/c/${created.id}`);
}

export function mountChat(slot, chatId) {
  let branches=[],branch='main',revision=0,hasPage=false,projectSeq=0,undoing=false;
  async function undoChanges(msg) {
    if (undoing || run || sending || dirtyProject()) return;
    const {before,after}=msg.project;
    const fromBranch=branch;
    const ok=await confirmDialog({
      title:tr('Откатить изменения?','Undo these changes?'),
      text:before ? tr(`Вернуть проект к версии ${before}? Текущая версия останется в истории.`,`Restore version ${before}? The current version stays in history.`)
        : tr('В проекте снова не будет файлов. Эта версия останется в истории.','The project will be empty again. This version stays in history.'),
      confirm:tr('Откатить','Undo')});
    if (!ok || destroyed || branch!==fromBranch || undoing || run || sending || dirtyProject()) return;
    undoing=true;
    refreshChrome();
    try {
      const updated=await api.post(`/api/chats/${chatId}/project/restore`,{
        version:before,expected:after,branch:fromBranch,messageId:msg.id
      });
      if (destroyed || branch!==fromBranch) return;
      projectSeq++;
      setProject(updated);
      if (!updated.files.length) panel?.close();
      toast(tr('Изменения отменены. Версия сохранена в истории.','Undone. This version stays in history.'));
    } catch (e) {
      if (e.code==='project_changed') toast(tr('Проект уже изменился. Сравните версии в истории.','The project changed. Compare versions in History.'));
      else reportError(e);
      if (!destroyed) refreshProject();
    } finally { undoing=false; if (!destroyed) refreshChrome(); }
  }
  function dirtyProject() {
    if (!panel?.dirty()) return false;
    toast(tr('Сохраните изменения файла или отмените их в редакторе.','Save or discard the draft in the file editor first.'));
    return true;
  }
  let chat = null; let messages = []; let run = null; let panel = null; let projectCount = 0;
  let sending = false; let destroyed = false; let stick = true; let loadSeq = 0; let smoothUntil = 0;
  let wantPreview = takeProjectIntent(chatId);      // "Open" on the Artifacts screen: show the project preview as soon as the chat is loaded
  const views = new Map();               // message id → view
  const knownRuns = new Set();           // runs this view attached to (their account-stream events are not news)
  const offs = [];

  // ───── DOM ─────
  const root = h('section', { class: 'chat', dataset: { panel: 'closed' } });
  const col = h('div', { class: 'chat-col' });
  const scroller = h('div', { class: 'chat-scroll' }, col);
  const jump = h('button', { type: 'button', class: 'chat-jump glass', disabled: true, title: t('chat.jump'), 'aria-label': t('chat.jump'), onclick: () => scrollToBottom(true) }, icon('arrow-down', { size: 18 }));
  const composer = createComposer({ chatId, getChat: () => chat, onSend: send, onStop: stop, isRunning: () => !!run, autofocus: !isTouch(), dropTarget: root });
  root.append(h('div', { class: 'chat-main' }, scroller, h('div', { class: 'chat-foot' }, jump, composer.el)));
  slot.replaceChildren(root);
  composer.setDisabled(t('common.loading'));
  col.append(h('div', { class: 'chat-skel' }, h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })));

  const projLabel = h('span', { class: 'lbl' });
  const projBadge = h('span', { class: 'badge' });
  const branchBtn=button('',{variant:'sm',onclick:()=>openMenu(branchBtn,branches.map(b=>({
    label:`${b.label} · ${b.count}`,onClick:async()=>{
      if (run || sending || dirtyProject()) return;
      try {
        await api.post(`/api/chats/${chatId}/branches/${b.id}`);
        panel?.destroy(); panel=null; root.dataset.panel='closed'; await loadChat();
      } catch(e) { reportError(e); }
    }
  })))});
  const projBtn = h('button', { type: 'button', class: 'btn sm proj-btn', onclick: () => togglePanel() }, icon('layers', { size: 16 }), projLabel, projBadge);

  // ───── scrolling: follow the reply only while the reader is at the bottom ─────
  const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90;
  scroller.addEventListener('scroll', () => { if (performance.now() < smoothUntil) return; stick = nearBottom(); jump.disabled = stick; }, { passive: true });
  function scrollToBottom(smooth = false) {
    stick = true; jump.disabled = true;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) smooth = false;
    if (smooth) smoothUntil = performance.now() + 600;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }
  // Streaming replaces the last Markdown block. Preserve native selection handles until the reader lets go.
  let pressed = null;
  col.addEventListener('pointerdown', e => {
    // A native long press takes several frames to turn into a selection. Leave the text under the finger intact.
    if (e.isPrimary && e.button === 0) pressed = e.target.closest('.a-text, .think-body');
  });
  const selected = node => {
    if (pressed && node.contains(pressed)) return true;
    const selection = document.getSelection();
    return selection && !selection.isCollapsed && selection.containsNode(node, true);
  };
  const pending = new Set();
  const resume = () => {
    if (!pending.size) return;
    for (const render of pending) render();
  };
  const release = e => {
    if (!pressed || e.isPrimary === false) return;
    pressed = null;
    requestAnimationFrame(resume);
  };
  for (const type of ['pointerup', 'pointercancel', 'blur']) {
    window.addEventListener(type, release, type !== 'blur');
    offs.push(() => window.removeEventListener(type, release, type !== 'blur'));
  }
  document.addEventListener('selectionchange', resume);
  offs.push(() => document.removeEventListener('selectionchange', resume));
  const follow = () => { if (stick && !selected(col)) scroller.scrollTop = scroller.scrollHeight; };
  const ro = new ResizeObserver(follow);
  ro.observe(col);
  ro.observe(scroller);

  // ───── message views ─────
  const act = (name, title, onclick, cls = '') => iconButton(name, { title, size: 16, cls: `sm act ${cls}`.trim(), onclick });
  async function doCopy(btn, text) {
    if (!(await copyText(text))) return;
    btn.replaceChildren(icon('check', { size: 16 }));
    setTimeout(() => btn.replaceChildren(icon('copy', { size: 16 })), 1200);
  }
  const lastAssistantId = () => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant') return messages[i].id; return null; };

  // Separate from the editor: expose the unabridged message without opening the keyboard or changing the draft.
  let selectionDialog;
  function selectMessage(text) {
    const field = h('textarea', { class: 'select-message', readonly: true, inputmode: 'none', spellcheck: 'false',
      value: text, rows: 1, 'aria-label': t('chat.select') });
    const all = () => { field.focus({ preventScroll: true }); field.select(); };
    const copy = button(t('common.copy'), { variant: 'primary', icon: 'copy', async onclick() {
      const part = field.value.slice(field.selectionStart, field.selectionEnd);
      if (!part) return;
      if (await copyText(part)) { dialog.close(); toast(t('common.copied')); }
      else toast(t('chat.copy_failed'), { type: 'error' });
    } });
    const sync = () => { copy.disabled = field.selectionStart === field.selectionEnd; };
    for (const event of ['select', 'keyup', 'pointerup', 'selectionchange']) field.addEventListener(event, sync);
    document.addEventListener('selectionchange', sync);
    const dialog = openModal({ title: t('chat.select'), size: 'text-selection', content: field,
      footer: [button(t('chat.select_all'), { variant: 'ghost', onclick: all }), copy],
      onClose() { document.removeEventListener('selectionchange', sync); selectionDialog = null; }
    });
    selectionDialog = dialog;
    field.style.height = `${field.scrollHeight}px`;
    all();
    field.scrollTop = 0;
  }

  function userView(m) {
    const text = m.text || '';
    const long = text.length > 1400 || text.split('\n').length > 14;
    const textEl = h('div', { class: ['bubble-text', long && 'clamped'] }, text);
    const more = long ? h('button', { type: 'button', class: 'link-btn bubble-more', onclick: () => { const c = textEl.classList.toggle('clamped'); more.textContent = t(c ? 'chat.show_more' : 'chat.show_less'); } }, t('chat.show_more')) : null;
    const bubble = text || m.voice ? h('div', { class: 'bubble' }, m.voice && h('span', { class: 'voice-badge', title: t('chat.voice_msg') }, icon('mic', { size: 13 })), textEl, more) : null;
    const copyBtn = act('copy', t('common.copy'), () => doCopy(copyBtn, text));
    const selectBtn = text && act('select-text', t('chat.select'), () => selectMessage(text), 'select-action');
    const editBtn = act('pencil', t('common.edit'), () => startEdit(m, el));
    const el = h('article', { class: 'msg user', dataset: { id: m.id } },
      h('div', { class: 'msg-body' }, m.attachments?.length ? attachmentChips(m.attachments, { chatId }) : null, bubble),
      h('div', { class: 'msg-actions' }, m.edited && h('span', { class: 'edited' }, t('chat.edited')), text && copyBtn, selectBtn, editBtn));
    return { el, id: m.id, refreshChrome() { editBtn.disabled = !!run || sending; } };
  }

  function assistantView(first) {
    let msg = first; let vm = null; let userToggled = false; let timer = 0; let lastSources = null; let lastErr = null; let speakBtn = null;
    const statusText = h('span', { class: 'a-status-text' });
    const status = h('div', { class: 'a-status', hidden: true, role: 'status' }, logo({ size: 22, thinking: true }), statusText);
    const thinkLabel = h('span', { class: 'think-label' });
    const thinkText = document.createTextNode('');
    const thinkBody = h('div', { class: 'think-body' }, thinkText);
    const think = h('details', { class: 'a-think', hidden: true },
      h('summary', { onclick: () => { userToggled = true; } }, icon('bulb', { size: 15 }), thinkLabel, icon('chevron-down', { size: 14, cls: 'think-chev' })), thinkBody);
    const body = h('div', { class: 'a-text' });
    const md = new MarkdownView(body, { sources: [], marker: (mk) => {
      const change=msg.project?.changes?.find(c=>(c.to || c.path)===mk.path && c.op!=='delete');
      if (!mk.streaming && change && ['created','updated','edited'].includes(mk.kind)) {
        const path=mk.path;
        const file=urls.projectFile(chatId,path,{download:1,v:msg.project.after,branch});
        return fileCard({name:path,size:change.size,detail:mk.info,kind:'code',
          onOpen:()=>openPanel({path,tab:'code'}),download:()=>saveAs(file,path.split('/').pop())});
      }
      return markerCard({ ...mk, chatId });
    }});
    const exported=h('div',{class:'exported-files'});
    const revisionCard=h('div',{class:'revision-card',hidden:true});
    let revisionKey='', actionKey='', lastBody, lastStreaming, lastSourceList;
    function paintRevision() {
      const p=msg.project;
      const show=p?.changed && p.after===revision && vm.status==='done';
      revisionCard.hidden=!show;
      if (!show) return;
      const locked=!!(run || sending || undoing);
      const key=[p.after,locked,hasPage,projectCount,getLang()].join('|');
      if (key===revisionKey) return;
      revisionKey=key;
      const preview=tr('Предпросмотр','Preview');
      revisionCard.replaceChildren(
        h('span',{class:'rev-label'},icon('diff',{size:16}),tr('Изменения проекта','Project changes')+' · v'+p.after),
        h('div',{class:'rev-actions'},
          button(preview,{cls:'rev-preview',icon:hasPage?'eye':'code',disabled:!projectCount,onclick:()=>openPanel({tab:hasPage?'preview':'code'})}),
          button(tr('Откатить','Undo'),{cls:'rev-undo',icon:'undo',disabled:locked,onclick:()=>undoChanges(msg)})));
    }
    const delivery=h('small',{class:'route-notice',hidden:true});
    const sourcesEl = h('div', { class: 'a-sources', hidden: true });
    const errEl = h('div', { class: 'a-error', hidden: true });
    const actions = h('div', { class: 'msg-actions a-actions', hidden: true });
    const el = h('article', { class: 'msg assistant', dataset: { id: first.id, status: first.status } }, status, think, body, revisionCard, exported, delivery, sourcesEl, errEl, actions);

    function paintThink(thinking) {
      const ms = thinking ? Date.now() - (vm.startedAt || Date.now()) : (vm.reasoningMs || (vm.textStartedAt && vm.startedAt ? vm.textStartedAt - vm.startedAt : 0));
      const s = Math.max(1, Math.round(ms / 1000));
      thinkLabel.textContent=tr('Этапы работы','Work stages')+(ms?' · '+s+tr(' с',' s'):'');
    }
    function paintSources(list) {
      const items = (list || []).filter(s => /^https?:\/\//i.test(s.url || ''));
      const key = items.map(s => `${s.n}|${s.url}`).join(',');
      if (key === lastSources) return;
      lastSources = key;
      sourcesEl.hidden = !items.length;
      sourcesEl.replaceChildren(...items.map(s => h('a', { class: 'src-chip', href: s.url, target: '_blank', rel: 'noopener noreferrer', title:[s.title || s.url,s.access,s.excerpt].filter(Boolean).join('\n') },
        h('span', { class: 'n' }, s.n), h('span', { class: 'd' }, s.domain || s.url))));
    }
    function paintError() {
      const err = vm.error; const stopped = vm.status === 'stopped';
      const cut = !!vm.truncated || err?.code === 'interrupted' || err?.code === 'truncated';
      const isLast = msg.id === lastAssistantId();
      const key = [vm.status, err?.code, err?.message, cut, isLast, vm.text ? 1 : 0].join('|');
      if (key === lastErr) return;
      lastErr = key;
      errEl.replaceChildren();
      if (!err && !stopped && !cut) { errEl.hidden = true; return; }
      errEl.hidden = false; errEl.classList.toggle('soft', !err);
      const code = err?.code;
      const btns = [];
      if (isLast && (cut || stopped)) btns.push(button(t('common.continue'), { variant: 'sm', icon: 'play', onclick: () => doContinue() }));
      if (isLast && err && !cut && code !== 'limit' && code !== 'not_configured') btns.push(button(t('common.retry'), { variant: 'sm', icon: 'refresh', onclick: () => regenerate() }));
      if (isLast && (code === 'engines_busy' || code === 'not_configured' || code === 'limit')) btns.push(button(t('chat.try_other'), { variant: 'sm', onclick: () => composer.openModels() }));
      errEl.append(...[icon(err ? 'alert' : 'info', { size: 16 }), h('span', { class: 'a-error-text' }, err ? errorText({ code, message: err.message }) : t(stopped ? 'chat.stopped' : 'chat.cut_off')),
        btns.length ? h('div', { class: 'a-error-actions' }, btns) : null].filter(Boolean));
    }
    function paintActions() {
      const isLast = msg.id === lastAssistantId();
      const hasText = !!(msg.text || '').trim();
      const speaking = speakingId() === msg.id;
      const key=[isLast,hasText,speaking,isLast && !!(run || sending),getLang()].join('|');
      if (actionKey===key) return;
      actionKey=key;
      const copyBtn = act('copy', t('common.copy'), () => doCopy(copyBtn, replyToCopyText(msg.text)));
      speakBtn = act(speaking ? 'stop' : 'volume', t(speaking ? 'chat.stop_reading' : 'chat.read_aloud'), () => speak({ id: msg.id, text: msg.text }), speaking ? 'active' : '');
      const exportBtn=act('download',tr('Сохранить документ','Save document'),async()=>{
        try {
          const {formats}=await api.get('/api/capabilities');
          if (!formats.length) return toast(tr('Нет модулей экспорта на сервере','No document renderers installed'));
          const choices=[];
          for (const format of formats) {
            const sources=messages.flatMap(m=>m.attachments || []).filter(a=>a.name?.toLowerCase().endsWith('.'+format));
            for (const file of [null,...sources.slice(-3)]) choices.push({
              label:file ? '+ '+file.name : format.toUpperCase(),
              onClick:async()=>{
                if (exportBtn.disabled) return;
                const origin=branch;
                exportBtn.disabled=true;
                try {
                  const create=()=>api.post('/api/documents',{format,chatId,title:chat?.title,
                    delivery:'link',body:replyToCopyText(msg.text),fileId:file?.id});
                  let documentFile=await create();
                  if (destroyed || branch!==origin || !el.isConnected) return;
                  let busy=false;
                  async function download() {
                    if (busy) return;
                    busy=true;
                    try {
                      if (Date.now()>=documentFile.expires) documentFile=await create();
                      if (!destroyed && origin===branch && el.isConnected) saveAs(documentFile.url,documentFile.name);
                    } catch(e) { reportError(e); } finally { busy=false; }
                  }
                  const card=fileCard({...documentFile,download});
                  card.dataset.format=format;
                  const previous=exported.querySelector('[data-format="'+format+'"]');
                  if (previous) previous.replaceWith(card); else exported.append(card);
                  await download();
                } catch(e) { reportError(e); }
                finally { exportBtn.disabled=false; }
              }
            });
          }
          openMenu(exportBtn,choices);
        } catch(e) { reportError(e); }
      });
      actions.replaceChildren(...[hasText && exportBtn,hasText && copyBtn, hasText && speakBtn, isLast && !run && !sending && act('refresh', t('chat.regenerate'), () => regenerate()), act('info', t('chat.info'), () => showInfo(msg))].filter(Boolean));
    }
    function renderBody() {
      if (selected(body) || selected(thinkBody)) { pending.add(renderBody); return; }
      pending.delete(renderBody);
      const running = vm.status === 'running';
      if (vm.reasoning) {
        const thinking = running && !vm.text;
        const atEnd = thinkBody.scrollHeight - thinkBody.scrollTop - thinkBody.clientHeight < 30;
        think.hidden = false;
        if (thinkText.data !== vm.reasoning) thinkText.data = vm.reasoning;
        if (!userToggled) think.open = thinking;
        if (thinking && atEnd) thinkBody.scrollTop = thinkBody.scrollHeight;
        paintThink(thinking);
        if (thinking && !timer) timer = setInterval(() => paintThink(true), 1000);
        else if (!thinking && timer) { clearInterval(timer); timer = 0; }
      } else { think.hidden = true; if (timer) { clearInterval(timer); timer = 0; } }
      // Stream phases can change while the visible text stays the same, especially
      // when a long file batch is being buffered. Do not parse it again.
      if (lastBody!==vm.text || lastStreaming!==running || lastSourceList!==vm.sources) {
        lastBody=vm.text; lastStreaming=running; lastSourceList=vm.sources;
        md.setOptions({ sources: vm.sources || [] });
        md.set(vm.text || '', { streaming: running });
      }
    }
    function update(next) {
      vm = next;
      const running = vm.status === 'running';
      el.dataset.status = vm.status;
      const showStatus = running && (vm.phase !== 'writing' || !vm.text);
      status.hidden = !showStatus;
      if (showStatus) statusText.textContent = phaseLabel(vm.phase, vm.query);
      renderBody();
      const route=vm.route;
      const labels=[];
      if (route?.fallback || route?.reduced || route?.capped)
        labels.push([route.fallback?tr('Резервный маршрут','Backup route'):route.reduced?tr('Сниженная глубина','Reduced effort'):tr('Лимит ответа','Output limit'),route.maxTokens].filter(Boolean).join(' · '));
      for (const c of route?.budget?.coverage || []) if (c.textFiles)
        labels.push(`${c.name} · ${tr('в индексе','indexed')} ${c.textFiles} · ${tr('передано файлов','files supplied')} ${c.supplied.length} · ${tr('пропущено','skipped')} ${c.skipped}`);
      delivery.hidden=!labels.length;
      delivery.textContent=labels.join(' · ');
      paintSources(vm.sources);
      paintError();
      paintRevision();
      actions.hidden = running;
      if (!running) paintActions();
    }
    function paintSpeak(id) {
      if (!speakBtn || vm?.status === 'running') return;
      const speaking = id === msg.id;
      speakBtn.classList.toggle('active', speaking);
      speakBtn.replaceChildren(icon(speaking ? 'stop' : 'volume', { size: 16 }));
      const label = t(speaking ? 'chat.stop_reading' : 'chat.read_aloud');
      speakBtn.title = label; speakBtn.setAttribute('aria-label', label);
    }
    update(vmFromMsg(msg));
    return {
      el, id: first.id, update, paintSpeak, setMsg(m) { msg = m; },
      refreshChrome() { if (!vm) return; paintRevision(); paintError(); if (vm.status !== 'running') paintActions(); },
      destroy() { pending.delete(renderBody); if (timer) clearInterval(timer); }
    };
  }

  function makeView(m) { const v = m.role === 'user' ? userView(m) : assistantView(m); views.set(m.id, v); return v; }
  const refreshChrome = () => { for (const v of views.values()) v.refreshChrome?.(); };
  function addMessage(m) {
    messages.push(m);
    const el = makeView(m).el;
    el.classList.add('arriving');
    col.append(el);
    refreshChrome();
  }
  function renderAll() {
    for (const v of views.values()) v.destroy?.();
    views.clear();
    col.replaceChildren(...messages.map((m, i) => { const v = makeView(m); if (i < messages.length - 6) v.el.classList.add('cv'); return v.el; }));
    refreshChrome();
  }
  function replaceView(oldId, m) {
    const old = views.get(oldId);
    const v = makeView(m);
    if (old) { old.el.replaceWith(v.el); old.destroy?.(); if (oldId !== m.id) views.delete(oldId); } else col.append(v.el);
    refreshChrome();
  }

  // ───── live run ─────
  // The server retains the full batch. Once its opening line is complete, the
  // visible prefix stays fixed until a snapshot, a repair pass or the final reply.
  function displayed(r) {
    if (r.masked != null) return r.masked;
    const shown=liveDisplay(r.base,r.raw,{projectMode:r.projectMode});
    if (r.projectMode && shown.length < r.base.length+r.raw.length) {
      r.masked=shown;
      r.raw='';
    }
    return shown;
  }
  const vmFromRun = () => ({
    route:run.route,status: 'running', text: displayed(run), phase: run.phase, query: run.query, reasoning: run.reasoning,
    reasoningMs: run.reasoningMs, startedAt: run.startedAt, textStartedAt: run.textStartedAt, sources: run.sources
  });
  const paint = rafThrottle(() => { if (!run) return; views.get(run.msgId)?.update(vmFromRun()); follow(); });
  function detachRun() { if (run) { run.handle?.close(); paint.cancel(); run = null; } }

  function attachRun(runId, msgId) {
    detachRun();
    knownRuns.add(runId);
    const r = run = { id: runId, msgId, base: '', raw: '', reasoning: '', reasoningMs: 0, sources: [], query: '', phase: 'queued', projectMode: false, startedAt: Date.now(), textStartedAt: 0, handle: null };
    composer.setRunning(true); panel?.setRunning(true); refreshChrome();
    const live = (fn) => (d) => { if (run === r) { fn(d || {}); paint(); } };
    r.handle = openRun(runId, {
      snapshot: live((d) => {
        Object.assign(r, { masked:null, msgId: d.msgId || r.msgId, base: d.base || '', raw: d.raw || '', reasoning: stages(d),route:d.route, reasoningMs: d.reasoningMs || 0, sources: d.sources || [], query: d.query || '', projectMode: !!d.projectMode, startedAt: d.startedAt || r.startedAt });
        if (d.phase) r.phase = d.phase;
        if (r.raw && !r.textStartedAt) r.textStartedAt = Date.now();
      }),
      plan: live((d) => { r.projectMode = !!d.projectMode; }),
      phase: live((d) => { r.phase=d.phase; r.reasoning=[r.reasoning,phaseLabel(d.phase)].filter(Boolean).join('\n'); }),
      route:live(d=>{r.route=d;}),
      status: live((d) => { if (d.query) r.query = d.query; if (d.phase) r.phase = d.phase; }),
      sources: live((d) => { r.sources = d.items || []; if (d.query) r.query = d.query; }),
      text: d => {
        if (run!==r || r.masked!=null || !d?.d) return;
        r.textStartedAt ||= Date.now();
        r.raw += d.d;
        paint();
      },
      pass: live((d) => { r.masked=null; r.base = d.base || ''; r.raw = ''; }),
      done: (d) => finish(r, d),
      gone: () => { if (run === r) { run = null; loadChat(); } }
    });
  }

  function finish(r, d) {
    if (run !== r) return;
    run = null; paint.cancel();
    const m = d.message;
    if (d.quota) setQuota(d.quota);
    if (d.chat) { chat = { ...chat, ...d.chat }; upsertChat(d.chat); }
    const i = messages.findIndex(x => x.id === m.id);
    if (i >= 0) messages[i] = m; else messages.push(m);
    const v = views.get(m.id);
    if (v) { v.setMsg(m); v.update(vmFromMsg(m)); } else col.append(makeView(m).el);
    composer.setRunning(false); panel?.setRunning(false);
    refreshChrome(); follow(); composer.refresh();
    if (m.project?.changed) refreshProject({ autoOpen: true });
    if (!isTouch() && !selected(col) && !document.querySelector('.modal-backdrop, .mp-layer')) composer.focus();
  }

  // ───── loading ─────
  async function loadChat() {
    const seq = ++loadSeq;
    try {
      const r = await api.get(`/api/chats/${chatId}`);
      if (destroyed || seq !== loadSeq) return;
      chat=r.chat; branch=r.branch || 'main'; branches=r.branches || []; messages=r.messages || [];
      detachRun();
      renderAll(); scrollToBottom(false);
      upsertChat(r.chat);
      projectSeq++;
      setProject(r.project);
      if (wantPreview) { wantPreview = false; if (projectCount) openPanel({ tab: 'preview' }); }
      if (r.run?.id) attachRun(r.run.id, [...messages].reverse().find(m => m.role === 'assistant')?.id);
      composer.setRunning(!!run); panel?.setRunning(!!run);
      composer.setDisabled(null);
    } catch (e) {
      if (destroyed || seq !== loadSeq) return;
      if (e.status === 404) { toast(errorText(e), { type: 'error' }); navigate('/', { replace: true }); return; }
      col.replaceChildren(h('div', { class: 'chat-error' }, icon('alert', { size: 22 }), h('p', null, t('chat.load_failed'), ' — ', errorText(e)), button(t('common.retry'), { variant: 'primary', onclick: () => loadChat() })));
    }
  }

  // ───── project panel ─────
  function ensurePanel() {
    if (panel) return panel;
    panel = createProjectPanel({ chatId, onClose: () => { root.dataset.panel = 'closed'; syncTopbar(); } });
    panel.el.classList.add('chat-panel');
    root.append(panel.el);
    panel.setRunning(!!run);
    return panel;
  }
  function openPanel(opts = {}) { ensurePanel().open(opts); root.dataset.panel = 'open'; syncTopbar(); }
  // Android Back closes the panel while it covers the chat (below 1100 px it is a sheet, see chat.css); beside the chat it is not a layer
  offs.push(onBack(() => {
    if (!panel?.isOpen() || matchMedia('(min-width: 1100px)').matches) return false;
    panel.close();
    return true;
  }, 60));
  function togglePanel() {
    if (panel?.isOpen()) { panel.close(); root.dataset.panel = 'closed'; syncTopbar(); } else openPanel({});
  }
  function setProject(p) {
    projectCount = p?.files?.length || 0;
    revision=p?.version || 0;
    hasPage=!!p?.files?.some(f=>/\.html?$/i.test(f.path));
    refreshChrome();
    if (projectCount) ensurePanel().update(p);
    else panel?.update({ version: p?.version || 0, files: [] });
    syncTopbar();
  }
  async function refreshProject({ autoOpen = false } = {}) {
    const seq=++projectSeq,origin=branch;
    try {
      const p = await api.get(`/api/chats/${chatId}/project`);
      if (destroyed || seq!==projectSeq || origin!==branch) return;
      const fresh = !panel;
      setProject(p);
      if (autoOpen && fresh && projectCount && matchMedia('(min-width: 1100px)').matches) openPanel({ tab: 'preview' });
    } catch { /* the panel loads its own data when it is opened */ }
  }
  function syncTopbar() {
    const shell = getShell();
    if (!shell) return;
    const open = !!panel?.isOpen();
    projLabel.textContent = t('chat.project'); projBadge.textContent = String(projectCount);
    projBtn.classList.toggle('active', open); projBtn.setAttribute('aria-pressed', String(open)); projBtn.title = t('chat.project');
    branchBtn.textContent=tr('Ветки','Branches')+' '+(branches.length+1);
    branchBtn.disabled=!!run;
    shell.setTopbar({title:null,actions:[branches.length?branchBtn:null,projectCount>0 || panel ? projBtn : null].filter(Boolean),chatId});
  }

  // ───── sending, stopping, editing ─────
  function sendError(e) {
    if (e?.code === 'busy') { toast(errorText(e), { type: 'error' }); loadChat(); return; }
    notifySendError(e);
  }
  async function send(p) {
    if (dirtyProject()) throw new Error('Pending file edits');
    sending = true; refreshChrome();
    try {
      const r = await api.post(`/api/chats/${chatId}/messages`,{...sendBody(p),branch});
      if (destroyed) return;
      if (r.replay) { await loadChat(); return; }
      addMessage(r.userMessage); addMessage(r.assistant);
      if (r.quota) setQuota(r.quota);
      if (r.chat) { chat = { ...chat, ...r.chat }; upsertChat(r.chat); }
      if (r.branches) { branch=r.branch || 'main'; branches=r.branches; syncTopbar(); if (branches.length) refreshProject(); }
      attachRun(r.runId, r.assistant.id);
      scrollToBottom(false);
    } catch (e) { sendError(e); throw e; }
    finally { sending = false; refreshChrome(); }
  }
  async function stop() {
    if (!run) return;
    try { await api.post(`/api/runs/${run.id}/stop`); } catch (e) { reportError(e); }
  }
  async function regenerate() {
    if (dirtyProject()) return;
    if (run || sending) return;
    sending = true;
    try {
      const { model, effort } = composer.selection();
      const r = await api.post(`/api/chats/${chatId}/regenerate`, { model,effort,branch });
      const idx = messages.map(m => m.role).lastIndexOf('assistant');
      const oldId = messages[idx]?.id;
      if (idx >= 0) messages[idx] = r.assistant; else messages.push(r.assistant);
      replaceView(oldId, r.assistant);
      if (r.chat) { chat = { ...chat, ...r.chat }; upsertChat(r.chat); }
      if (r.branches) { branch=r.branch || 'main'; branches=r.branches; syncTopbar(); if (branches.length) refreshProject(); }
      attachRun(r.runId, r.assistant.id);
      scrollToBottom(false);
    } catch (e) { sendError(e); }
    finally { sending = false; refreshChrome(); }
  }
  async function doContinue() {
    if (run || sending) return;
    sending = true;
    try {
      const r = await api.post(`/api/chats/${chatId}/continue`);
      const idx = messages.findIndex(m => m.id === r.assistant.id);
      if (idx >= 0) messages[idx] = r.assistant;
      const v = views.get(r.assistant.id);
      if (v) { v.setMsg(r.assistant); v.update(vmFromMsg(r.assistant)); }
      if (r.branches) { branch=r.branch || 'main'; branches=r.branches; syncTopbar(); if (branches.length) refreshProject(); }
      attachRun(r.runId, r.assistant.id);
      scrollToBottom(false);
    } catch (e) { sendError(e); }
    finally { sending = false; refreshChrome(); }
  }
  function startEdit(m, art) {
    if (run || sending || art.classList.contains('editing')) return;
    const ta = h('textarea', { class: 'textarea edit-ta', rows: 3, value: m.text || '', 'aria-label': t('common.edit') });
    autosize(ta, 320);
    const close = () => { editor.remove(); art.classList.remove('editing'); };
    const save = async () => {
      const text = ta.value.trim();
      if (!text && !m.attachments?.length) return;
      if (text === (m.text || '')) { close(); return; }
      saveBtn.disabled = true;
      try { await editMessage(m, text); } finally { saveBtn.disabled = false; }
    };
    const saveBtn = button(t('chat.save_resend'), { variant: 'primary sm', onclick: save });
    const editor = h('div', { class: 'editor' }, ta, h('div', { class: 'editor-actions' }, button(t('common.cancel'), { variant: 'ghost sm', onclick: close }), saveBtn));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
    });
    art.classList.add('editing');
    art.querySelector('.msg-body').append(editor);
    ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  async function editMessage(m, text) {
    if (dirtyProject()) return;
    sending = true;
    try {
      const { model, effort } = composer.selection();
      const r = await api.post(`/api/chats/${chatId}/messages/${m.id}/edit`, { branch,text, attachments: (m.attachments || []).map(a => a.id), model, effort });
      const i = messages.findIndex(x => x.id === m.id);
      messages = [...messages.slice(0, Math.max(0, i)), r.userMessage, r.assistant];
      renderAll(); scrollToBottom(false);
      if (r.quota) setQuota(r.quota);
      if (r.chat) { chat = { ...chat, ...r.chat }; upsertChat(r.chat); }
      if (r.branches) { branch=r.branch || 'main'; branches=r.branches; syncTopbar(); if (branches.length) refreshProject(); }
      attachRun(r.runId, r.assistant.id);
      refreshProject();                              // the project was rolled back to the state before this message
    } catch (e) { sendError(e); }
    finally { sending = false; refreshChrome(); }
  }

  function showInfo(m) {
    const rows = [];
    const add = (k, v) => { if (v != null && v !== '') rows.push(h('div', { class: 'info-row' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v))); };
    add(t('chat.info.model'), m.model ? modelLabel(m.model) : '');
    add(t('chat.info.effort'), m.effort ? t(`models.effort.${m.effort}`) : '');
    add(t('chat.info.search'), m.search ? [m.search.mode, m.search.reason].filter(Boolean).join(' — ') : '');
    add(t('chat.info.time'), m.at ? `${fmtDate(m.at)} ${fmtClock(m.at)}` : '');
    add(t('chat.info.duration'), m.ms ? fmtDuration(m.ms) : '');
    if (m.usage) add(t('chat.info.tokens'), Object.entries(m.usage).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k} ${v}`).join(' · '));
    for (const c of m.route?.budget?.coverage || []) add(c.name+' · '+c.method,`${c.excerpts}/${c.indexed} · ${c.supplied.join(', ')}`);
    for (const s of m.sources||[]) add('['+s.n+'] '+s.domain,s.excerpt);
    for (const test of m.checks || []) add(test.name+' · '+test.kind,test.output || test.reason || (test.ok?'✓':'×'));
    if (m.sources?.length) add(t('chat.info.sources'), String(m.sources.length));
    openModal({
      title: t('chat.info'), size: 'narrow',
      content: h('div', { class: 'info' }, rows, stages(m) ? h('details', { class: 'info-think' }, h('summary', null, tr('Этапы работы','Work stages')), h('pre', null, stages(m))) : null)
    });
  }

  // ───── wiring ─────
  offs.push(
    on('project:open', ({ chatId: cid, path, tab } = {}) => { if (cid === chatId) openPanel({ path, tab }); }),
    on('project:changed', ({ chatId: cid } = {}) => { if (cid === chatId) refreshProject(); }),
    on('chat:reload', ({ chatId: cid } = {}) => { if (cid === chatId) loadChat(); }),
    on('composer:fill', ({ text, chatId: cid } = {}) => { if (cid && cid !== chatId) return; composer.setText(text ?? ''); composer.focus(); }),
    on('voice:speaking', ({ id } = {}) => views.forEach(v => v.paintSpeak?.(id))),
    on('run', ({ chatId: cid, runId, status } = {}) => {            // a run started or finished somewhere else (another tab, device, live voice)
      if (cid !== chatId || sending || destroyed || knownRuns.has(runId)) return;
      if (status === 'started' || status === 'finished') loadChat();
    }),
    onLang(() => { renderAll(); if (run) paint(); composer.refresh(); syncTopbar(); jump.title = t('chat.jump'); }));

  syncTopbar();
  loadChat();

  return {
    openModels: composer.openModels,
    destroy() {
      destroyed = true; detachRun(); ro.disconnect(); selectionDialog?.close();
      offs.forEach(f => f());
      for (const v of views.values()) v.destroy?.();
      composer.destroy(); panel?.destroy(); root.remove();
    }
  };
}
