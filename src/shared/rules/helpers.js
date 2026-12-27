// Shared constants and pure state-query helpers for the rules engine.

import { TB, UNITS, UNIT_KEYS, MAX_GARRISON } from '../data.js';
import { GRID } from '../mapgen.js';

export const NEUTRAL = -1;
export const ADJ = GRID.adj;

export const total = u => u.i + u.c + u.a;
export const movable = t => ({
  i: t.units.i - t.locked.i,
  c: t.units.c - t.locked.c,
  a: t.units.a - t.locked.a,
});
export const fmtUnits = u =>
  UNIT_KEYS.filter(k => u[k] > 0).map(k => `${u[k]} ${UNITS[k].short}`).join(', ') || 'none';
export const unitCost = (st, k) => Math.max(1, UNITS[k].cost - st.modifiers.discount);

export const zero = () => ({ i: 0, c: 0, a: 0 });
export const pn = (st, id) => (id < 0 ? 'Neutral forces' : st.players[id].name);
export const meta = (st, id) => (st?.territories?.[id]?.name ? st.territories[id] : TB[id]);
export const neighborsOf = (st, id) => (st.adj?.[id] ?? ADJ[id] ?? []).map(String);
export const tn = (st, id) => meta(st, id)?.name ?? id;

export function log(st, msg) {
  st.log.push(msg);
  if (st.log.length > 120) st.log.shift();
}

export function cleanUnits(u) {
  const out = {};
  for (const k of UNIT_KEYS) {
    const n = Number(u && u[k] !== undefined ? u[k] : 0);
    if (!Number.isInteger(n) || n < 0 || n > MAX_GARRISON) return null;
    out[k] = n;
  }
  return out;
}
