// Per-message planning: reasoning effort ("auto" resolves here), whether web search is needed,
// whether the request is a software/project request, and output budgets.
import { needsAnalysis } from './effort.js';

const BUILD = /\b(create|build|make|write|generate|implement|develop|design|code|scaffold|set ?up|add|fix|debug|refactor|optimi[sz]e|improve|convert|port|rewrite|update|change|modify|rename|remove|delete)\b|создай|создать|сделай|сделать|напиши|написать|разработай|реализуй|сгенерируй|добавь|исправь|почини|отлад|рефактор|оптимизируй|улучши|перепиши|измени|обнови|переименуй|удали|верстк/i;
const TECH = /\b(app|application|website|web ?site|web ?page|page|landing|game|script|component|function|class|api|server|backend|frontend|ui|ux|css|html|javascript|typescript|python|node|react|vue|svelte|svg|canvas|three\.?js|animation|shader|bot|cli|tool|calculator|dashboard|form|database|sql|code|bug|error|exception|stack ?trace|project|repo|file|module|library|package|config|docker|regex|algorithm|json|yaml)\b|приложени|сайт|страниц|игр|скрипт|компонент|функци|класс|код|баг|ошибк|проект|файл|модул|библиотек|алгоритм|анимаци|калькулятор|интерфейс|бот|программ/i;
const LONGFORM = /\b(essay|article|report|story|chapter|documentation|tutorial|whitepaper|long|detailed|in depth|comprehensive|full)\b|эссе|статью|статья|рассказ|отчёт|отчет|документаци|подробн|развёрнут|развернут|полност/i;
const HARD = /\b(prove|proof|derive|optimi[sz]e|architecture|design pattern|trade-?offs?|compare|analy[sz]e|why|explain|debug|race condition|deadlock|memory leak|complexity|algorithm|refactor|security|vulnerab|plan|strategy|step by step)\b|докажи|выведи|оптимиз|архитектур|сравни|проанализ|почему|объясни|отлад|гонк|утечк|сложност|алгоритм|рефактор|уязвимост|план|стратеги|пошагов/i;
const HARD_G = new RegExp(HARD.source, 'gi');
const CHITCHAT = /^(hi|hello|hey|thanks|thank you|ok|okay|cool|yes|no|привет|здравствуй|спасибо|ок|окей|да|нет|ясно|понятно)[\s!.?]*$/i;

const SEARCH_EXPLICIT = /\b(search|google|look ?up|browse|find (?:online|on the web|on the internet)|check online|web search)\b|найди в (?:интернете|сети)|поищи|погугли|загугли|поиск в (?:интернете|сети)|найди информацию|проверь в интернете/i;
const SEARCH_FRESH = /\b(latest|newest|current(?:ly)?|today|tonight|yesterday|right now|this (?:week|month|year)|recent(?:ly)?|news|breaking|price|prices|cost of|how much (?:is|does)|weather|forecast|score|standings|stock|exchange rate|release(?:d)? (?:date|notes)?|changelog|version|deprecated|who is the current|who won|ceo of|president of|market cap|trending)\b|сегодня|сейчас|вчера|на этой неделе|в этом (?:месяце|году)|последн|новост|свежи|актуальн|цена|цены|стоимость|сколько стоит|погода|прогноз|счёт|счет матча|курс|акци[ия]|релиз|версия|кто сейчас|кто выиграл|текущ/i;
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
  const build = BUILD.test(t) && TECH.test(t);
  const hasCode = /```/.test(t) || attachKinds.some(k => k === 'code' || k === 'archive');
  const projectMode = hasProject || build || (hasCode && BUILD.test(t));
  const expectLong = (projectMode && BUILD.test(t)) || (LONGFORM.test(t) && t.length > 20);

  const analysis = needsAnalysis(t, attachKinds);
  const media = attachKinds.some(k => ['image', 'video', 'audio'].includes(k));
  let chosen = effort;
  if (!effort || effort === 'auto') {
    let score = 0;
    if (!attachKinds.length && CHITCHAT.test(t.trim())) score = -1;
    else {
      score += Math.min(3, (t.match(HARD_G) || []).length);
      if (media) score += 1;
      if (build) score += 1.5;
      if (projectMode) score += 1;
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

  return { effort: chosen, analysis, projectMode, expectLong, maxTokens, temperature, search: decideSearch(t, chosen, autoSearch), history: historyLen };
}

export function decideSearch(text, effort, autoSearch) {
  const urls = urlsIn(text);
  const explicit = SEARCH_EXPLICIT.test(text);
  if (explicit) return { mode: 'yes', reason: 'explicit', urls };
  if (urls.length) return { mode: autoSearch ? 'urls' : 'off', reason: 'urls', urls };
  if (!autoSearch) return { mode: 'off', reason: 'disabled', urls };
  if (text.length < 8 || CHITCHAT.test(text.trim())) return { mode: 'off', reason: 'chitchat', urls };
  const fresh = SEARCH_FRESH.test(text) || YEAR_RE.test(text);
  if (fresh) return { mode: 'yes', reason: 'fresh', urls };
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
