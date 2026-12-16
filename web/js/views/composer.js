// The input: auto-growing textarea, attachments, inline model + effort picker, voice message / live voice, send / stop.
// onSend(payload) may return a promise: the text and files are cleared only when it resolves (a rejection keeps them).
import { h, icon, iconButton, openMenu, autosize, debounce, isTouch, store, toast } from '../ui.js';
import { register, t, onLang, fmtDuration } from '../i18n.js';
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
  const att = createAttachments({ getChatId: () => chatId, onChange: () => paintSend() });

  const ta = h('textarea', { class: 'cmp-input', rows: 1, enterkeyhint: 'send', autocomplete: 'off' });
  autosize(ta, Math.round(Math.min(360, Math.max(120, innerHeight * 0.4))));
  const recHost = h('div', { class: 'cmp-rec' });
  const note = h('div', { class: 'cmp-note', hidden: true, role: 'status' });
  const attachBtn = iconButton('plus', { cls: 'cmp-btn', onclick: () => onAttach() });
  const micBtn = iconButton('mic', { cls: 'cmp-btn cmp-mic', onclick: () => startRec() });
  const liveBtn = iconButton('waveform', { cls: 'cmp-btn cmp-live', onclick: () => startLive() });
  const sendBtn = h('button', { type: 'button', class: 'cmp-send', tabindex: '-1', 'aria-hidden': 'true', onclick: () => (isRunning?.() ? onStop?.() : submit()) });
  // The send action takes the place of live voice, leaving enough room for the model picker.
  const right = h('div', { class: 'cmp-right', dataset: { send: 'off' } }, h('div', { class: 'cmp-voice' }, micBtn, liveBtn), sendBtn);
  const card = h('div', { class: 'cmp-card' }, att.el, ta, recHost, h('div', { class: 'cmp-bar' }, attachBtn, picker.el, right));
  const el = h('div', { class: 'composer' }, card, note);
  const removeDropZone = installDropZone(dropTarget || el, att);

  // ───── state painting ─────
  const limit = () => { const { model } = selection(); const q = model ? quotaView(model) : null; return q?.blocked ? { model, q } : null; };
  const canSend = () => !!(ta.value.trim() || att.ids().length) && !att.busy() && (!limit() || (!att.items().length && parseCommand(ta.value.trim()))) && !reason && !sending;
  function paintSend() {
    const running = !!isRunning?.();
    const show = running || !!(ta.value.trim() || att.ids().length);
    right.dataset.send = show ? 'on' : 'off';
    liveBtn.hidden = show;
    sendBtn.tabIndex = show ? 0 : -1; sendBtn.setAttribute('aria-hidden', String(!show));
    const mode = running ? 'stop' : 'send';
    if (sendBtn.dataset.mode !== mode) {
      sendBtn.dataset.mode = mode;
      sendBtn.classList.toggle('running', running);
      sendBtn.replaceChildren(icon(running ? 'stop' : 'arrow-up', { size: 21 }));
      const label = t(running ? 'common.stop' : 'common.send');
      sendBtn.title = label; sendBtn.setAttribute('aria-label', label);
    }
    sendBtn.disabled = !show || (!running && !canSend());
  }
  function paintNote() {
    const lim = limit();
    note.replaceChildren();
    if (lim) {
      const label = modelById(lim.model)?.label || lim.model;
      note.append(icon('clock', { size: 16 }), h('span', null, lim.q.resetsAt ? t('composer.limit', { model: label, time: fmtDuration(Math.max(0, lim.q.resetsAt - Date.now())) }) : t('composer.limit_now', { model: label })),
        h('button', { type: 'button', class: 'link-btn', onclick: () => picker.open() }, t('composer.switch')));
    } else if (reason) note.append(icon('info', { size: 16 }), h('span', null, reason));
    note.hidden = !note.childNodes.length;
  }
  function paintStatic() {
    ta.placeholder = placeholder ?? t('composer.placeholder', { name: S.app.assistant || 'Cairn' });
    ta.setAttribute('aria-label', ta.placeholder);
    for (const [b, key] of [[attachBtn, 'composer.attach'], [micBtn, 'composer.mic'], [liveBtn, 'composer.live']]) { b.title = t(key); b.setAttribute('aria-label', t(key)); }
    const noAsr = S.features.asr === false;
    micBtn.disabled = liveBtn.disabled = noAsr;
    if (noAsr) { micBtn.title = liveBtn.title = t('composer.no_asr'); }
  }
  function paintAll() { paintStatic(); paintNote(); paintSend(); picker.refresh(); }

  // ───── text, draft ─────
  const saveDraft = debounce(() => { const v = ta.value; if (v.trim()) store.set(draftKey, v); else store.del(draftKey); }, 300);
  ta.value = store.get(draftKey, '') || '';
  ta.addEventListener('input', () => { saveDraft(); paintSend(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod || (!e.shiftKey && !e.altKey && enterSends())) { e.preventDefault(); submit(); }
  });
  const setText = (v) => { ta.value = v || ''; ta.fit?.(); saveDraft(); paintSend(); };

  async function submit({ text, voice = false } = {}) {
    const value = (text ?? ta.value).trim();
    const ids = att.ids();
    if ((!value && !ids.length) || sending || isRunning?.() || att.busy() || reason) return;
    if (!att.items().length) {
      const result = runCommand(value);
      if (result !== null) {
        if (result) toast(result, { ms: 4600 });
        if (text === undefined) { setText(''); saveDraft.cancel(); store.del(draftKey); }
        return;
      }
    }
    if (limit()) return;
    sending = true; paintSend();
    const { model, effort } = selection();
    try {
      await onSend?.({ text: value, attachments: ids, model, effort, voice });
      if (text === undefined) setText('');
      att.clear(); saveDraft.cancel(); store.del(draftKey);
      if (!isTouch()) ta.focus({ preventScroll: true });
    } catch { /* the owner already told the person what went wrong; text and files stay */ }
    finally { sending = false; paintSend(); }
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
    openModels: () => picker.open(),
    destroy() {
      saveDraft.cancel(); if (ta.value.trim()) store.set(draftKey, ta.value);
      try { rec?.cancel(); } catch { /* ignore */ }
      try { live?.close(); } catch { /* ignore */ }
      offs.forEach(f => f()); picker.destroy(); removeDropZone(); att.destroy(); el.remove();
    }
  };
}
