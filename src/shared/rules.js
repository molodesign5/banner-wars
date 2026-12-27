// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

import {
  TERRITORIES, TB, REGIONS, UNITS, UNIT_KEYS, EVENTS, EVENT_CHANCE,
  PLAYER_COLORS, MAX_GARRISON,
} from './data.js';
import { GRID } from './mapgen.js';
import { rndInt, pick, shuffle } from './rng.js';
import { applyPlaceTile, generateHexMap } from './tiles.js';
export { DRAW_POOL, peekTileTemplate, generateHexMap } from './tiles.js';
import { rollEvent } from './events.js';
export { EFFECTS, rollEvent } from './events.js'
import { createCombatFlow } from './combatFlow.js';
import { deriveHexAdjacency } from './hex.js';

export const NEUTRAL = -1;
export const ADJ = GRID.adj;

export const total = u => u.i + u.c + u.a;
export const movable = t => ({ i: t.units.i - t.locked.i, c: t.units.c - t.locked.c, a: t.units.a - t.locked.a });
export const fmtUnits = u => UNIT_KEYS.filter(k => u[k] > 0).map(k => `${u[k]} ${UNITS[k].short}`).join(', ') || 'none';
export const unitCost = (st, k) => Math.max(1, UNITS[k].cost - st.modifiers.discount);

const zero = () => ({ i: 0, c: 0, a: 0 });
const pn = (st, id) => (id < 0 ? 'Neutral forces' : st.players[id].name);
const meta = (st, id) => (st?.territories?.[id]?.name ? st.territories[id] : TB[id]);
const neighborsOf = (st, id) => (st.adj?.[id] ?? ADJ[id] ?? []).map(String);
const tn = (st, id) => meta(st, id)?.name ?? id;
function log(st, msg) { st.log.push(msg); if (st.log.length > 120) st.log.shift(); }


const { advanceAttack, doMinigame, doBattle } = createCombatFlow({
  log,
  checkWin,
  meta,
  formatUnits: fmtUnits,
});

// ---------------------------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------------------------
/**
 * battleMode: 'manual' (tactical battles are played out) or 'auto' (every battle is auto-resolved
 * by the engine, chosen when the game starts). Mini-games still apply in both modes.
 */
