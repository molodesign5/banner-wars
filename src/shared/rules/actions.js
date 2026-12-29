// Action dispatch and handlers for recruiting, moving, attacking, combat, and tile placement.

import { rulesFor, hasTrait } from '../packs/index.js';
import { applyPlaceTile } from '../tiles.js';
import { createCombatFlow } from '../combatFlow.js';
import {
  cleanUnits, fmtUnits, log, meta, movable, neighborsOf, pn, tn, total, unitCost, territoryTraits,
} from './helpers.js';

const { advanceAttack, doMinigame, doBattle } = createCombatFlow({
  log,
  meta,
  formatUnits: fmtUnits,
});

export function applyAction(state, action) {
  if (state.phase === 'gameover') return { ok: false, error: 'The game is over.' };
  const st = structuredClone(state);
  let err;
  try { err = handle(st, action || {}); } catch (e) { err = 'Internal error: ' + e.message; }
  if (err) return { ok: false, error: err };
  st.actionCount++;
  return { ok: true, state: st };
}

function handle(st, a) {
  if (st.phase === 'battleResult') {
    if (a.type !== 'BATTLE_RESULT_CLOSE' || ![st.battle.attackerId, st.battle.defenderId].includes(a.by)) {
      return 'It is not your turn.';
    }
  } else if (a.by !== rulesFor(st).rules.turn.controllerOf(st)) {
    return 'It is not your turn.';
  }

  switch (a.type) {
    case 'RECRUIT': return doRecruit(st, a);
    case 'MOVE': return doMove(st, a, false);
    case 'ATTACK': return doMove(st, a, true);
    case 'END_TURN':
      if (st.phase !== 'main') return 'Finish the current action first.';
      log(st, `${st.players[st.current].name} ends their turn.`);
      rulesFor(st).rules.turn.nextTurn(st, rulesFor(st));
      st.tilePlacedThisTurn = false;
      return null;
    case 'MINIGAME_RESULT': return doMinigame(st, a, false);
    case 'MINIGAME_SKIP': return doMinigame(st, a, true);
    case 'BATTLE_MOVE': case 'BATTLE_ATTACK': case 'BATTLE_HOLD':
    case 'BATTLE_END_TURN': case 'BATTLE_RETREAT': case 'BATTLE_AUTO': case 'BATTLE_RESULT_CLOSE':
      return doBattle(st, a);
    case 'PLACE_TILE':
      return applyPlaceTile(st, a);
    case 'BUILD':
      return doBuild(st, a);
    default: return 'Unknown action.';
  }
}

function doRecruit(st, a) {
  if (st.phase !== 'main') return 'Not available right now.';
  const t = st.territories[a.territory];
  if (!t || t.owner !== st.current) return 'You can only recruit in your own territories.';
  const R = rulesFor(st);
  if (!R.unitKeys.includes(a.unit)) return 'Unknown unit.';
  const n = Math.floor(a.count ?? 1);
  if (!(n >= 1 && n <= R.campaign.maxRecruitCount)) return 'Invalid amount.';
  const cost = unitCost(st, a.unit) * n;
  const p = st.players[st.current];
  if (p.gold < cost) return 'Not enough gold.';
  if (total(t.units) + n > R.maxGarrison) return `A territory can hold at most ${R.maxGarrison} units.`;
  p.gold -= cost;
  t.units[a.unit] += n;
  log(st, `${p.name} recruits ${n} ${R.units[a.unit].short} in ${tn(st, a.territory)}.`);
  return null;
}

function doBuild(st, a) {
  if (st.phase !== 'main') return 'Not available right now.';
  const t = st.territories[a.territory];
  if (!t || t.owner !== st.current) return 'You can only build in your own territories.';
  const R = rulesFor(st);
  const defs = R.buildings || R.data?.buildings || {};
  if (!defs || !Object.keys(defs).length) return 'Buildings are not available in this pack.';
  if (!Object.prototype.hasOwnProperty.call(defs, a.building)) return 'Unknown building.';
  const player = st.players[st.current];
  const territory = { ...t, terrain: meta(st, a.territory)?.terrain ?? t.terrain };
  const buildRules = R.rules?.buildings;
  const canBuild = buildRules?.canBuild || (() => null);
  const err = canBuild({ st, player, territory, buildingId: a.building, defs });
  if (err) return err;
  const def = defs[a.building];
  // Slot limit: each territory can hold at most maxBuildings buildings.
  if (R.config.maxBuildings !== undefined && (t.buildings ?? []).length >= R.config.maxBuildings) {
    return `A territory can hold at most ${R.config.maxBuildings} building(s).`;
  }
  for (const [res, amount] of Object.entries(def.cost ?? {})) {
    if (res === 'gold') player.gold -= amount;
    else {
      player.resources = player.resources || {};
      player.resources[res] = (player.resources[res] || 0) - amount;
    }
  }
  if (!Array.isArray(t.buildings)) t.buildings = [];
  t.buildings.push(a.building);
  log(st, `${player.name} builds ${def.name} in ${tn(st, a.territory)}.`);
  return null;
}

function doMove(st, a, isAttack) {
  if (st.phase !== 'main') return 'Not available right now.';
  const me = st.current;
  const F = st.territories[a.from];
  const T = st.territories[a.to];
  if (!F || !T) return 'Unknown territory.';
  if (F.owner !== me) return 'The source territory is not yours.';
  const movement = rulesFor(st).rules.movement;
  const mErr = movement.checkMove({ st, adjacent: neighborsOf(st, a.from).includes(String(a.to)) });
  if (mErr) return mErr;
  if (isAttack && T.owner === me) return 'You cannot attack your own territory.';
  if (!isAttack && T.owner !== me) return 'The destination is not yours.';
  const R = rulesFor(st);
  const u = cleanUnits(a.units, R);
  if (!u) return 'Invalid units.';
  const mv = movable(F);
  let sum = 0;
  for (const k of R.unitKeys) {
    if (u[k] > mv[k]) return `Not enough movable ${R.units[k].name}.`;
    sum += u[k];
  }
  if (sum < 1) return 'Select at least one unit.';
  if (sum >= total(F.units)) return 'Leave at least one unit behind.';
  const sendsMounted = u => R.unitKeys.some(k => u[k] > 0 && hasTrait(R, k, 'mounted'));
  const stormErr = movement.checkMove({ st, adjacent: true, sendsTrait: sendsMounted });
  if (stormErr) return stormErr;
  if (!isAttack && total(T.units) + sum > R.maxGarrison) return `A territory can hold at most ${R.maxGarrison} units.`;

  for (const k of R.unitKeys) F.units[k] -= u[k];
  const p = st.players[me];
  if (!isAttack) {
    for (const k of R.unitKeys) {
      T.units[k] += u[k];
      T.locked[k] += u[k];
    }
    log(st, `${p.name} moves ${fmtUnits(u, R)} from ${tn(st, a.from)} to ${tn(st, a.to)}.`);
    return null;
  }

  const queue = [];
  const targetMeta = territoryTraits(st, a.to);
  const miniRules = rulesFor(st).rules?.miniGames;
  for (const tr of miniRules?.triggers ?? []) if (tr.when(targetMeta)) queue.push(tr.game);
  st.pending = { from: a.from, to: a.to, attacker: me, units: u, queue, defHpMult: 1, attHpMult: 1, instant: false };
  log(st, `${p.name} attacks ${tn(st, a.to)} (${pn(st, T.owner)}) from ${tn(st, a.from)} with ${fmtUnits(u, R)}.`);
  advanceAttack(st);
  return null;
}
