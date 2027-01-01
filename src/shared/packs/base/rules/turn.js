// Turn rules for the base pack: starting armies, ownership, income, turn and
// round progression, and the win/elimination checks.
// (Former src/shared/rules/setup.js + src/shared/rules/turns.js.)

// Turn progression, income calculation, round rollover, and win/elimination checks.

import { rndInt, shuffle } from '../../../rng.js';
import { rollEvent } from '../../../events.js';
import { NEUTRAL, log, meta, zero } from '../../../rules/helpers.js';

/**
 * @param {any} st
 * @param {number} pid
 * @returns {{ base: number, bonus: number, catchup: number, total: number }}
 */
export function computeIncome(st, pid, R) {
  const CAMPAIGN = R.campaign;
  const entries = Object.entries(st.territories);
  let base = CAMPAIGN.baseIncome;
  let owned = 0;
  let totalClaimed = 0;

  for (const [id, s] of entries) {
    if (s.owner >= 0) totalClaimed++;
    if (s.owner !== pid) continue;
    owned++;
    const info = meta(st, id);
    const delta = info?.region ? (st.modifiers.incomeDelta[info.region] || 0) : 0;
    base += Math.max(0, (info?.income ?? 1) + delta);
  }

  const co = R.flow?.classicOptions || {};
  const mode = co.reinforceBonusMode || 'full_region';
  let bonus = 0;
  for (const r of R.regions) {
    const owned = r.territories.filter(id => st.territories[id]?.owner === pid).length;
    const total = r.territories.length || 1;
    let qualifies = false;
    if (mode === 'full_region') qualifies = owned === total;
    else if (mode === 'region_majority') qualifies = owned > total / 2;
    else if (mode === 'connected_capital') {
      qualifies = owned > total / 2 && r.territories.some(id => st.territories[id]?.owner === pid && (st.territories[id]?.fortress || st.territories[id]?.terrain === 'fortress'));
    }
    if (qualifies) bonus += r.bonus;
  }

  const alive = st.players.filter(p => p.alive);
  const avg = totalClaimed / Math.max(1, alive.length);
  const catchup = owned < avg * CAMPAIGN.catchupThreshold ? CAMPAIGN.catchupBonus : 0;
  return { base, bonus, catchup, total: base + bonus + catchup };
}

/**
 * @param {any} st
 * @returns {void}
 */
export function beginTurn(st, R) {
  const p = st.players[st.current];
  const co = R.flow?.classicOptions || {};
  const upkeep = co.upkeepPerUnit || {};
  let cost = 0;
  for (const [id, t] of Object.entries(st.territories)) {
    if (t.owner !== p.id) continue;
    for (const [unit, n] of Object.entries(t.units || {})) {
      cost += (n || 0) * (upkeep[unit] || 0);
    }
  }
  if (cost > 0) {
    if (p.gold >= cost) {
      p.gold -= cost;
    } else {
      const shortfall = cost - p.gold;
      p.gold = 0;
      const cb = R.rules?.turn?.onUpkeepShortfall;
      if (typeof cb === 'function') cb(st, p.id, shortfall, R);
      else {
        // default deterministic disbanding: remove units from owned territories
        let remaining = shortfall;
        outer: for (const [id, t] of Object.entries(st.territories)) {
          if (t.owner !== p.id) continue;
          for (const unit of Object.keys(t.units || {})) {
            while (remaining > 0 && (t.units[unit] || 0) > 0) {
              t.units[unit] -= 1;
              remaining -= (upkeep[unit] || 1);
              if (remaining <= 0) break outer;
            }
          }
        }
      }
    }
  }
  const inc = computeIncome(st, p.id, R);
  p.gold += inc.total;
  for (const t of Object.values(st.territories)) {
    if (t.owner === p.id) t.locked = zero(R);
  }
  const extra = [
    inc.bonus ? `region bonus ${inc.bonus}` : '',
    inc.catchup ? `catch-up +${inc.catchup}` : '',
  ].filter(Boolean).join(', ');
  log(st, `Round ${st.round}: ${p.name} collects ${inc.total} gold${extra ? ` (${extra})` : ''}.`);
}

