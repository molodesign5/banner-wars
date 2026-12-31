// Basic AI that returns ONE legal action at a time for whoever currently has control
// (an AI player or the neutral garrison). Used for AI slots, neutral defenders and tests.

import { rulesFor, hasTrait } from './packs/index.js';
import { controllerOf, total, movable, unitCost, neighborsOf as sharedNeighbors } from './rules.js';
import * as B from './battle.js';

const territoryIds = st => Object.keys(st.territories);
const neighborsOf = (st, id) => sharedNeighbors(st, id).filter(nid => st.territories[nid]);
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


function phaseAllowedActions(st) {
  const R = rulesFor(st);
  if (st?.cursor?.section === 'mapTurn' && st?.phase === 'main') {
    const phase = R.flow?.mapTurn?.phases?.[st.cursor.phaseIndex];
    return phase?.allowedActions || [];
  }
  return ['RECRUIT','BUILD','MOVE','ATTACK','END_TURN','END_PHASE'];
}

export function nextAiAction(st, seat = null) {
  const by = seat !== null ? seat : controllerOf(st);
  if (by === null) return null;
  if (st.phase === 'minigame') return { type: 'MINIGAME_SKIP', by };
  if (st.phase === 'battle') {
    const a = B.aiAction(st.battle);
    return { ...BATTLE_MAP[a.type](a), by };
  }
  if (st.phase === 'battleResult') return { type: 'BATTLE_RESULT_CLOSE', by };
  if (st.phase === 'setup') {
    const step = (st.setupSteps || rulesFor(st).flow?.setupSteps || [])[st.cursor.stepIndex];
    if (!step) return null;
    if (step.allowedActions.includes('PLACE_HEX') && st.setupPool) {
      const terr = Object.keys(st.setupPool).find(t => st.setupPool[t] > 0);
      const placed = Object.keys(st.territories);
      let q = 0, r = 0;
      if (placed.length > 0) {
        outer: for (let dq = -3; dq <= 3; dq++) for (let dr = -3; dr <= 3; dr++) {
          const qq = dq, rr = dr;
          const id = `hex_${qq}_${rr}`;
          if (st.territories[id]) continue;
          if (Math.max(Math.abs(qq), Math.abs(rr), Math.abs(qq + rr)) > 3) continue;
          if (Math.max(Math.abs(qq), Math.abs(rr), Math.abs(qq + rr)) === 0) continue;
          let adj = false;
          for (const pid of placed) { const t = st.territories[pid]; if (Math.max(Math.abs(t.q - qq), Math.abs(t.r - rr), Math.abs((t.q + t.r) - (qq + rr))) === 1) { adj = true; break; } }
          if (!adj) continue;
          q = qq; r = rr; break outer;
        }
      }
      return { type: 'PLACE_HEX', seat: by, q, r, terrain: terr, rotation: 0, by };
    }
    if (step.allowedActions.includes('PLACE_INITIAL_UNIT')) {
      const unitType = Object.keys(st.setupUnits[by]).find(u => st.setupUnits[by][u] > 0);
      const unowned = Object.keys(st.territories).find(id => st.territories[id].owner == null || st.territories[id].owner < 0);
      const target = unowned || Object.keys(st.territories).find(id => st.territories[id].owner === by);
      return { type: 'PLACE_INITIAL_UNIT', seat: by, territoryId: target, unitType, count: 1, by };
    }
    return null;
  }
  if (st.phase !== 'main') return null;

  const me = by !== null ? by : st.current, p = st.players[me];
  const R = rulesFor(st);
  const allowed = phaseAllowedActions(st);
  const basic = R.roles.basic;
  let projectedGold = p.gold;
  for (const o of (st.cursor?.pendingOrders?.[me] || [])) {
    if (o.type === 'RECRUIT') projectedGold -= unitCost(st, o.unit) * (o.count || 1);
    if (o.type === 'BUILD') { const def = (R.buildings || {})[o.building]; projectedGold -= (def?.cost?.gold || 0); }
  }
  const grounded = k => st.modifiers.storm && hasTrait(R, k, 'mounted');
  const owned = territoryIds(st).filter(id => st.territories[id].owner === me);
  if (!owned.length) return { type: 'END_TURN', by };

  // Build the highest-priority affordable structure on a threatened territory.
  const buildingRules = R.rules?.buildings;
  const buildingDefs = R.buildings || {};
  if (buildingRules?.canBuild && Object.keys(buildingDefs).length) {
    let choice = null;
    for (const id of owned) {
      const territory = { ...st.territories[id], ...R.tb[id] };
      const threat = enemyAdj(st, id, me);
      for (const [building, def] of Object.entries(buildingDefs)) {
        if (!(def.aiPriority > 0) || buildingRules.canBuild({
          st, player: p, territory, buildingId: building, defs: buildingDefs,
          slotLimit: buildingRules.slotLimit,
        })) continue;
        const score = def.aiPriority + Math.min(3, threat / 4);
        if (!choice || score > choice.score) choice = { id, building, score };
      }
    }
    if (choice && allowed.includes('BUILD')) return { type: 'BUILD', by, territory: choice.id, building: choice.building };
  }

  // 1. Recruit on the most threatened border territory.
  if (projectedGold >= unitCost(st, basic)) {
    let target = owned[0], bestThreat = -Infinity;
    for (const id of owned) {
      const threat = enemyAdj(st, id, me) - total(st.territories[id].units);
      if (threat > bestThreat) { bestThreat = threat; target = id; }
    }
    const sum = k => owned.reduce((n, id) => n + st.territories[id].units[k], 0);
    // Specialists, smallest ratio first: keep about one for every `aiRatio` basic units.
    const ratio = k => R.units[k].aiRatio ?? 4;
    const unit = R.unitKeys.filter(k => k !== basic).sort((x, y) => ratio(x) - ratio(y))
      .find(k => projectedGold >= unitCost(st, k) && sum(k) * ratio(k) < sum(basic) && !grounded(k)) ?? basic;
    const staged = (st.cursor?.pendingOrders?.[p.id] || []).filter(a => a.type === 'RECRUIT' && a.territory === target).reduce((n, a) => n + (a.count || 1), 0);
    if (total(st.territories[target].units) + staged < R.maxGarrison - 1) {
      if (!allowed.includes('RECRUIT')) return { type: st.cursor?.section === 'mapTurn' ? 'END_PHASE' : 'END_TURN', by };
      return { type: 'RECRUIT', by, territory: target, unit, count: 1 };
    }
  }

  // 2. Attack the weakest-looking neighbour.
  let best = null;
  const fortressFactor = rulesFor(st)?.rules?.ai?.fortressFactor ?? 1.35;
  for (const id of owned) {
    const t = st.territories[id];
    const mv = movable(t);
    for (const k of R.unitKeys) if (grounded(k)) mv[k] = 0;
    let room = total(t.units) - 1;
    const send = {};
    for (const k of R.unitKeys) { const n = Math.min(mv[k], room); send[k] = n; room -= n; }
    const sendTotal = total(send);
    if (sendTotal < 2) continue;
    for (const nb of neighborsOf(st, id)) {
      const d = st.territories[nb];
      if (d.owner === me) continue;
      const defence = total(d.units) * ((d.fortress ?? R.tb[nb]?.fortress) ? fortressFactor : 1);
      const ratio = sendTotal / Math.max(1, defence);
      if (ratio >= 1.5) {
        const score = ratio + (d.owner === -1 ? 0.3 : 0);
        if (!best || score > best.score) best = { score, from: id, to: nb, units: send };
      }
    }
  }
  if (best && allowed.includes('ATTACK')) return { type: 'ATTACK', by, from: best.from, to: best.to, units: best.units };

  // 3. Shift spare troops from quiet interior territories towards the front.
  for (const id of owned) {
    if (enemyAdj(st, id, me) > 0) continue;
    const t = st.territories[id];
    const mv = movable(t);
    for (const k of R.unitKeys) if (grounded(k)) mv[k] = 0;
    let room = total(t.units) - 1;
    const send = {};
    for (const k of R.unitKeys) { const n = Math.min(mv[k], room); send[k] = n; room -= n; }
    if (total(send) < 1) continue;
    let dest = null, ds = 0;
    for (const nb of neighborsOf(st, id)) {
      if (st.territories[nb].owner !== me) continue;
      const s = enemyAdj(st, nb, me);
      if (s > ds && total(st.territories[nb].units) + total(send) <= R.maxGarrison) { ds = s; dest = nb; }
    }
    if (dest && allowed.includes('MOVE')) return { type: 'MOVE', by, from: id, to: dest, units: send };
  }
  if (st.cursor?.section === 'mapTurn') return { type: 'END_PHASE', by };
  return { type: 'END_TURN', by };
}
