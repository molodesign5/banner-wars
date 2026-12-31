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

  let bonus = 0;
  for (const r of R.regions) {
    if (r.territories.every(id => st.territories[id]?.owner === pid)) {
      bonus += r.bonus;
    }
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

function endByCap(st) {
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
  mapMode = 'classic',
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
      mapMode: resolvedMapMode,
      pack: { id: R.id, version: R.version, hash: R.hash },
    },
    actionCount: 0,
  };

  const setupSteps = R.flow?.setupSteps || [];
  const isSetup = Array.isArray(setupSteps) && setupSteps.length > 0;

  if (isSetup) {
    st.territories = {};
    st.adj = {};
    st.phase = 'setup';
    st.stage = 'setup';
    st.setupPool = structuredClone(setupSteps[0].pool || {});
    const unitsPerPlayer = setupSteps[1]?.unitsPerPlayer || {};
    st.setupUnits = st.players.map(() => ({ ...unitsPerPlayer }));
    st.current = 0;
    st.order = st.players.map(p => p.id);
    st.orderIdx = 0;
    st.cursor = {
      section: 'setup', stage: 'setup', stepIndex: 0, phaseIndex: 0,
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
      st.territories[t.id] = { owner: NEUTRAL, units: zero(R), locked: zero(R), q: t.q, r: t.r, ...(hasBuildings ? { buildings: [] } : {}) };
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
  st.current = st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(ids.length * winPct)} territories to win.`);
  beginTurn(st, R);
  return st;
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