/**
 * @param {any} st
 * @returns {void}
 */
export function nextTurn(st, R) {
  for (let guard = 0; guard < 64; guard++) {
    st.orderIdx++;
    if (st.orderIdx >= st.order.length) {
      if (!newRound(st)) return;
    }
    const pid = st.order[st.orderIdx];
    if (!st.players[pid].alive) continue;
    st.current = pid;
    beginTurn(st, R);
    return;
  }
}

function newRound(st) {
  st.round++;
  if (st.round > st.settings.maxRounds) {
    endByCap(st);
    return false;
  }
  st.order = shuffle(st.rng, st.players.filter(p => p.alive).map(p => p.id));
  st.orderIdx = 0;
  st.modifiers = { storm: false, discount: 0, incomeDelta: {} };
  rollEvent(st, log);
  return true;
}

export function endByCap(st) {
  const counts = st.players.map(p =>
    Object.values(st.territories).filter(t => t.owner === p.id).length);
  let best = 0;
  st.players.forEach((p, i) => {
    if (counts[i] > counts[best]) best = i;
  });
  st.winner = best;
  st.phase = 'gameover';
  log(st, `The round limit is reached. ${st.players[best].name} holds the most land and wins.`);
}

/**
 * @param {any} st
 * @returns {void}
 */
export function checkWin(st) {
  const entries = Object.values(st.territories);
  const counts = new Array(st.players.length).fill(0);
  for (const t of entries) {
    if (t.owner >= 0) counts[t.owner]++;
  }
  st.players.forEach((p, i) => {
    if (p.alive && counts[i] === 0) {
      p.alive = false;
      log(st, `${p.name} has been eliminated!`);
    }
  });
  const alive = st.players.filter(p => p.alive);
  const need = Math.ceil(entries.length * st.settings.winPct);
  const top = alive.find(p => counts[p.id] >= need);
  if (alive.length <= 1 || top) {
    const w = top || alive[0];
    st.winner = w.id;
    st.phase = 'gameover';
    log(st, `${w.name} wins the war!`);
  }
}

// Initial game creation and active-controller lookup.

import { generateHexMap } from '../../../tiles.js';
import { usesCustomMapFlow, createCursor } from '../../../engine/flowCursor.js';
import { applyClassicHexLayout, deriveHexAdjacency } from '../../../hex.js';

/**
 * battleMode: 'manual' (tactical battles are played out) or 'auto' (every battle is auto-resolved
 * by the engine, chosen when the game starts). Mini-games still apply in both modes.
 */
/**
 * @param {any} opts
 * @returns {any}
 */
