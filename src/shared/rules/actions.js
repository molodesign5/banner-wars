// Action dispatch and handlers for recruiting, moving, attacking, combat, and tile placement.

import { rulesFor, hasTrait } from '../packs/index.js';
import { applyPlaceTile } from '../tiles.js';
import { checkEndGame } from '../packs/base/rules/turn.js';
import { rollEvent } from '../events.js';
import { handleSetup } from './setupHandlers.js';
import { createCombatFlow } from '../combatFlow.js';
import { canRunAction, recordAction, advanceCursor } from '../engine/flowCursor.js';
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
  if (st.phase === 'setup') {
    const R = rulesFor(st);
    const err = handleSetup(st, action || {}, R);
    if (err) return { ok: false, error: err };
    if (R.flow?.endGame) checkEndGame(st, R);
    refreshCursorAlive(st);
    st.actionCount++;
    return { ok: true, state: st };
  }
  if (st.cursor?.section === 'mapTurn' && st.phase === 'main') {
    let flowResult;
    try { flowResult = applyFlowAction(st, action || {}); }
    catch (e) { return { ok: false, error: 'Internal flow error: ' + e.message }; }
    if (flowResult) { refreshCursorAlive(st); return flowResult; }
    if (rulesFor(st).flow?.endGame) checkEndGame(st, rulesFor(st));
    refreshCursorAlive(st);
    st.actionCount++;
    return { ok: true, state: st };
  }
  let err;
  try { err = handle(st, action || {}); } catch (e) { err = 'Internal error: ' + e.message; }
  if (err) return { ok: false, error: err };
  const R = rulesFor(st);
  if (R.flow?.endGame) checkEndGame(st, R);
  refreshCursorAlive(st);
  st.actionCount++;
  return { ok: true, state: st };
}

function applyFlowAction(st, a) {
  const R = rulesFor(st);
  const cursor = st.cursor;
  const phase = R.flow.mapTurn.phases[cursor.phaseIndex];
  const simultaneous = phase?.cadence === 'simultaneous';
  const isEnd = a.type === 'END_PHASE' || a.type === 'END_TURN';
  if (simultaneous) {
    const eligible = cursor.seats.filter(id => cursor.alive[id] !== false);
    if (!eligible.includes(a.by) || cursor.readySeats.includes(a.by)) return { ok: false, error: 'You have already submitted this phase.' };
  } else if (a.by !== cursor.activeSeat) return { ok: false, error: 'It is not your turn.' };

  if (isEnd) {
    const submittedCursor = cursor;
    const beforeRound = cursor.round;
    const beforeSeat = cursor.activeSeat;
    const next = advanceCursor(cursor, R, { seatId: a.by });
    const completedBarrier = simultaneous && eligibleAllReady(cursor, a.by);
    st.cursor = next;
    if (completedBarrier) flushPendingOrders(st, R, submittedCursor, next);
    syncFlowTurn(st, R, beforeSeat, beforeRound);
    syncCursorSeat(st);
    refreshCursorAlive(st);
    return { ok: true, state: st };
  }

  const gate = canRunAction(cursor, R, a);
  if (!gate.ok) return { ok: false, error: gate.error };
  if (simultaneous) {
    // Validate against this seat's previously staged purchases so its draft
    // budget cannot be overspent. The validation copy is discarded.
    const draft = structuredClone(st);
    draft.cursor = null;
    draft.current = a.by;
    for (const prior of cursor.pendingOrders[a.by] || []) {
      const err = handle(draft, prior);
      if (err) return { ok: false, error: err };
    }
    const err = handle(draft, a);
    if (err) return { ok: false, error: err };
    st.cursor = recordAction(cursor, R, a, a.by);
    return { ok: true, state: st };
  }

  const err = handle(st, a);
  if (err) return { ok: false, error: err };
  st.cursor = recordAction(cursor, R, a, a.by);
  if (Number.isInteger(phase.actionBudget) && st.cursor.actionsUsed >= phase.actionBudget) {
    const beforeRound = st.cursor.round;
    const beforeSeat = st.cursor.activeSeat;
    st.cursor = advanceCursor(st.cursor, R, { seatId: a.by });
    syncFlowTurn(st, R, beforeSeat, beforeRound);
    syncCursorSeat(st);
  }
  return { ok: true, state: st };
}

function eligibleAllReady(cursor, lastSeat) {
  const ready = new Set([...cursor.readySeats, lastSeat]);
  return cursor.seats.filter(id => cursor.alive[id] !== false).every(id => ready.has(id));
}

function syncCursorSeat(st) {
  if (st.cursor?.activeSeat !== undefined) st.current = st.cursor.activeSeat;
}

