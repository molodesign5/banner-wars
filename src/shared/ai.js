// Basic AI that returns ONE legal action at a time for whoever currently has control
// (an AI player or the neutral garrison). Used for AI slots, neutral defenders and tests.

import { TERRITORIES, TB, UNITS, UNIT_KEYS } from './data.js';
import { ADJ, controllerOf, total, movable, unitCost } from './rules.js';
import * as B from './battle.js';

const territoryIds = st => Object.keys(st.territories);
const neighborsOf = (st, id) => (st.adj?.[id] ?? ADJ[id] ?? []).filter(nid => st.territories[nid]);
const BATTLE_MAP = {
  move: a => ({ type: 'BATTLE_MOVE', stack: a.stack, x: a.x, y: a.y }),
  attack: a => ({ type: 'BATTLE_ATTACK', stack: a.stack, target: a.target }),
  hold: a => ({ type: 'BATTLE_HOLD', stack: a.stack }),
  end: () => ({ type: 'BATTLE_END_TURN' }),
};

function enemyAdj(st, id, me) {
  let sum = 0;
  for (const nid of neighborsOf(st, id)) {
    const s = st.territories[nid];
    if (s && s.owner !== me) sum += total(s.units);
  }
  return sum;
}

export function nextAiAction(st) {
  const by = controllerOf(st);
  if (by === null) return null;
  if (st.phase === 'minigame') return { type: 'MINIGAME_SKIP', by };
  if (st.phase === 'battle') {
    const a = B.aiAction(st.battle);
    return { ...BATTLE_MAP[a.type](a), by };
  }
  if (st.phase === 'battleResult') return { type: 'BATTLE_RESULT_CLOSE', by };
  if (st.phase !== 'main') return null;

  const me = st.current, p = st.players[me];
  const owned = territoryIds(st).filter(id => st.territories[id].owner === me);
  if (!owned.length) return { type: 'END_TURN', by };

  // 1. Recruit on the most threatened border territory.
  if (p.gold >= unitCost(st, 'i')) {
    let target = owned[0], bestThreat = -Infinity;
    for (const id of owned) {
      const threat = enemyAdj(st, id, me) - total(st.territories[id].units);
      if (threat > bestThreat) { bestThreat = threat; target = id; }
    }
    const sum = k => owned.reduce((n, id) => n + st.territories[id].units[k], 0);
    let unit = 'i';
    if (p.gold >= unitCost(st, 'a') && sum('a') * 2 < sum('i')) unit = 'a';
    else if (p.gold >= unitCost(st, 'c') && sum('c') * 3 < sum('i') && !st.modifiers.storm) unit = 'c';
    if (total(st.territories[target].units) < 38) {
      return { type: 'RECRUIT', by, territory: target, unit, count: 1 };
    }
  }

  // 2. Attack the weakest-looking neighbour.
  let best = null;
  for (const id of owned) {
    const t = st.territories[id];
    const mv = movable(t);
    if (st.modifiers.storm) mv.c = 0;
    let room = total(t.units) - 1;
    const send = { i: 0, c: 0, a: 0 };
    for (const k of UNIT_KEYS) { const n = Math.min(mv[k], room); send[k] = n; room -= n; }
    const sendTotal = total(send);
    if (sendTotal < 2) continue;
    for (const nb of neighborsOf(st, id)) {
      const d = st.territories[nb];
      if (d.owner === me) continue;
      const defence = total(d.units) * ((d.fortress ?? TB[nb]?.fortress) ? 1.35 : 1);
      const ratio = sendTotal / Math.max(1, defence);
      if (ratio >= 1.5) {
        const score = ratio + (d.owner === -1 ? 0.3 : 0);
        if (!best || score > best.score) best = { score, from: id, to: nb, units: send };
      }
    }
  }
  if (best) return { type: 'ATTACK', by, from: best.from, to: best.to, units: best.units };

  // 3. Shift spare troops from quiet interior territories towards the front.
  for (const id of owned) {
    if (enemyAdj(st, id, me) > 0) continue;
    const t = st.territories[id];
    const mv = movable(t);
    if (st.modifiers.storm) mv.c = 0;
    let room = total(t.units) - 1;
    const send = { i: 0, c: 0, a: 0 };
    for (const k of UNIT_KEYS) { const n = Math.min(mv[k], room); send[k] = n; room -= n; }
    if (total(send) < 1) continue;
    let dest = null, ds = 0;
    for (const nb of neighborsOf(st, id)) {
      if (st.territories[nb].owner !== me) continue;
      const s = enemyAdj(st, nb, me);
      if (s > ds && total(st.territories[nb].units) + total(send) <= 40) { ds = s; dest = nb; }
    }
    if (dest) return { type: 'MOVE', by, from: id, to: dest, units: send };
  }
  return { type: 'END_TURN', by };
}