export function createGame({
  players,
  seed,
  winPct,
  maxRounds,
  battleMode = 'manual',
  diceSplitMode = 'auto',
  mapMode = 'classic',
  buildMap,
  placeUnits,
  pack = 'base',
}, R) {
  if (!R) throw new Error('createGame needs the active pack data.');
  if (pack?.hash && pack.hash !== R.hash) throw new Error(`This game uses a different version of the "${R.name}" rules.`);
  const CAMPAIGN = R.campaign;
  if (winPct === undefined) winPct = CAMPAIGN.defaultWinPct;
  if (maxRounds === undefined) maxRounds = CAMPAIGN.defaultMaxRounds;
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) | 0;
  const resolvedMapMode = mapMode === 'hex' ? 'hex' : 'classic';
  const hasBuildings = !!(R.buildings && Object.keys(R.buildings).length);
  const st = {
    v: 1,
    seed,
    rng: { s: seed },
    round: 1,
    phase: 'main',
    current: 0,
    order: [],
    orderIdx: 0,
    players: players.map((p, i) => ({
      id: i,
      name: p.name || `Player ${i + 1}`,
      color: R.colors[i].hex,
      colorName: R.colors[i].name,
      ai: !!p.ai,
      gold: CAMPAIGN.startingGold,
      alive: true,
    })),
    territories: {},
    tilePlacedThisTurn: false,
    modifiers: { storm: false, discount: 0, incomeDelta: {} },
    event: null,
    pending: null,
    pendingMinigame: null,
    battle: null,
    log: [],
    winner: null,
    settings: {
      winPct,
      maxRounds,
      battleMode: battleMode === 'auto' ? 'auto' : 'manual',
      diceSplitMode: diceSplitMode === 'manual' ? 'manual' : 'auto',
      mapMode: resolvedMapMode,
      pack: { id: R.id, version: R.version, hash: R.hash },
    },
    actionCount: 0,
  };

  const allSteps = R.flow?.setupSteps || [];
  const setupSteps = allSteps.filter(step => {
    const isHex = step.allowedActions?.includes('PLACE_HEX');
    const isUnit = step.allowedActions?.includes('PLACE_INITIAL_UNIT');
    if (isHex && buildMap !== 'players') return false;
    if (isUnit && placeUnits !== 'players') return false;
    return true;
  });
  const isSetup = Array.isArray(setupSteps) && setupSteps.length > 0;

  const hasBuildMap = setupSteps.some(s => s.allowedActions?.includes('PLACE_HEX'));
  if (isSetup && !hasBuildMap) {
    // Auto-generate the map, then run unit placement setup on top of it.
    if (resolvedMapMode === 'hex') {
      generateHexMap(st, CAMPAIGN.hexTiles, seed);
      for (const t of Object.values(st.territories)) {
        if (t.owner == null || t.owner < 0) {
          t.units = zero(R);
          t.units[R.roles.basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
          if (R.roles.ranged && t.fortress) t.units[R.roles.ranged] = 1;
          t.locked = zero(R);
        }
      }
    } else {
      applyClassicHexLayout(R.territories).forEach((t) => {
        st.territories[t.id] = {
          owner: NEUTRAL, units: zero(R), locked: zero(R), q: t.q, r: t.r,
          hexSprite: t.fortress ? 'hexRuins' : t.railway ? 'hexFarmland' : t.terrain === 'river' ? 'hexLake' : t.hexSprite,
          ...(hasBuildings ? { buildings: [] } : {}),
        };
      });
      st.adj = deriveHexAdjacency(st.territories);
      for (const t of Object.values(st.territories)) {
        if (t.owner == null || t.owner < 0) {
          t.units = zero(R);
          t.units[R.roles.basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
          if (R.roles.ranged && (t.fortress || t.terrain === 'fortress' || t.hex === 'fortress')) t.units[R.roles.ranged] = 1;
          t.locked = zero(R);
        }
      }
    }
  }
  if (isSetup) {
    if (hasBuildMap) { st.territories = {}; st.adj = {}; }
    else { /* keep generated map */ if (!st.adj) st.adj = {}; }
    st.phase = 'setup';
    st.stage = 'setup';
    st.setupSteps = structuredClone(allSteps);
    const poolStep = setupSteps.find(s => s.pool);
    st.setupPool = poolStep ? structuredClone(poolStep.pool || {}) : null;
    const unitsStep = setupSteps.find(s => s.unitsPerPlayer);
    const unitsPerPlayer = unitsStep?.unitsPerPlayer || {};
    st.setupUnits = unitsStep ? st.players.map(() => ({ ...unitsPerPlayer })) : null;
    st.current = 0;
    st.order = st.players.map(p => p.id);
    st.orderIdx = 0;
    const firstActiveIndex = allSteps.findIndex(s => setupSteps.includes(s));
    st.cursor = {
      section: 'setup', stage: 'setup', stepIndex: firstActiveIndex >= 0 ? firstActiveIndex : 0, phaseIndex: 0,
      round: 1, activeSeat: 0, snakeDir: 1, actionsUsed: 0,
      seats: st.players.map(p => p.id),
      alive: Object.fromEntries(st.players.map(p => [p.id, p.alive !== false])),
      seatOrder: st.players.map(p => p.id), seatOrderIndex: 0,
      actedSeats: [], readySeats: [], pendingOrders: {},
    };
    log(st, 'Setup begins.');
    return st;
  }

  if (resolvedMapMode === 'hex') {
    generateHexMap(st, CAMPAIGN.hexTiles, seed);
  } else {
    applyClassicHexLayout(R.territories).forEach((t) => {
      st.territories[t.id] = {
        owner: NEUTRAL, units: zero(R), locked: zero(R), q: t.q, r: t.r,
        hexSprite: t.fortress ? 'hexRuins' : t.railway ? 'hexFarmland' : t.terrain === 'river' ? 'hexLake' : t.hexSprite,
        ...(hasBuildings ? { buildings: [] } : {}),
      };
    });
    st.adj = deriveHexAdjacency(st.territories);
  }

  if (st.phase === 'setup') return st;

  const ids = shuffle(st.rng, Object.keys(st.territories));
  const P = st.players.length;
  const per = Math.floor(CAMPAIGN.startingTerritories / P);
  ids.forEach((id, idx) => {
    const owner = idx < per * P ? Math.floor(idx / per) : NEUTRAL;
    const units = zero(R);
    const { basic, ranged } = R.roles;
    if (owner >= 0) {
      units[basic] = CAMPAIGN.startingUnits;
    } else {
      units[basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
      if (ranged && meta(st, id)?.fortress) units[ranged] = 1;
    }
    st.territories[id] = {
      ...st.territories[id],
      owner,
      units,
      locked: zero(R),
      ...(hasBuildings && st.territories[id]?.buildings === undefined ? { buildings: [] } : {}),
    };
  });

  st.order = shuffle(st.rng, st.players.map(p => p.id));
  st.orderIdx = 0;
  st.current = usesCustomMapFlow(R) ? 0 : st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(ids.length * winPct)} territories to win.`);
  if (usesCustomMapFlow(R)) {
    st.cursor = createCursor(R, st, 'mapTurn');
    st.cursor.stage = 'main';
    st.cursor.phaseIndex = 0;
    st.cursor.round = 1;
    st.cursor.activeSeat = 0;
    st.cursor.actionsUsed = 0;
    st.cursor.readySeats = [];
    st.phase = 'main';
  }
  beginTurn(st, R);
  return st;
}

export function computeScore(st, seat, R) {
  const eg = R.flow?.endGame || {};
  const scoring = eg.scoring || [];
  let score = 0;
  const owned = Object.values(st.territories).filter(t => t.owner === seat);
  for (const s of scoring) {
    if (s.metric === 'territories') score += owned.length * (s.weight || 1);
    else if (s.metric === 'fortresses') score += owned.filter(t => t.fortress || t.terrain === 'fortress' || t.hex === 'fortress').length * (s.weight || 1);
    else if (s.metric === 'buildings') score += owned.reduce((a, t) => a + (t.buildings?.length || 0), 0) * (s.weight || 1);
    else if (s.metric === 'gold_per') score += Math.floor((st.players[seat]?.gold || 0) / (s.divisor || 1)) * (s.weight || 1);
  }
  // victory_points metric
  const vp = (eg.scoring || []).some(s => s.metric === 'victory_points');
  return score;
}

export function checkEndGame(st, R) {
  if (st.phase === 'gameover') return false;
  const eg = R.flow?.endGame;
  if (!eg || !Array.isArray(eg.conditions)) return false;
  const totalTerr = Object.keys(st.territories).length || 1;
  const scores = st.players.map((_, i) => computeScore(st, i, R));
  for (const cond of eg.conditions) {
    let match = false;
    let winnerSeat = null;
    const ratio = st.settings?.winPct ?? cond.ratio ?? 0.6;
    if (cond.type === 'territory_ratio') {
      const need = Math.ceil(totalTerr * ratio);
      const idx = st.players.findIndex((_, i) => Object.values(st.territories).filter(t => t.owner === i).length >= need);
      if (idx >= 0) { match = true; winnerSeat = idx; }
    } else if (cond.type === 'last_standing') {
      if (st.phase !== 'setup') {
        const aliveSeats = st.players.map((_, i) => Object.values(st.territories).some(t => t.owner === i)).filter(Boolean).length;
        if (aliveSeats === 1) {
          match = true;
          winnerSeat = st.players.findIndex((_, i) => Object.values(st.territories).some(t => t.owner === i));
        }
      }
    } else if (cond.type === 'max_rounds') {
      const currentRound = st.cursor?.round || st.round || 1;
      if (currentRound > (cond.rounds || 0)) {
        match = true;
        // winner by territory counts
        const counts = st.players.map((_, i) => Object.values(st.territories).filter(t => t.owner === i).length);
        let best = 0;
        st.players.forEach((_, i) => { if (counts[i] > counts[best]) best = i; });
        winnerSeat = best;
      }
    } else if (cond.type === 'victory_points') {
      if ((cond.target || 0) > 0) {
        const idx = scores.findIndex(s => s >= cond.target);
        if (idx >= 0) { match = true; winnerSeat = idx; }
      }
    } else if (cond.type === 'custom') {
      match = R.rules?.turn?.checkEndGame?.(st) === true;
    }
    if (match) {
      if (winnerSeat === null) {
        const tieBreakers = eg.tieBreakers || [];
        const standings = st.players.map((_, i) => ({ seat: i, score: scores[i] }));
        standings.sort((a, b) => {
          for (const tb of tieBreakers) {
            let va, vb;
            if (tb === 'victory_points') { va = scores[a.seat]; vb = scores[b.seat]; }
            else if (tb === 'territories') { va = Object.values(st.territories).filter(t=>t.owner===a.seat).length; vb = Object.values(st.territories).filter(t=>t.owner===b.seat).length; }
            else if (tb === 'total_units') { va = Object.values(st.territories).filter(t=>t.owner===a.seat).reduce((x,t)=>x+Object.values(t.units||{}).reduce((y,z)=>y+z,0),0); vb = Object.values(st.territories).filter(t=>t.owner===b.seat).reduce((x,t)=>x+Object.values(t.units||{}).reduce((y,z)=>y+z,0),0); }
            else if (tb === 'gold') { va = st.players[a.seat]?.gold || 0; vb = st.players[b.seat]?.gold || 0; }
            else { va = 0; vb = 0; }
            if (vb !== va) return vb - va;
          }
          return a.seat - b.seat;
        });
        winnerSeat = standings[0].seat;
      }
      st.winner = winnerSeat;
      st.phase = 'gameover';
      if (st.cursor) st.cursor.stage = 'gameover';
      st.outcome = { reason: cond.type };
      return true;
    }
  }
  return false;
}

export function onGameStart(st, R) {
  if (!st.order || !st.order.length) st.order = st.players.map(p => p.id);
  st.orderIdx = 0;
  st.current = st.order[0];
  beginTurn(st, R);
}

/**
 * @param {any} st
 * @returns {number | null}
 */
export function controllerOf(st, R) {
  if (st.cursor?.stage === 'setup') return st.cursor.activeSeat;
  if (st.cursor?.section === 'mapTurn' && st.phase === 'main') {
    const phase = R?.flow?.mapTurn?.phases?.[st.cursor.phaseIndex];
    if (phase?.cadence === 'simultaneous') {
      return st.cursor.seats.find(id => st.cursor.alive[id] !== false && !st.cursor.readySeats.includes(id)) ?? null;
    }
    return st.cursor.activeSeat;
  }
  if (st.phase === 'main') return st.current;
  if (st.phase === 'minigame') return st.pendingMinigame.player;
  if (st.phase === 'battle') return st.battle.turn === 'A' ? st.battle.attackerId : st.battle.defenderId;
  if (st.phase === 'battleResult') return st.battle.attackerId;
  return null;
}