function flushPendingOrders(st, R, submittedCursor, nextCursor) {
  const cursor = submittedCursor;
  const orders = cursor.seats.flatMap(seat => (cursor.pendingOrders[seat] || []).map(action => ({ seat, action })))
    .sort((a, b) => a.seat - b.seat);
  st.cursor = null;
  for (const { seat, action } of orders) {
    if (st.phase !== 'main') break;
    st.current = seat;
    const err = handle(st, action);
    if (err) throw new Error(`Staged ${action.type} became invalid: ${err}`);
  }
  st.cursor = nextCursor;
}

function syncFlowTurn(st, R, beforeSeat, beforeRound) {
  if (!st.cursor) return;
  const roundChanged = st.cursor.round !== beforeRound;
  const seatChanged = st.cursor.activeSeat !== beforeSeat;
  if (roundChanged) {
    st.round = st.cursor.round;
    st.modifiers = { storm: false, discount: 0, incomeDelta: {} };
    try { rollEvent(st, log); } catch (e) { console.error('round event failed:', e); }
    if (st.round > (st.settings?.maxRounds || Infinity)) {
      const { endByCap } = R.rules.turn;
      if (typeof endByCap === 'function') endByCap(st);
    }
    // grant income to all alive players at round start
    const prevCurrent = st.current;
    for (const p of st.players) {
      if (!p.alive) continue;
      st.current = p.id;
      try { R.rules.turn.beginTurn(st, R); } catch (e) { console.error('beginTurn failed:', e); }
    }
    st.current = st.cursor.activeSeat;
  }
  st.current = st.cursor.activeSeat;
}

function refreshCursorAlive(st) {
  if (!st.cursor?.alive) return;
  for (const p of st.players) st.cursor.alive[p.id] = p.alive !== false;
}

function handle(st, a) {
  if (st.phase === 'battleResult') {
    if (a.type !== 'BATTLE_RESULT_CLOSE' || ![st.battle.attackerId, st.battle.defenderId].includes(a.by)) {
      return 'It is not your turn.';
    }
  } else if (a.by !== rulesFor(st).rules.turn.controllerOf(st, rulesFor(st))) {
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
    case 'BATTLE_END_TURN': case 'BATTLE_PASS': case 'BATTLE_RETREAT': case 'BATTLE_AUTO': case 'BATTLE_RESULT_CLOSE':
      return doBattle(st, a);
    case 'PLACE_TILE':
      return applyPlaceTile(st, a);
    case 'BUILD':
      return doBuild(st, a);
    case 'TRADE_BANK':
      return doTradeBank(st, a);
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
  const sendsMounted = u => R.unitKeys.some(k => (u?.[k] ?? 0) > 0 && hasTrait(R, k, 'mounted'));
  const stormErr = movement.checkMove({ st, adjacent: true, sendsTrait: sendsMounted, units: u });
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

function doTradeBank(st, a) {
  if (st.phase !== 'main') return 'Not available right now.';
  const R = rulesFor(st);
  const co = R.flow?.classicOptions || {};
  const ratio = co.bankTradeRatio || 0;
  if (!ratio) return 'Bank trading is not available.';
  const p = st.players[st.current];
  const give = a.give;
  const receive = a.receive;
  if (!give || !receive || give === receive) return 'Invalid trade.';
  const amt = Math.floor(a.amount ?? ratio);
  if (amt < ratio) return 'Invalid amount.';
  const recvAmt = Math.floor(amt / ratio);
  if (recvAmt < 1) return 'Invalid amount.';
  const getValue = (res) => res === 'gold' ? p.gold : (p.resources?.[res] || 0);
  const setValue = (res, val) => {
    if (res === 'gold') p.gold = val;
    else { p.resources = p.resources || {}; p.resources[res] = val; }
  };
  if (getValue(give) < amt) return 'Not enough to trade.';
  setValue(give, getValue(give) - amt);
  setValue(receive, getValue(receive) + recvAmt);
  log(st, `${p.name} trades ${amt} ${give} for ${recvAmt} ${receive} with the bank.`);
  return null;
}

export function projectPending(state, viewerSeat) {
  if (!state?.cursor?.pendingOrders) return state;
  const cursor = state.cursor;
  const R = rulesFor(state);
  const phase = R.flow?.mapTurn?.phases?.[cursor.phaseIndex];
  if (phase?.cadence !== 'simultaneous') return state;
  const revealed = (cursor.seats || []).every(id => (cursor.readySeats || []).includes(id));
  const hotseat = viewerSeat == null;
  const pendingOrders = (revealed || hotseat)
    ? cursor.pendingOrders
    : Object.fromEntries(Object.entries(cursor.pendingOrders).filter(([seat]) => Number(seat) === viewerSeat));
  const clone = structuredClone(state);
  clone.cursor = null;
  const seatsToApply = (revealed || hotseat) ? (cursor.seats || []) : [viewerSeat];
  for (const seat of seatsToApply) {
    for (const action of (cursor.pendingOrders?.[seat] || [])) {
      clone.current = seat;
      const err = handle(clone, { ...action, by: seat });
      if (err) break;
    }
  }
  clone.cursor = { ...cursor, pendingOrders };
  return clone;
}
