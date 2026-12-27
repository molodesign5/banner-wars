// Action dispatch and handlers for recruiting, moving, attacking, combat, and tile placement.

import { UNITS, UNIT_KEYS, MAX_GARRISON, CAMPAIGN } from '../data.js';
import { applyPlaceTile } from '../tiles.js';
import { createCombatFlow } from '../combatFlow.js';
import {
  cleanUnits, fmtUnits, log, meta, movable, neighborsOf, pn, tn, total, unitCost,
} from './helpers.js';
import { controllerOf } from './setup.js';
import { checkWin, nextTurn } from './turns.js';

const { advanceAttack, doMinigame, doBattle } = createCombatFlow({
  log,
  checkWin,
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
  } else if (a.by !== controllerOf(st)) {
    return 'It is not your turn.';
  }

  switch (a.type) {
    case 'RECRUIT': return doRecruit(st, a);
    case 'MOVE': return doMove(st, a, false);
    case 'ATTACK': return doMove(st, a, true);
    case 'END_TURN':
      if (st.phase !== 'main') return 'Finish the current action first.';
      log(st, `${st.players[st.current].name} ends their turn.`);
      nextTurn(st);
      st.tilePlacedThisTurn = false;
      return null;
    case 'MINIGAME_RESULT': return doMinigame(st, a, false);
    case 'MINIGAME_SKIP': return doMinigame(st, a, true);
    case 'BATTLE_MOVE': case 'BATTLE_ATTACK': case 'BATTLE_HOLD':
    case 'BATTLE_END_TURN': case 'BATTLE_RETREAT': case 'BATTLE_AUTO': case 'BATTLE_RESULT_CLOSE':
      return doBattle(st, a);
    case 'PLACE_TILE':
      return applyPlaceTile(st, a);
    default: return 'Unknown action.';
  }
}

function doRecruit(st, a) {
  if (st.phase !== 'main') return 'Not available right now.';
  const t = st.territories[a.territory];
  if (!t || t.owner !== st.current) return 'You can only recruit in your own territories.';
  if (!UNITS[a.unit]) return 'Unknown unit.';
  const n = Math.floor(a.count ?? 1);
  if (!(n >= 1 && n <= CAMPAIGN.maxRecruitCount)) return 'Invalid amount.';
  const cost = unitCost(st, a.unit) * n;
  const p = st.players[st.current];
  if (p.gold < cost) return 'Not enough gold.';
  if (total(t.units) + n > MAX_GARRISON) return `A territory can hold at most ${MAX_GARRISON} units.`;
  p.gold -= cost;
  t.units[a.unit] += n;
  log(st, `${p.name} recruits ${n} ${UNITS[a.unit].short} in ${tn(st, a.territory)}.`);
  return null;
}

function doMove(st, a, isAttack) {
  if (st.phase !== 'main') return 'Not available right now.';
  const me = st.current;
  const F = st.territories[a.from];
  const T = st.territories[a.to];
  if (!F || !T) return 'Unknown territory.';
  if (F.owner !== me) return 'The source territory is not yours.';
  if (!neighborsOf(st, a.from).includes(String(a.to))) return 'Those territories are not adjacent.';
  if (isAttack && T.owner === me) return 'You cannot attack your own territory.';
  if (!isAttack && T.owner !== me) return 'The destination is not yours.';
  const u = cleanUnits(a.units);
  if (!u) return 'Invalid units.';
  const mv = movable(F);
  let sum = 0;
  for (const k of UNIT_KEYS) {
    if (u[k] > mv[k]) return `Not enough movable ${UNITS[k].name}.`;
    sum += u[k];
  }
  if (sum < 1) return 'Select at least one unit.';
  if (sum >= total(F.units)) return 'Leave at least one unit behind.';
  if (st.modifiers.storm && u.c > 0) return 'A storm grounds the cavalry this round.';
  if (!isAttack && total(T.units) + sum > MAX_GARRISON) return `A territory can hold at most ${MAX_GARRISON} units.`;

  for (const k of UNIT_KEYS) F.units[k] -= u[k];
  const p = st.players[me];
  if (!isAttack) {
    for (const k of UNIT_KEYS) {
      T.units[k] += u[k];
      T.locked[k] += u[k];
    }
    log(st, `${p.name} moves ${fmtUnits(u)} from ${tn(st, a.from)} to ${tn(st, a.to)}.`);
    return null;
  }

  const queue = [];
  const targetMeta = meta(st, a.to);
  if (targetMeta.railway) queue.push('rail');
  if (targetMeta.fortress) queue.push('citadel');
  st.pending = { from: a.from, to: a.to, attacker: me, units: u, queue, defHpMult: 1, attHpMult: 1, instant: false };
  log(st, `${p.name} attacks ${tn(st, a.to)} (${pn(st, T.owner)}) from ${tn(st, a.from)} with ${fmtUnits(u)}.`);
  advanceAttack(st);
  return null;
}