export function createGame({
  players,
  seed,
  winPct = 0.6,
  maxRounds = 80,
  battleMode = 'manual',
  mapMode = 'classic',
}) {
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) | 0;
  const resolvedMapMode = mapMode === 'hex' ? 'hex' : 'classic';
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
      color: PLAYER_COLORS[i].hex,
      colorName: PLAYER_COLORS[i].name,
      ai: !!p.ai,
      gold: 12,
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
    },
    actionCount: 0,
  };

  if (resolvedMapMode === 'hex') {
    generateHexMap(st, 24, seed);
  } else {
    TERRITORIES.forEach((t, idx) => {
      const col = (idx % 6) - 2;
      const row = Math.floor(idx / 6) - 1;
      const q = t.q !== undefined ? t.q : col - Math.floor(row / 2);
      const r = t.r !== undefined ? t.r : row;
      st.territories[t.id] = { owner: NEUTRAL, units: zero(), locked: zero(), q, r };
    });
    st.adj = deriveHexAdjacency(st.territories);
  }

  const ids = shuffle(st.rng, Object.keys(st.territories));
  const P = st.players.length;
  const per = Math.floor(20 / P);
  ids.forEach((id, idx) => {
    const owner = idx < per * P ? Math.floor(idx / per) : NEUTRAL;
    const units = zero();
    if (owner >= 0) {
      units.i = 2;
    } else {
      units.i = 2 + rndInt(st.rng, 3);
      if (meta(st, id)?.fortress) units.a = 1;
    }
    st.territories[id] = {
      ...st.territories[id],
      owner,
      units,
      locked: zero(),
    };
  });

  st.order = shuffle(st.rng, st.players.map(p => p.id));
  st.orderIdx = 0;
  st.current = st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(ids.length * winPct)} territories to win.`);
  beginTurn(st);
  return st;
}

export function controllerOf(st) {
  if (st.phase === 'main') return st.current;
  if (st.phase === 'minigame') return st.pendingMinigame.player;
  if (st.phase === 'battle') return st.battle.turn === 'A' ? st.battle.attackerId : st.battle.defenderId;
  if (st.phase === 'battleResult') return st.battle.attackerId;
  return null;
}

export function computeIncome(st, pid) {
  const entries = Object.entries(st.territories);
  let base = 1;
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
  for (const r of REGIONS) {
    if (r.territories.every(id => st.territories[id]?.owner === pid)) {
      bonus += r.bonus;
    }
  }

  const alive = st.players.filter(p => p.alive);
  const avg = totalClaimed / Math.max(1, alive.length);
  const catchup = owned < avg * 0.5 ? 2 : 0;
  return { base, bonus, catchup, total: base + bonus + catchup };
}

function beginTurn(st) {
  const p = st.players[st.current];
  const inc = computeIncome(st, p.id);
  p.gold += inc.total;
  for (const t of Object.values(st.territories)) if (t.owner === p.id) t.locked = zero();
  const extra = [inc.bonus ? `region bonus ${inc.bonus}` : '', inc.catchup ? 'catch-up +2' : ''].filter(Boolean).join(', ');
  log(st, `Round ${st.round}: ${p.name} collects ${inc.total} gold${extra ? ` (${extra})` : ''}.`);
}

function nextTurn(st) {
  for (let guard = 0; guard < 64; guard++) {
    st.orderIdx++;
    if (st.orderIdx >= st.order.length) { if (!newRound(st)) return; }
    const pid = st.order[st.orderIdx];
    if (!st.players[pid].alive) continue;
    st.current = pid;
    beginTurn(st);
    return;
  }
}

function newRound(st) {
  st.round++;
  if (st.round > st.settings.maxRounds) { endByCap(st); return false; }
  st.order = shuffle(st.rng, st.players.filter(p => p.alive).map(p => p.id));
  st.orderIdx = 0;
  st.modifiers = { storm: false, discount: 0, incomeDelta: {} };
  rollEvent(st, log);
  return true;
}

function endByCap(st) {
  const counts = st.players.map(p => Object.values(st.territories).filter(t => t.owner === p.id).length);
  let best = 0;
  st.players.forEach((p, i) => { if (counts[i] > counts[best]) best = i; });
  st.winner = best; st.phase = 'gameover';
  log(st, `The round limit is reached. ${st.players[best].name} holds the most land and wins.`);
}

function checkWin(st) {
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

// ---------------------------------------------------------------------------------------------
// Random events (rolled once at the start of each round after the first)
// ---------------------------------------------------------------------------------------------
function removeUnits(t, n) {
  let left = n;
  for (const k of ['i', 'a', 'c']) {
    const take = Math.min(left, t.units[k]);
    t.units[k] -= take; left -= take;
  }
  for (const k of UNIT_KEYS) t.locked[k] = Math.min(t.locked[k], t.units[k]);
}

const EFFECTS = {
  raiders(st) {
    const c = TERRITORIES.filter(t => st.territories[t.id].owner >= 0 && total(st.territories[t.id].units) >= 3);
    if (!c.length) return null;
    const t = pick(st.rng, c), s = st.territories[t.id];
    const tot = total(s.units);
    const kill = Math.min(tot - 1, Math.max(1, Math.floor(tot * 0.3)));
    removeUnits(s, kill);
    return `Raiders hit ${t.name}; ${pn(st, s.owner)} loses ${kill} units.`;
  },
  harvest(st) {
    const r = pick(st.rng, REGIONS);
    st.modifiers.incomeDelta[r.id] = (st.modifiers.incomeDelta[r.id] || 0) + 1;
    return `${r.name} enjoys a bumper harvest: +1 income per territory this round.`;
  },
  drought(st) {
    const r = pick(st.rng, REGIONS);
    st.modifiers.incomeDelta[r.id] = (st.modifiers.incomeDelta[r.id] || 0) - 1;
    return `Drought strikes ${r.name}: \u22121 income per territory this round.`;
  },
  deserters(st) {
    const alive = st.players.filter(p => p.alive);
    const tot = id => TERRITORIES.reduce((n, t) => n + (st.territories[t.id].owner === id ? total(st.territories[t.id].units) : 0), 0);
    let top = alive[0];
    for (const p of alive) if (tot(p.id) > tot(top.id)) top = p;
    const mine = TERRITORIES.filter(t => st.territories[t.id].owner === top.id);
    let big = mine[0];
    for (const t of mine) if (total(st.territories[t.id].units) > total(st.territories[big.id].units)) big = t;
    const s = st.territories[big.id], n = total(s.units);
    const kill = Math.min(n - 1, Math.max(1, Math.floor(n * 0.1)));
    if (kill <= 0) return null;
    removeUnits(s, kill);
    return `Deserters slip away from ${big.name}: ${top.name} loses ${kill} units.`;
  },
  merchant(st) {
    st.modifiers.discount = 1;
    return 'A merchant caravan arrives: recruiting costs 1 less per unit this round.';
  },
  storm(st) {
    st.modifiers.storm = true;
    return 'A great storm rolls in: cavalry cannot move or attack this round.';
  },
  relief(st) {
    const alive = st.players.filter(p => p.alive);
    const cnt = p => TERRITORIES.filter(t => st.territories[t.id].owner === p.id).length;
    const min = Math.min(...alive.map(cnt));
    const p = pick(st.rng, alive.filter(x => cnt(x) === min));
    const mine = TERRITORIES.filter(t => st.territories[t.id].owner === p.id);
    if (!mine.length) return null;
    const t = pick(st.rng, mine);
    st.territories[t.id].units.i += 3;
    return `Volunteers rally to ${p.name}: +3 infantry appear in ${t.name}.`;
  },
};

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------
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
    if (a.type !== 'BATTLE_RESULT_CLOSE' || ![st.battle.attackerId, st.battle.defenderId].includes(a.by)) return 'It is not your turn.';
  } else if (a.by !== controllerOf(st)) return 'It is not your turn.';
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

function cleanUnits(u) {
  const out = {};
  for (const k of UNIT_KEYS) {
    const n = Number(u && u[k] !== undefined ? u[k] : 0);
    if (!Number.isInteger(n) || n < 0 || n > MAX_GARRISON) return null;
    out[k] = n;
  }
  return out;
}

function doRecruit(st, a) {
  if (st.phase !== 'main') return 'Not available right now.';
  const t = st.territories[a.territory];
  if (!t || t.owner !== st.current) return 'You can only recruit in your own territories.';
  if (!UNITS[a.unit]) return 'Unknown unit.';
  const n = Math.floor(a.count ?? 1);
  if (!(n >= 1 && n <= 20)) return 'Invalid amount.';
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
  const F = st.territories[a.from], T = st.territories[a.to];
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
    for (const k of UNIT_KEYS) { T.units[k] += u[k]; T.locked[k] += u[k]; }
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
