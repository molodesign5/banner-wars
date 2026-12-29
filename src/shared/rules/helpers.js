// Shared constants and pure state-query helpers for the rules engine.

import { getPack, rulesFor } from '../packs/index.js';
import { deriveHexAdjacency } from '../hex.js';

export const NEUTRAL = -1;

/**
 * @param {Record<string, number>} u
 * @returns {number}
 */
export const total = u => Object.values(u).reduce((n, v) => n + v, 0);
/**
 * @param {any} t
 * @returns {Record<string, number>}
 */
export const movable = t => Object.fromEntries(Object.keys(t.units).map(k => [k, t.units[k] - t.locked[k]]));
/**
 * @param {Record<string, number>} u
 * @param {any} [R]
 * @returns {string}
 */
export const fmtUnits = (u, R = getPack()) =>
  R.unitKeys.filter(k => u[k] > 0).map(k => `${u[k]} ${R.units[k].short}`).join(', ') || 'none';
/**
 * @param {any} st
 * @param {string} k
 * @returns {number}
 */
export const unitCost = (st, k) => Math.max(1, rulesFor(st).units[k].cost - st.modifiers.discount);
/**
 * @param {any} [R]
 * @returns {Record<string, number>}
 */
export const zero = (R = getPack()) => Object.fromEntries(R.unitKeys.map(k => [k, 0]));
/**
 * @param {any} st
 * @param {number} id
 * @returns {string}
 */
export const pn = (st, id) => (id < 0 ? 'Neutral forces' : st.players[id].name);
/**
 * @param {any} st
 * @param {string} id
 * @returns {any}
 */
export const meta = (st, id) => (st?.territories?.[id]?.name ? st.territories[id] : rulesFor(st).tb[id]);

/**
 * @param {any} st
 * @param {string} id
 * @returns {any}
 */
export function territoryTraits(st, id) {
  const base = meta(st, id) || {};
  const t = st?.territories?.[id] || {};
  const R = rulesFor(st);
  const defs = R.buildings || R.data?.buildings || {};
  const built = t.buildings || [];
  let fortress = base.fortress;
  let railway = base.railway;
  const effects = {};
  for (const b of built) {
    const def = defs[b];
    if (!def) continue;
    if (def.effects?.grants === 'fortress') fortress = true;
    if (def.effects?.grants === 'railway') railway = true;
    Object.assign(effects, def.effects || {});
  }
  return { ...base, ...t, fortress, railway, buildings: built, effects };
}
/**
 * @param {any} st
 * @param {string} id
 * @returns {string[]}
 */
export const neighborsOf = (st, id) => {
  const adj = st?.adj ?? (st?.territories ? deriveHexAdjacency(st.territories) : {});
  return (adj?.[id] ?? []).map(String);
};
/**
 * @param {any} st
 * @param {string} id
 * @returns {string}
 */
export const tn = (st, id) => meta(st, id)?.name ?? id;

/**
 * @param {any} st
 * @param {string} msg
 * @returns {void}
 */
export function log(st, msg) {
  st.log.push(msg);
  if (st.log.length > 120) st.log.shift();
}

/**
 * @param {any} u
 * @param {any} R
 * @returns {Record<string, number> | null}
 */
export function cleanUnits(u, R) {
  const out = {};
  for (const k of R.unitKeys) {
    const n = Number(u && u[k] !== undefined ? u[k] : 0);
    if (!Number.isInteger(n) || n < 0 || n > R.maxGarrison) return null;
    out[k] = n;
  }
  return out;
}
