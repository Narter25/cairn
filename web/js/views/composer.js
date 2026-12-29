// The input: auto-growing textarea, attachments, inline model + effort picker, voice message / live voice, send / stop.
// onSend(payload) may return a promise: the text and files are cleared only when it resolves (a rejection keeps them).
import { h, icon, iconButton, openMenu, autosize, debounce, isTouch, store, toast } from '../ui.js';
import { register, t, getLang, onLang, fmtDuration } from '../i18n.js';
import { S, on, setting, quotaView, modelById, currentModelId, currentEffort } from '../state.js';
import { parseCommand } from '../commands.js';
import { runCommand } from '../timers.js';
import { createModelPicker } from './models.js';
import { createAttachments, installDropZone } from '../attachments.js';
import { startVoiceMessage, openLiveVoice } from '../voice.js';

register({
  en: {
    'composer.placeholder': 'Message {name}…', 'composer.attach': 'Attach', 'composer.files': 'Files', 'composer.photos': 'Photos and videos', 'composer.camera': 'Take a photo',
    'composer.mic': 'Voice message', 'composer.live': 'Voice conversation', 'composer.limit': '{model} is used up — resets in {time}.', 'composer.limit_now': '{model} is used up for now.',
    'composer.switch': 'Switch model', 'composer.no_asr': 'Voice input isn’t set up on this server'
  },
  ru: {
    'composer.placeholder': 'Сообщение для {name}…', 'composer.attach': 'Прикрепить', 'composer.files': 'Файлы', 'composer.photos': 'Фото и видео', 'composer.camera': 'Снять фото',
    'composer.mic': 'Голосовое сообщение', 'composer.live': 'Голосовой разговор', 'composer.limit': 'Лимит {model} исчерпан — обновится через {time}.', 'composer.limit_now': 'Лимит {model} пока исчерпан.',
    'composer.switch': 'Сменить модель', 'composer.no_asr': 'Голосовой ввод не настроен на сервере'
  }
});

const enterSends = () => { const v = setting('enterSends'); return v === 'on' || (v !== 'off' && !isTouch()); };

export function uploadBlocked(items,unfinished=false) {
  return !!unfinished || items.some(e=>e.status!=='done' || !e.parts?.length || e.parts.some(p=>!p.id));
}

