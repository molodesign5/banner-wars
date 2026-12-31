// Round events. The pack says which events exist and their numbers and texts (config.json);
// the operations they can perform live in the pack (rules/events.js -> `ops`).

import { rulesFor } from './packs/index.js';
import { rnd, shuffle } from './rng.js';

function buildEventDeck(st, R) {
  const deck = [];
  for (const e of (R.events || [])) {
    const w = Math.max(1, Math.floor(e.weight || 1));
    for (let i = 0; i < w; i++) deck.push(e.id);
  }
  shuffle(st.rng, deck);
  return deck;
}

/**
 * @param {any} st
 * @param {((st: any, msg: string) => void) | undefined} [logFn]
 * @returns {void}
 */
export function rollEvent(st, logFn) {
  const R = rulesFor(st);
  const co = R.flow?.classicOptions || {};
  st.event = null;
  if (co.eventCardsDeck) {
    if (!Array.isArray(st.eventDeck) || st.eventDeck.length === 0) {
      st.eventDeck = buildEventDeck(st, R);
    }
    // finite deck still respects eventChance as a draw gate
    if (rnd(st.rng) > (R.config.eventChance ?? 1)) return;
    const id = st.eventDeck.pop();
    const ev = (R.events || []).find(e => e.id === id);
    if (!ev) return;
    const op = ev.effect?.op;
    const fn = op && R.rules?.events?.ops?.[op];
    if (!fn) return;
    const vars = fn(st, ev.effect, R);
    if (!vars) return;
    const text = ev.text.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
    st.event = { id: ev.id, title: ev.title, text };
    if (typeof logFn === 'function') logFn(st, `Event \u2014 ${ev.title}: ${text}`);
    return;
  }
  if (rnd(st.rng) > R.config.eventChance) return;
  const sum = R.events.reduce((s, e) => s + e.weight, 0);
  let r = rnd(st.rng) * sum;
  let ev = R.events[R.events.length - 1];
  for (const e of R.events) {
    r -= e.weight;
    if (r < 0) {
      ev = e;
      break;
    }
  }
  // An unknown operation is skipped, so a bad event can never block End turn.
  const op = ev && ev.effect?.op;
  const fn = op && R.rules?.events?.ops?.[op];
  if (!fn) return;
  const vars = fn(st, ev.effect, R);
  if (!vars) return;
  const text = ev.text.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  st.event = { id: ev.id, title: ev.title, text };
  if (typeof logFn === 'function') logFn(st, `Event \u2014 ${ev.title}: ${text}`);
}
