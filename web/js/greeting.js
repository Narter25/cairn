// The home-screen greeting: which part of the day it is and which of the written variants to show. No DOM and no imports, so a
// test can run it. The texts live in views/shell.js (shell.greet_<pool>_<n>), the screen that paints them is views/home.js.

export const PARTS = ['morning', 'afternoon', 'evening', 'night'];

/** How many variants each pool has: shell.greet_<pool>_1 … shell.greet_<pool>_<count>. "weekend" is mixed in on Saturday and Sunday. */
export const VARIANTS = { morning: 6, afternoon: 6, evening: 6, night: 6, weekend: 3 };

/** The one line for a person who has no chats yet. */
export const FIRST_VISIT = { id: 'first', key: 'shell.greet_first' };

/** night 23:00–05:59 · morning 06:00–11:59 · afternoon 12:00–17:59 · evening 18:00–22:59 (the phone's local time). */
export function dayPart(date = new Date()) {
  const hr = date.getHours();
  if (hr >= 6 && hr < 12) return 'morning';
  if (hr >= 12 && hr < 18) return 'afternoon';
  if (hr >= 18 && hr < 23) return 'evening';
  return 'night';
}

export const isWeekend = (date = new Date()) => { const day = date.getDay(); return day === 0 || day === 6; };

/** Every variant id a showing may draw from: the part's own, plus the weekend ones on Saturday and Sunday (the night stays quiet). */
export function variantIds(date = new Date()) {
  const part = dayPart(date);
  const pools = isWeekend(date) && part !== 'night' ? [part, 'weekend'] : [part];
  return pools.flatMap((pool) => Array.from({ length: VARIANTS[pool] }, (_, i) => `${pool}_${i + 1}`));
}

/**
 * Chooses the greeting for ONE showing of the home screen; the caller keeps it until the part of the day (or the language) changes.
 *   last        id of the variant shown the time before (kept by the caller), never chosen again right away
 *   firstVisit  the person has no chats yet
 *   random      () → [0, 1), injectable for tests
 * → { part, id, key }: `id` is what the caller remembers as `last`, `key` is the i18n key.
 */
export function pickGreeting({ date = new Date(), firstVisit = false, last = null, random = Math.random } = {}) {
  const part = dayPart(date);
  if (firstVisit) return { part, ...FIRST_VISIT };
  const all = variantIds(date);
  const fresh = all.filter((id) => id !== last);
  const list = fresh.length ? fresh : all;
  const id = list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  return { part, id, key: `shell.greet_${id}` };
}

/** A greeting has to read well when there is no name to put in: "Good morning, " → "Good morning", "Ready, ?" → "Ready?". */
export function tidyGreeting(text) {
  return String(text ?? '').replace(/\s+,/g, ',').replace(/,\s*(?=[!?.…]|$)/gu, '').replace(/\s{2,}/g, ' ').trim();
}