export function createComposer({ chatId = null, getChat, onSend, onStop, isRunning, placeholder, autofocus = false, dropTarget } = {}) {
  // Chat IDs already identify their owner. A new chat used to share one draft across accounts.
  const draftKey = `cairn.draft.${chatId || `home.${S.user.id}`}`;
  let sel = null;                       // { model, effort } once the person picked something in this composer
  let reason = null;                    // external "can't send" text (setDisabled)
  let sending = false; let rec = null; let live = null;
  const offs = [];

  const chatNow = () => (sel ? { model: sel.model, effort: sel.effort } : (getChat?.() || null));
  const selection = () => { const c = chatNow(); const model = currentModelId(c); return { model, effort: currentEffort(model, c) }; };
  const picker = createModelPicker({ getChat: chatNow, onChange: (s) => { sel = s; paintAll(); } });
  const partsKey = draftKey+'.parts';
  const restored = store.get(partsKey,{});
  let unfinished = !!restored?.unfinished, submission = null;
  function persistParts() {
    if (!S.user) return;
    const items = att.items();
    const parts = items.filter(e=>e.status==='done').flatMap(e=>e.parts);
    const blocked = uploadBlocked(items,unfinished);
    if (parts.length || blocked) store.set(partsKey,{parts,unfinished:blocked});
    else store.del(partsKey);
  }
  const att = createAttachments({ getChatId: () => chatId, onChange: () => { persistParts(); paintAll(); } });

  const ta = h('textarea', { class: 'cmp-input', rows: 1, enterkeyhint: 'send', autocomplete: 'off' });
  const recHost = h('div', { class: 'cmp-rec' });
  const note = h('div', { class: 'cmp-note', hidden: true, role: 'status' });
  const attachBtn = iconButton('plus', { cls: 'cmp-btn', onclick: () => onAttach() });
  const micBtn = iconButton('mic', { cls: 'cmp-btn cmp-mic', onclick: () => startRec() });
  // The same focus target and hit area handle all three states, even if a transition is reversed.
  const action = h('button', { type: 'button', class: 'cmp-action', onclick() {
    if (action.dataset.mode === 'stop') return onStop?.();
    if (action.dataset.mode === 'send') return submit();
    startLive();
  } }, icon('waveform', { size: 21, cls: 'wave' }), icon('arrow-up', { size: 21, cls: 'arrow' }), icon('stop', { size: 21, cls: 'stop' }));
  const right = h('div', { class: 'cmp-right' }, micBtn, action);
  const card = h('div', { class: 'cmp-card' }, att.el, ta, recHost, h('div', { class: 'cmp-bar' }, attachBtn, picker.el, right));
  const el = h('div', { class: 'composer' }, card, note);
  const removeDropZone = installDropZone(dropTarget || el, att);

  // ───── state painting ─────
  const limit = () => { const { model } = selection(); const q = model ? quotaView(model) : null; return q?.blocked ? { model, q } : null; };
  const canSend = () => !!(ta.value.trim() || att.ids().length) && !uploadBlocked(att.items(),unfinished) && (!limit() || (!att.items().length && parseCommand(ta.value.trim()))) && !reason && !sending;
  function paintSend() {
    card.classList.toggle('compact', !ta.value && !att.items().length);
    const running = !!isRunning?.();
    const mode = running ? 'stop' : (ta.value.trim() || att.ids().length) ? 'send' : 'live';
    micBtn.disabled = running || sending || S.features.asr === false;
    action.disabled = mode === 'live' ? micBtn.disabled : mode === 'send' && !canSend();
    if (action.dataset.mode !== mode) action.dataset.mode = mode;
    const label = t(mode === 'stop' ? 'common.stop' : mode === 'send' ? 'common.send' : 'composer.live');
    action.title = mode === 'live' && S.features.asr === false ? t('composer.no_asr') : label;
    action.setAttribute('aria-label', label);
  }
  function paintNote() {
    const lim = limit();
    note.replaceChildren();
    if (unfinished || att.items().some(e=>e.status==='error')) {
      note.hidden = false;
      note.append(h('span',null,getLang()==='ru'?'Загрузка файла не завершена. Прикрепите его заново или удалите.':'An upload failed. Retry or remove it.'));
      if (unfinished) note.append(h('button',{type:'button',class:'link-btn',onclick:()=>{unfinished=false;persistParts();paintAll();}},getLang()==='ru'?'Убрать незавершённое':'Dismiss incomplete'));
      return;
    }
    if (lim) {
      const label = modelById(lim.model)?.label || lim.model;
      note.append(icon('clock', { size: 16 }), h('span', null, lim.q.resetsAt ? t('composer.limit', { model: label, time: fmtDuration(Math.max(0, lim.q.resetsAt - Date.now())) }) : t('composer.limit_now', { model: label })),
        h('button', { type: 'button', class: 'link-btn', onclick: () => picker.open() }, t('composer.switch')));
    } else if (reason) note.append(icon('info', { size: 16 }), h('span', null, reason));
    note.hidden = !note.childNodes.length;
  }
  const narrow = matchMedia('(max-width: 430px)');
  narrow.addListener(paintStatic);
  offs.push(() => narrow.removeListener(paintStatic));
  function paintStatic() {
    ta.placeholder = placeholder ?? t('composer.placeholder', { name: S.app.assistant || 'Cairn' });
    ta.setAttribute('aria-label', ta.placeholder);
    if (!placeholder && narrow.matches) ta.placeholder = getLang()==='ru' ? 'Сообщение…' : 'Message…';
    for (const [b, key] of [[attachBtn, 'composer.attach'], [micBtn, 'composer.mic']]) { b.title = t(key); b.setAttribute('aria-label', t(key)); }
    const noAsr = S.features.asr === false;
    if (noAsr) { micBtn.title = t('composer.no_asr'); }
  }
  function paintAll() { paintStatic(); paintNote(); paintSend(); picker.refresh(); }

  // ───── text, draft ─────
  const saveDraft = debounce(() => { if (!S.user) return; const v = ta.value; if (v.trim()) store.set(draftKey, v); else store.del(draftKey); }, 300);
  ta.value = store.get(draftKey, '') || '';
  if (Array.isArray(restored?.parts) && restored.parts.length) att.restore(restored.parts);
  function persistDraft() {
    if (!S.user) return;
    if (ta.value.trim()) store.set(draftKey,ta.value); else store.del(draftKey);
    persistParts();
  }
  for (const event of ['pagehide','cairn-pause']) {
    window.addEventListener(event,persistDraft);
    offs.push(()=>window.removeEventListener(event,persistDraft));
  }
  ta.addEventListener('input', () => { saveDraft(); paintSend(); });
  autosize(ta, Math.round(Math.min(360, Math.max(120, innerHeight * 0.4))));
  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod || (!e.shiftKey && !e.altKey && enterSends())) { e.preventDefault(); submit(); }
  });
  const setText = (v) => { ta.value = v || ''; saveDraft(); paintSend(); ta.fit?.(); };

  async function submit({ text, voice = false } = {}) {
    const value = (text ?? ta.value).trim();
    const ids = att.ids();
    if ((!value && !ids.length) || sending || isRunning?.() || uploadBlocked(att.items(),unfinished) || reason) return;
    if (!att.items().length) {
      const result = runCommand(value);
      if (result !== null) {
        if (result) toast(result, { ms: 4600 });
        if (text === undefined) { setText(''); saveDraft.cancel(); store.del(draftKey); }
        return;
      }
    }
    if (limit()) return;
    sending = true; ta.readOnly=true; attachBtn.disabled=true; paintSend();
    const { model, effort } = selection();
    try {
      const key=JSON.stringify([value,ids,model,effort,voice]);
      if (submission?.key!==key) submission={key,id:Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')};
      await onSend?.({ text:value,attachments:ids,model,effort,voice,requestId:submission.id });
      submission=null;
      if (text===undefined && ta.value.trim()===value) setText('');
      att.clear(); saveDraft.cancel(); persistDraft();
      if (!isTouch()) ta.focus({ preventScroll: true });
    } catch { /* the owner already told the person what went wrong; text and files stay */ }
    finally { sending=false; ta.readOnly=false; attachBtn.disabled=false; paintSend(); }
  }

  // ───── attach / voice ─────
  function onAttach() {
    if (!isTouch()) return att.pick('any');
    openMenu(attachBtn, [
      { label: t('composer.photos'), icon: 'image', onClick: () => att.pick('image') },
      { label: t('composer.camera'), icon: 'camera', onClick: () => att.pick('camera') },
      { label: t('composer.files'), icon: 'file', onClick: () => att.pick('any') }
    ]);
  }
  function startRec() {
    if (rec || S.features.asr === false) return;
    card.classList.add('recording');
    rec = startVoiceMessage({
      host: recHost,
      onText: (text, { auto } = {}) => {
        if (!text) return;
        if (auto) submit({ text, voice: true });
        else { setText(`${ta.value.replace(/\s*$/, ta.value ? ' ' : '')}${text}`); ta.focus(); }
      },
      onClose: () => { rec = null; card.classList.remove('recording'); paintSend(); }
    });
  }
  function startLive() {
    if (live || S.features.asr === false) return;
    const { model, effort } = selection();
    live = openLiveVoice({ chatId, model, effort, onClose: () => { live = null; } });
  }

  const offList = [on('quota', paintAll), on('models', paintAll), on('settings', paintAll), on('tick', paintNote), onLang(paintAll)];
  offs.push(...offList);
  paintAll();
  if (autofocus && !isTouch()) requestAnimationFrame(() => ta.focus({ preventScroll: true }));
  requestAnimationFrame(() => ta.fit?.());

  return {
    el, attachments: att, selection,
    focus: () => ta.focus({ preventScroll: true }), setText, getText: () => ta.value,
    setRunning: () => paintSend(),
    setDisabled(text) { reason = text || null; paintNote(); paintSend(); },
    refresh: paintAll,
    openModels: options => picker.open(options),
    destroy() {
      saveDraft.cancel(); persistDraft();
      try { rec?.cancel(); } catch { /* ignore */ }
      try { live?.close(); } catch { /* ignore */ }
      offs.forEach(f => f()); picker.destroy(); removeDropZone(); att.destroy(); el.remove();
    }
  };
}
