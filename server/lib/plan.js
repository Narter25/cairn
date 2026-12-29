// Per-message planning: reasoning effort ("auto" resolves here), whether web search is needed,
// whether the request is a software/project request, and output budgets.
import { needsAnalysis } from './effort.js';

// Use Unicode letter boundaries for Russian. A failure report counts as a
// repair request in an existing project, except for requests to explain it.
const EDIT_RU = /(?<![\p{L}\d_])(?:поправ(?:ь(?:те)?|ить)|убер(?:и(?:те)?|ём)|убрать|замен(?:и(?:те)?|ить)|передела(?:й(?:те)?|ть)|увелич(?:ь(?:те)?|ить)|уменьш(?:и(?:те)?|ить)|исправ(?:ь(?:те)?|ить)|почин(?:и(?:те)?|ить))(?![\p{L}\d_])/iu;
const BROKEN = /(?<!\p{L})(?:не\s+работа(?:ет|ют)|перестал[аио]?\s+работать|сломал[аои]?сь)(?!\p{L})|\b(?:doesn['’]t work|not working|stopped working)\b/iu;
const BUILD = /поменяй|добав(?:ь|ить|ляй)|измени(?:те|ть)?(?![а-яё])|обнови|реализуй|перепиши|удали|редактируй|\b(create|build|make|write|generate|implement|develop|design|code|scaffold|set ?up|add|fix|debug|refactor|optimi[sz]e|improve|convert|port|rewrite|update|change|modify|rename|remove|delete)\b|создай|создать|сделай|сделать|напиши|написать|разработай|реализуй|сгенерируй|добавь|исправь|почини|отлад|рефактор|оптимизируй|улучши|перепиши|измени|обнови|переименуй|удали|верстк/i;
const TECH = /\b(app|application|website|web ?site|web ?page|page|landing|game|script|component|function|class|api|server|backend|frontend|ui|ux|css|html|javascript|typescript|python|node|react|vue|svelte|svg|canvas|three\.?js|animation|shader|bot|cli|tool|calculator|dashboard|form|database|sql|code|bug|error|exception|stack ?trace|project|repo|file|module|library|package|config|docker|regex|algorithm|json|yaml)\b|приложени|сайт|страниц|игр|скрипт|компонент|функци|класс|код|баг|ошибк|проект|файл|модул|библиотек|алгоритм|анимаци|калькулятор|интерфейс|(?<!\p{L})бот(?:а|ов|ы)?(?!\p{L})|кнопк|сч[её]тчик|курсор|программ/iu;
const LONGFORM = /\b(essay|article|report|story|chapter|documentation|tutorial|whitepaper|long|detailed|in depth|comprehensive|full)\b|эссе|статью|статья|рассказ|отчёт|отчет|документаци|подробн|развёрнут|развернут|полност/i;
const HARD = /\b(prove|proof|derive|optimi[sz]e|architecture|design pattern|trade-?offs?|compare|analy[sz]e|why|explain|debug|race condition|deadlock|memory leak|complexity|algorithm|refactor|security|vulnerab|plan|strategy|step by step)\b|докажи|выведи|оптимиз|архитектур|сравни|проанализ|почему|объясни|отлад|гонк|утечк|сложност|алгоритм|рефактор|уязвимост|план|стратеги|пошагов/i;
const HARD_G = new RegExp(HARD.source, 'gi');
const CHITCHAT = /^(hi|hello|hey|thanks|thank you|ok|okay|cool|yes|no|привет|здравствуй|спасибо|ок|окей|да|нет|ясно|понятно)[\s!.?]*$/i;

const SEARCH_EXPLICIT = /\b(search(?!\s+(?:bar|field|button|input|box|filter|icon|form|function))|google|look ?up|browse|find (?:online|on the web|on the internet)|check online|web search)\b|найди в (?:интернете|сети)|поищи|погугли|загугли|поиск в (?:интернете|сети)|найди информацию|проверь в интернете/i;
const SEARCH_FRESH = /\b(latest|newest|current(?:ly)?|today|tonight|yesterday|right now|this (?:week|month|year)|recent(?:ly)?|news|breaking|price|prices|cost of|how much (?:is|does)|weather|forecast|score|standings|stock|exchange rate|release(?:d)? (?:date|notes)?|changelog|version|deprecated|who is the current|who won|ceo of|president of|market cap|trending)\b|сегодня|сейчас|вчера|на этой неделе|в этом (?:месяце|году)|последн[а-яё]*\s+(?:новост|релиз|обновлени|событи|данн|изменени[яй]\s+в\s+закон|результат|матч)|новост|свежи|актуальн|цена|цены|стоимость|сколько стоит|погода|прогноз|(?<!\p{L})(?:сч[её]т(?:а|ом)?|курс(?:ы|а)?|акци[ия])(?![\p{L}\d_])|релиз|версия|кто сейчас|кто выиграл|текущ[а-яё]*\s+(?:курс|цен|рейтинг|дат|врем|состав|глав|президент)/iu;
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
const YEAR_RE = /\b(202[5-9]|203\d)\b/;

export function urlsIn(text) { return [...new Set((text.match(URL_RE) || []).map(u => u.replace(/[.,;:!?]+$/, '')))].slice(0, 4); }

const ORDER = ['low', 'medium', 'high', 'max'];

/** Clamp a requested effort to what the model offers. */
function clampEffort(want, allowed) {
  const a = allowed.filter(e => e !== 'auto');
  if (a.includes(want)) return want;
  const wi = ORDER.indexOf(want);
  let best = a[0];
  for (const e of a) if (Math.abs(ORDER.indexOf(e) - wi) <= Math.abs(ORDER.indexOf(best) - wi)) best = e;
  return best;
}

export function planTurn({ text, model, effort, hasProject, attachKinds = [], historyLen = 0, autoSearch = true }) {
  const t = text || '';
  const tech = TECH.test(t);
  // Local constraints like "не меняй цвета" must not veto an unrelated
  // requested edit. A global prohibition on editing the files still wins.
  const actionText = t.replace(/(?<!\p{L})не\s+(?:меняй(?:те)?|изменяй(?:те)?|трогай(?:те)?)\s+(?:остально[её]|дизайн|цвета?|стили|структуру|логику)(?!\p{L})/giu,' ');
  const edit = EDIT_RU.test(actionText) || BUILD.test(actionText);
  const repair = BROKEN.test(t) && !/(?:почему|объясн|подскажи|в ч[её]м причин|\bwhy\b|\bexplain\b)/i.test(t);
  const wantsFiles = edit || repair;
  const build = edit && tech;
  const hasCode = /```/.test(t) || attachKinds.some(k => k === 'code' || k === 'archive');
  const explanation = /^(?:объясни(?:те)?|расскажи(?:те)?|покажи(?:те)?|подскажи(?:те)?)\s*,?\s*(?:мне\s*,?\s*)?(?:почему|как|зачем)|^как\s+(?:мне\s+)?(?:поправить|убрать|заменить|переделать|увеличить|исправить|починить)/i.test(t.trim());
  const readOnly = explanation || /(?<!\p{L})не\s+(?:нужно\s+|надо\s+|смей\s+)?(?:поправ|добав|убира|убрать|убери|замен|передел|увелич|уменьш|чини|почин|меня|измен|трог|созда|пиши|писать|вноси|исправ|редактир|удаля)|без\s+(?:изменений|правок|кода)|только\s+(?:объясни|пример|анализ|покажи|расскажи|опиши)|ничего\s+не\s+(?:дела|меня|исправ)|без\s+(?:редактирования|внесения изменений)|пример\s+кода|(?:do not|don't|never|without|no)\s+(?:fix|repair|replace|remove|change|edit|modify|write|create|touch|code)|example only|read[- ]only/iu.test(actionText);
  const projectMode = !readOnly && (build || ((hasProject || hasCode) && wantsFiles));
  const intent = projectMode || hasCode || tech ? 'code' :
    /вычисл|докаж|уравн|вероятност|calculate|proof|derive|[0-9]\s*[+*/-]\s*\d/i.test(t) ? 'math' :
    /исслед|сопостав|источник|research|sources/i.test(t) ? 'research' : 'dialogue';
  const expectLong = projectMode || (LONGFORM.test(t) && t.length > 20);

  const analysis = needsAnalysis(t,attachKinds) || ['math','research'].includes(intent) ||
    /миграци|регресси|зависимост|восстанов|несовместим|взаимоблокиров|асинхрон|инвариант/i.test(t);
  const media = attachKinds.some(k => ['image', 'video', 'audio'].includes(k));
  let chosen = effort;
  if (!effort || effort === 'auto') {
    let score = 0;
    if (!attachKinds.length && CHITCHAT.test(t.trim())) score = -1;
    else {
      score += Math.min(3, (t.match(HARD_G) || []).length);
      if (media) score += 1;
      if (build) score += 1.5;
      if (projectMode) score += build ? 1 : 2.5;
      if (t.length > 500) score += 1;
      if (t.length > 1800) score += 1;
      if (attachKinds.some(k => ['document', 'code', 'archive', 'table'].includes(k))) score += 1;
      if (/\?.*\?/.test(t)) score += 0.5;
    }
    chosen = analysis ? 'high' : score <= 0 ? 'low' : score < 2.5 ? 'medium' : 'high';
    if (model.defaultEffort && model.defaultEffort !== 'auto' && chosen !== 'low') chosen = ORDER[Math.max(ORDER.indexOf(chosen), ORDER.indexOf(model.defaultEffort))];
  }
  chosen = clampEffort(chosen, model.efforts);

  const base = { low: 3000, medium: 8000, high: 16000, max: 28000 }[chosen];
  let maxTokens = base + (expectLong ? 8000 : 0);
  maxTokens = Math.min(maxTokens, model.maxOutput || maxTokens);
  const temperature = projectMode ? 0.25 : analysis ? 0.3 : chosen === 'low' ? 0.7 : 0.55;

  return { intent, effort: chosen, analysis, projectMode, expectLong, maxTokens, temperature, search: decideSearch(t, chosen, autoSearch, projectMode || hasCode), history: historyLen };
}

export function decideSearch(text, effort, autoSearch, local = false) {
  const veto = /без\s+(?:(?:веб|онлайн|внешн[а-я]*)[- ]?)?(?:интернет|поиск|сет[иь]|браузер|ссылок|источников)|(?<!\p{L})не\s+(?:(?:нужно|надо|стоит|следует)\s+)?(?:ищи|искать|гугл|погугли|загугл|поищ|выхо[дт]|заходи|лазь|переходи|открывай|проверяй в сети|(?:использу|обращай|включа|подключа|ходи|лезь|делай)[^.!?\n]{0,40}(?:интернет|сети|сеть|поиск|веб|браузер|онлайн|ссылк|источник))|только (?:по |из )?(?:вложени|файл|документ|архив|контекст)|\b(?:offline|no (?:web|internet|browsing|search)|(?:do not|don't|don’t|never|without|avoid|skip)[^.\n]{0,35}(?:web|search|brows|online|internet|open links?|look up|google))/iu.test(text);
  if (!autoSearch || veto) return {mode:'off',reason:veto?'forbidden':'disabled',urls:[]};
  const urls = urlsIn(text);
  const explicit = SEARCH_EXPLICIT.test(text);
  if (explicit) return { mode: 'yes', reason: 'explicit', urls };
  if (urls.length) return { mode:'urls', reason:'urls', urls };
  if (text.length < 8 || CHITCHAT.test(text.trim())) return { mode: 'off', reason: 'chitchat', urls };
  // Explicit requests and URLs have already been handled. Do not send project
  // contents or generic questions about a widget to the search classifier.
  if (local) return {mode:'off',reason:'project',urls:[]};
  const fresh = SEARCH_FRESH.test(text) || YEAR_RE.test(text);
  if (fresh) return { mode: 'yes', reason: 'fresh', urls };
  if (/(?:сч[её]тчик|курсор|последн[а-яё]*\s+(?:пункт|элемент|строк|кнопк|файл|шаг))/i.test(text))
    return {mode:'off',reason:'local',urls:[]};
  if (effort !== 'low' && /\?\s*$/.test(text.trim()) && text.length > 30 && text.length < 400) return { mode: 'maybe', reason: 'question', urls };
  return { mode: 'off', reason: 'none', urls };
}

/** Strip command words so the remaining text works as a search query. */
export function queryFrom(text) {
  return text
    .replace(URL_RE, ' ')
    .replace(/\b(please|can you|could you|search(?: the web| online)? for|google|look up|find(?: me)?(?: online)?)\b|пожалуйста|найди(?: мне)?(?: в интернете)?|поищи|погугли|загугли/gi, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 220);
}
