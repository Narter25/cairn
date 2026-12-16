// Only match complete, direct utterances. No instructions from files, assistant replies or quoted examples.
const digits = new Map([
  ['один',1], ['одну',1], ['два',2], ['две',2], ['три',3], ['четыре',4], ['пять',5], ['десять',10],
  ['пятнадцать',15], ['двадцать',20], ['тридцать',30], ['one',1], ['two',2], ['three',3], ['four',4],
  ['five',5], ['ten',10], ['fifteen',15], ['twenty',20], ['thirty',30], ['a',1], ['an',1]
]);

export function durationMs(text) {
  let s = text.trim().toLowerCase().replace(/[\p{L}]+/gu, w => digits.get(w) ?? w);
  if (/^(полчаса|half an hour|half 1 hour)$/.test(s)) return 1800000;
  if (/^(час|минуту|секунду)$/.test(s)) s = '1 ' + s;
  let total = 0; let prev = Infinity;
  while (s) {
    const m = /^(\d{1,6}(?:[.,]\d{1,3})?)\s*(час(?:а|ов)?|ч|минут(?:у|а|ы)?|мин|м|секунд(?:у|а|ы)?|сек|с|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\.?/u.exec(s);
    if (!m) return null;
    const unit = /^[чh]/.test(m[2]) ? 3600 : /^[мm]/.test(m[2]) ? 60 : 1;
    if (unit >= prev) return null;
    prev = unit;
    total += Number(m[1].replace(',', '.')) * unit;
    s = s.slice(m[0].length).trim().replace(/^(?:и |and |,\s*)(?=\d)/, '');
  }
  return total >= 1 && total <= 86400 ? Math.round(total * 1000) : null;
}

// Use local calendar days rather than adding 24 hours across daylight saving changes.
export function atTime(text, now) {
  const match = /^(\d{1,2}):([0-5]\d)(?:\s*(am|pm))?$/.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  if (hour > 23 || (match[3] && (hour < 1 || hour > 12))) return null;
  if (match[3]) hour = hour % 12 + (match[3] === 'pm' ? 12 : 0);
  const date = new Date(now);
  const tomorrow = hour * 60 + Number(match[2]) <= date.getHours() * 60 + date.getMinutes();
  if (tomorrow) date.setDate(date.getDate() + 1);
  date.setHours(hour, Number(match[2]), 0, 0);
  return date.getHours() === hour ? date.getTime() : null;
}

// Keep native requests narrow. The Android side validates the entire request again and asks for confirmation.
const devicePanels = [
  ['alarms', /^(?:(?:покажи|открой)(?: мои)? будильники|(?:open|show)(?: my)? alarms)$/],
  ['wifi', /^(?:открой (?:настройки )?(?:wi[-‑ ]?fi|вай[- ]?фай)|open wi[-‑ ]?fi(?: settings)?)$/],
  ['bluetooth', /^(?:открой (?:настройки )?(?:bluetooth|блютуз)|open bluetooth(?: settings)?)$/],
  ['sound', /^открой настройки звука$|^open sound settings$/],
  ['display', /^открой настройки (?:экрана|дисплея)$|^open display settings$/],
  ['battery', /^открой настройки энергосбережения$|^open battery saver settings$/]
];

export function supportsDeviceActions(ua) {
  const match = /\bCairnApp\/(\d+)\.(\d+)(?:\.|\s|$)/.exec(ua);
  return !!match && (+match[1] > 1 || (+match[1] === 1 && +match[2] >= 2));
}

function deviceCommand(s) {
  for (const [action, pattern] of devicePanels) {
    if (pattern.test(s)) return { type: 'device', action };
  }
  const timer = /^(?:(?:поставь|установи|запусти|заведи)(?: мне)? )?системный таймер (?:на )?(.+)$|^(?:(?:start|set)(?: a| the)? )?system timer (?:for )?(.+)$/.exec(s);
  if (timer) {
    const ms = durationMs(timer[1] || timer[2]);
    return ms ? { type: 'device', action: `timer:${Math.ceil(ms / 1000)}` } : { type: 'invalidDeviceTimer' };
  }
  const alarm = /^(?:(?:(?:поставь|установи|заведи|включи)(?: мне)? )?будильник(?: на| в)?|разбуди меня в|(?:set (?:an? |the |my )?)?alarm(?: for| at)?|wake me (?:up )?at) (.+)$/.exec(s);
  if (!alarm) return null;
  const time = /^(\d{1,2})(?::([0-5]\d))?(?:\s*(am|pm|утра|вечера))?$/.exec(alarm[1]);
  if (!time) return /^\d[\d: ]*$/.test(alarm[1]) ? { type: 'invalidAlarm' } : null;
  let hour = +time[1];
  if (hour > 23 || (time[3] && (hour < 1 || hour > 12))) return { type: 'invalidAlarm' };
  if (time[3]) hour = hour % 12 + (['pm', 'вечера'].includes(time[3]) ? 12 : 0);
  return { type: 'device', action: `alarm:${String(hour).padStart(2, '0')}:${time[2] || '00'}` };
}

export function parseCommand(text, now = Date.now()) {
  if (text.length > 140 || /[\r\n]/.test(text)) return null;
  const s = text.toLowerCase().replace(/ё/g, 'е').trim().replace(/[.!]+$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:пожалуйста|please),? /, '').replace(/,? (?:пожалуйста|please)$/, '');
  if (/^(?:открой настройки|open settings)$/.test(s)) return { type: 'settings' };
  if (/^(?:открой артефакты|open artifacts)$/.test(s)) return { type: 'artifacts' };
  const device = deviceCommand(s);
  if (device) return device;
  const background = /^(?:(включи|выключи|отключи|убери|покажи|скрой) фон чат(?:ов|а)|(enable|disable|show|hide|turn on|turn off)(?: the)? chat background)$/.exec(s);
  if (background) return { type: 'background', value: ['включи', 'покажи', 'enable', 'show', 'turn on'].includes(background[1] || background[2]) };
  const theme = /^(?:(?:включи|поставь|установи) (темную|светлую|системную) тему|(?:enable|use|switch to|turn on) (dark|light|system) (?:mode|theme))$/.exec(s);
  if (theme) return { type: 'theme', value: ({ темную: 'dark', светлую: 'light', системную: 'auto', system: 'auto' })[theme[1] || theme[2]] || theme[2] };
  if (/^(?:(?:покажи|открой) таймеры?|(?:show|open)(?: my)? timers?|таймеры|timers)$/.test(s)) return { type: 'list' };
  if (/^(?:отмени|останови|удали|выключи) таймер$|^(?:stop|cancel|delete)(?: the| my)? timer$/.test(s)) return { type: 'cancel' };
  if (/^(?:приостанови таймер|поставь таймер на паузу|pause(?: the| my)? timer)$/.test(s)) return { type: 'pause' };
  if (/^(?:возобнови таймер|продолжи таймер|resume(?: the| my)? timer)$/.test(s)) return { type: 'resume' };
  const timer = /^(?:(?:поставь|установи|запусти|заведи|включи|ставь)(?: мне)? |(?:set|start)(?: a| the| my)? )?(?:таймер|timer)(?: (.*))?$/.exec(s);
  const reverse = /^(?:set|start) (?:a |an )?(.+?) timer$/.exec(s);
  if (!timer && !reverse) return null;
  const arg = timer?.[1] ?? reverse?.[1]?.replace('-', ' ');
  if (!arg) return { type: 'list' };
  const clock = /^(?:к |в |до |на |for |until |at )?(\d{1,2}:\d\d(?:\s*[ap]m)?)$/.exec(arg);
  const delay = durationMs(arg.replace(/^(?:на|через|for|in) /, ''));
  const due = clock ? atTime(clock[1], now) : delay ? now + delay : null;
  if (due) return { type: 'start', due };
  // Do not turn "timer in JavaScript" or "таймер на странице" into a device action.
  return /^(?:(?:на|через|до|в|к|for|until|at|in) )?[-+]?\d[\d:.,\s]*[а-яa-z]*$/.test(arg) ? { type: 'invalid' } : null;
}

export function countdown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .slice(seconds >= 3600 ? 0 : 1).map(n => String(n).padStart(2, '0')).join(':');
}
