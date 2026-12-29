// Event operations for the base pack. The pack owns which events exist (config.json)
// and what the operations do (here, plus in child packs via `extends`).

import { hasTrait } from '../../index.js';
import { pick } from '../../../rng.js';
import { total, pn } from '../../../rules/helpers.js';

function allTerritories(st) {
  return Object.entries(st.territories).map(([id, s]) => ({
    ...s,
    id,
    name: s.name ?? id,
  }));
}

/**
 * @param {any} t
 * @param {number} n
 * @param {any} R
 * @returns {void}
 */
export function removeUnits(t, n, R) {
  let left = n;
  for (const k of R.casualtyOrder) {
    const take = Math.min(left, t.units[k]);
    t.units[k] -= take;
    left -= take;
  }
  for (const k of R.unitKeys) {
    t.locked[k] = Math.min(t.locked[k], t.units[k]);
  }
}

// Each operation returns the values for the event text, or null when nothing happens.
/** @type {Record<string, (st: any, effect: any, R: any) => any>} */
export const ops = {
  raid(st, { pct, minGarrison }, R) {
    const c = allTerritories(st).filter(t => t.owner >= 0 && total(t.units) >= minGarrison);
    if (!c.length) return null;
    const t = pick(st.rng, c);
    const s = st.territories[t.id];
    const tot = total(s.units);
    const n = Math.min(tot - 1, Math.max(1, Math.floor(tot * pct)));
    removeUnits(s, n, R);
    return { territory: t.name, owner: pn(st, s.owner), n };
  },
  desertion(st, { pct }, R) {
    const list = allTerritories(st);
    const alive = st.players.filter(p => p.alive);
    const tot = id => list.reduce((sum, t) => sum + (t.owner === id ? total(t.units) : 0), 0);
    let top = alive[0];
    for (const p of alive) if (tot(p.id) > tot(top.id)) top = p;
    const mine = list.filter(t => t.owner === top.id);
    if (!mine.length) return null;
    let big = mine[0];
    for (const t of mine) if (total(t.units) > total(big.units)) big = t;
    const s = st.territories[big.id];
    const count = total(s.units);
    const n = Math.min(count - 1, Math.max(1, Math.floor(count * pct)));
    if (n <= 0) return null;
    removeUnits(s, n, R);
    return { territory: big.name, owner: top.name, n };
  },
  regionIncome(st, { delta }, R) {
    if (!R.regions.length) return null;
    const r = pick(st.rng, R.regions);
    st.modifiers.incomeDelta[r.id] = (st.modifiers.incomeDelta[r.id] || 0) + delta;
    return { region: r.name };
  },
  recruitDiscount(st, { amount }) {
    st.modifiers.discount = amount;
    return { amount };
  },
  groundMounted(st, _, R) {
    st.modifiers.storm = true;
    return { mounted: R.unitKeys.filter(k => hasTrait(R, k, 'mounted')).map(k => R.units[k].name).join(' and ') || 'Mounted units' };
  },
  reinforce(st, { role, count }, R) {
    const unit = R.roles[role] ?? R.roles.basic;
    const list = allTerritories(st);
    const alive = st.players.filter(p => p.alive);
    const cnt = p => list.filter(t => t.owner === p.id).length;
    const min = Math.min(...alive.map(cnt));
    const p = pick(st.rng, alive.filter(x => cnt(x) === min));
    const mine = list.filter(t => t.owner === p.id);
    if (!mine.length) return null;
    const t = pick(st.rng, mine);
    st.territories[t.id].units[unit] += count;
    return { owner: p.name, territory: t.name, n: count, unit: R.units[unit].name };
  },
};
