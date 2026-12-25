// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

import {
  TERRITORIES, TB, REGIONS, REGION_BY_ID, UNITS, UNIT_KEYS, EVENTS, EVENT_CHANCE,
  PLAYER_COLORS, MAX_GARRISON,
} from './data.js';
import { GRID } from './mapgen.js';
import { rnd, rndInt, pick, shuffle } from './rng.js';
import * as B from './battle.js';
import { simulate, rewardOf, cleanInputs } from './minigames.js';
import { deriveHexAdjacency, hexKey, openPlacementSlots, isValidPlacement } from './hex.js';

export const NEUTRAL = -1;
export const ADJ = GRID.adj;

export const total = u => u.i + u.c + u.a;
export const movable = t => ({ i: t.units.i - t.locked.i, c: t.units.c - t.locked.c, a: t.units.a - t.locked.a });
export const fmtUnits = u => UNIT_KEYS.filter(k => u[k] > 0).map(k => `${u[k]} ${UNITS[k].short}`).join(', ') || 'none';
export const unitCost = (st, k) => Math.max(1, UNITS[k].cost - st.modifiers.discount);

const zero = () => ({ i: 0, c: 0, a: 0 });
const pn = (st, id) => (id < 0 ? 'Neutral forces' : st.players[id].name);
const tn = id => TB[id].name;
function log(st, msg) { st.log.push(msg); if (st.log.length > 120) st.log.shift(); }

// ---------------------------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------------------------
/**
 * battleMode: 'manual' (tactical battles are played out) or 'auto' (every battle is auto-resolved
 * by the engine, chosen when the game starts). Mini-games still apply in both modes.
 */
export function createGame({ players, seed, winPct = 0.6, maxRounds = 80, battleMode = 'manual' }) {
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) | 0;
  const st = {
    v: 1, seed, rng: { s: seed },
    round: 1, phase: 'main', current: 0, order: [], orderIdx: 0,
    players: players.map((p, i) => ({
      id: i, name: p.name || `Player ${i + 1}`, color: PLAYER_COLORS[i].hex,
      colorName: PLAYER_COLORS[i].name, ai: !!p.ai, gold: 12, alive: true,
    })),
    territories: {},
    modifiers: { storm: false, discount: 0, incomeDelta: {} },
    event: null, pending: null, pendingMinigame: null, battle: null,
    log: [], winner: null, settings: { winPct, maxRounds, battleMode: battleMode === 'auto' ? 'auto' : 'manual' }, actionCount: 0,
  };
  const ids = shuffle(st.rng, TERRITORIES.map(t => t.id));
  const P = st.players.length;
  const per = Math.floor(20 / P);
  ids.forEach((id, idx) => {
    const owner = idx < per * P ? Math.floor(idx / per) : NEUTRAL;
    const units = zero();
    if (owner >= 0) units.i = 2;
    else { units.i = 2 + rndInt(st.rng, 3); if (TB[id].fortress) units.a = 1; }
    st.territories[id] = { owner, units, locked: zero() };
  });
  st.order = shuffle(st.rng, st.players.map(p => p.id));
  st.orderIdx = 0;
  st.current = st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(TERRITORIES.length * winPct)} territories to win.`);
  beginTurn(st);
  return st;
}

export function controllerOf(st) {
  if (st.phase === 'main') return st.current;
  if (st.phase === 'minigame') return st.pendingMinigame.player;
  if (st.phase === 'battle') return st.battle.turn === 'A' ? st.battle.attackerId : st.battle.defenderId;
  return null;
}

export function computeIncome(st, pid) {
  let base = 1, owned = 0;
  for (const t of TERRITORIES) {
    if (st.territories[t.id].owner !== pid) continue;
    owned++;
    base += Math.max(0, t.income + (st.modifiers.incomeDelta[t.region] || 0));
  }
  let bonus = 0;
  for (const r of REGIONS) if (r.territories.every(id => st.territories[id].owner === pid)) bonus += r.bonus;
  const alive = st.players.filter(p => p.alive);
  const avg = TERRITORIES.filter(t => st.territories[t.id].owner >= 0).length / Math.max(1, alive.length);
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
  rollEvent(st);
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
  const counts = new Array(st.players.length).fill(0);
  for (const t of Object.values(st.territories)) if (t.owner >= 0) counts[t.owner]++;
  st.players.forEach((p, i) => {
    if (p.alive && counts[i] === 0) { p.alive = false; log(st, `${p.name} has been eliminated!`); }
  });
  const alive = st.players.filter(p => p.alive);
  const need = Math.ceil(TERRITORIES.length * st.settings.winPct);
  const top = alive.find(p => counts[p.id] >= need);
  if (alive.length <= 1 || top) {
    const w = top || alive[0];
    st.winner = w.id; st.phase = 'gameover';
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

function rollEvent(st) {
  st.event = null;
  if (rnd(st.rng) > EVENT_CHANCE) return;
  const sum = EVENTS.reduce((s, e) => s + e.weight, 0);
  let r = rnd(st.rng) * sum, ev = EVENTS[EVENTS.length - 1];
  for (const e of EVENTS) { r -= e.weight; if (r < 0) { ev = e; break; } }
  const text = EFFECTS[ev.id](st);
  if (!text) return;
  st.event = { id: ev.id, title: ev.title, text };
  log(st, `Event \u2014 ${ev.title}: ${text}`);
}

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
  if (a.by !== controllerOf(st)) return 'It is not your turn.';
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
    case 'BATTLE_END_TURN': case 'BATTLE_RETREAT': case 'BATTLE_AUTO':
      return doBattle(st, a);
    case 'PLACE_TILE':
      return applyPlaceTile(st, action);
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
  log(st, `${p.name} recruits ${n} ${UNITS[a.unit].short} in ${tn(a.territory)}.`);
  return null;
}

function doMove(st, a, isAttack) {
  if (st.phase !== 'main') return 'Not available right now.';
  const me = st.current;
  const F = st.territories[a.from], T = st.territories[a.to];
  if (!F || !T) return 'Unknown territory.';
  if (F.owner !== me) return 'The source territory is not yours.';
  if (!ADJ[a.from].includes(a.to)) return 'Those territories are not adjacent.';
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
    log(st, `${p.name} moves ${fmtUnits(u)} from ${tn(a.from)} to ${tn(a.to)}.`);
    return null;
  }
  const queue = [];
  if (TB[a.to].railway) queue.push('rail');
  if (TB[a.to].fortress) queue.push('citadel');
  st.pending = { from: a.from, to: a.to, attacker: me, units: u, queue, defHpMult: 1, attHpMult: 1, instant: false };
  log(st, `${p.name} attacks ${tn(a.to)} (${pn(st, T.owner)}) from ${tn(a.from)} with ${fmtUnits(u)}.`);
  advanceAttack(st);
  return null;
}

function advanceAttack(st) {
  const pd = st.pending;
  if (pd.queue.length) {
    st.phase = 'minigame';
    st.pendingMinigame = { game: pd.queue[0], seed: rndInt(st.rng, 2 ** 31), player: pd.attacker };
    return;
  }
  st.pendingMinigame = null;
  if (pd.instant) { capture(st, pd.units); return; }
  startBattle(st);
}

function doMinigame(st, a, skip) {
  if (st.phase !== 'minigame') return 'No mini-game is waiting.';
  const mg = st.pendingMinigame, pd = st.pending;
  const me = st.players[pd.attacker];
  if (skip) {
    log(st, `${me.name} skips ${mg.game === 'rail' ? 'Rail Dash' : 'Citadel Raid'}.`);
  } else {
    const inputs = cleanInputs(a.inputs);
    if (!inputs) return 'Invalid input log.';
    const res = simulate(mg.game, mg.seed, inputs);
    const rw = rewardOf(mg.game, res);
    const tier = rw.tier;
    if (mg.game === 'rail') {
      const defOwner = st.territories[pd.to].owner;
      let stolen = 0;
      if (defOwner >= 0) { stolen = Math.min(rw.gold, st.players[defOwner].gold); st.players[defOwner].gold -= stolen; }
      me.gold += rw.gold;
      log(st, `Rail Dash (${tier}): ${me.name} seizes ${rw.gold} gold from the supply train${stolen ? `, ${stolen} of it from ${pn(st, defOwner)}` : ''}.`);
    } else if (rw.instant) {
      pd.instant = true;
      log(st, `Citadel Raid (perfect): the gates are opened from inside!`);
    } else if (rw.defHpMult < 1) {
      pd.defHpMult = rw.defHpMult;
      log(st, `Citadel Raid (good): the garrison is shaken (\u221230% strength).`);
    } else {
      pd.attHpMult = rw.attHpMult;
      log(st, `Citadel Raid (failed): the raiders are battered (\u221215% strength).`);
    }
  }
  pd.queue.shift();
  if (pd.instant) pd.queue = [];
  st.pendingMinigame = null;
  advanceAttack(st);
  return null;
}

function startBattle(st) {
  const pd = st.pending, T = st.territories[pd.to];
  const b = B.createBattle({
    attacker: pd.units, defender: T.units, terrain: TB[pd.to].terrain, fortress: TB[pd.to].fortress,
    seed: rndInt(st.rng, 2 ** 31), attHpMult: pd.attHpMult, defHpMult: pd.defHpMult,
    attackerId: pd.attacker, defenderId: T.owner, territory: pd.to, from: pd.from,
    names: { A: st.players[pd.attacker].name, D: pn(st, T.owner) },
  });
  st.battle = b;
  if (st.settings.battleMode === 'auto') {
    // chosen at game start: the engine plays both sides, deterministically, and applies the result
    const before = { A: total(pd.units), D: total(T.units) };
    B.autoResolve(b);
    const sa = B.survivors(b, 'A'), sd = B.survivors(b, 'D');
    log(st, `Battle at ${tn(pd.to)} resolved automatically: attackers lose ${before.A - total(sa)}, defenders lose ${before.D - total(sd)}.`);
    finishBattle(st);
    return;
  }
  st.phase = 'battle';
}

function capture(st, units) {
  const pd = st.pending, T = st.territories[pd.to];
  const prev = T.owner;
  T.owner = pd.attacker;
  T.units = { ...units };
  T.locked = { ...units };
  log(st, `${st.players[pd.attacker].name} captures ${tn(pd.to)}${prev >= 0 ? ` from ${pn(st, prev)}` : ''}.`);
  st.pending = null; st.battle = null; st.pendingMinigame = null;
  st.phase = 'main';
  checkWin(st);
}

function doBattle(st, a) {
  if (st.phase !== 'battle') return 'No battle is in progress.';
  const b = st.battle;
  let err = null;
  switch (a.type) {
    case 'BATTLE_MOVE': err = B.perform(b, { type: 'move', stack: a.stack, x: a.x, y: a.y }); break;
    case 'BATTLE_ATTACK': err = B.perform(b, { type: 'attack', stack: a.stack, target: a.target }); break;
    case 'BATTLE_HOLD': err = B.perform(b, { type: 'hold', stack: a.stack }); break;
    case 'BATTLE_END_TURN': err = B.perform(b, { type: 'end' }); break;
    case 'BATTLE_RETREAT': err = B.perform(b, { type: 'retreat' }); break;
    case 'BATTLE_AUTO': B.autoResolve(b); break;
  }
  if (err) return err;
  if (b.result) finishBattle(st);
  return null;
}

function finishBattle(st) {
  const b = st.battle, pd = st.pending;
  const T = st.territories[pd.to], F = st.territories[pd.from];
  const sa = B.survivors(b, 'A'), sd = B.survivors(b, 'D');
  const out = b.result.outcome;
  if (out === 'A') {
    log(st, `Victory for ${b.names.A} at ${tn(pd.to)}.`);
    capture(st, sa);
    return;
  }
  T.units = sd;
  for (const k of UNIT_KEYS) T.locked[k] = Math.min(T.locked[k], T.units[k]);
  if (out === 'D') {
    log(st, `${b.names.D} hold ${tn(pd.to)}; the attackers are destroyed.`);
  } else {
    for (const k of UNIT_KEYS) { F.units[k] += sa[k]; F.locked[k] += sa[k]; }
    log(st, `${b.names.A} fall back to ${tn(pd.from)} with ${fmtUnits(sa)}.`);
  }
  st.pending = null; st.battle = null;
  st.phase = 'main';
  checkWin(st);
}

const DRAW_POOL = [
  { terrain: 'plain',  income: 2, fortress: false, railway: false, name: 'Greenmarch' },
  { terrain: 'forest', income: 1, fortress: false, railway: false, name: 'Mossglade' },
  { terrain: 'hill',   income: 2, fortress: false, railway: false, name: 'Cragwatch' },
  { terrain: 'river',  income: 2, fortress: false, railway: false, name: 'Stoneford' },
  { terrain: 'hill',   income: 2, fortress: true,  railway: false, name: 'Highkeep' },
  { terrain: 'plain',  income: 3, fortress: false, railway: true,  name: 'Tradeway' },
];

// Optional rotation (0..5) is carried on the tile now so future edge-matching rules plug straight in.
function applyPlaceTile(st, action) {
  const { q, r, rot = 0 } = action;
  if (!isValidPlacement(st.territories, q, r)) {
    return 'Tile must touch an existing hex edge.';
  }
  if (st.tilePlacedThisTurn) {
    return 'Already placed a tile this turn.';
  }

  const count = Object.keys(st.territories).length;
  const hash = Math.abs((count * 73856093) ^ (q * 19349663) ^ (r * 83492791));
  const template = DRAW_POOL[hash % DRAW_POOL.length];
  const id = `X${count + 1}`;

  st.territories[id] = {
    id,
    name: `${template.name} ${count - 23}`,
    q,
    r,
    rot: ((rot % 6) + 6) % 6,
    terrain: template.terrain,
    income: template.income,
    region: null,
    fortress: template.fortress,
    railway: template.railway,
    owner: st.current,
    units: { i: 1, c: 0, a: 0 },
    locked: { i: 1, c: 0, a: 0 },
  };

  st.adj = deriveHexAdjacency(st.territories);
  st.tilePlacedThisTurn = true;
  st.lastPlacedTileId = id;
  return null;
}

export function generateHexMap(state, targetCount = 24, seed = 1) {
  state.territories = {};

  // Seed the center hex at axial (0, 0)
  state.territories.X1 = {
    id: 'X1',
    name: 'Highhearth',
    q: 0,
    r: 0,
    rot: 0,
    terrain: 'plain',
    income: 3,
    region: null,
    fortress: true,
    railway: false,
    owner: -1,
    units: { i: 1, c: 0, a: 0 },
    locked: { i: 0, c: 0, a: 0 },
  };

  for (let step = 1; step < targetCount; step++) {
    const placed = new Set(
      Object.values(state.territories).map((t) => hexKey(t.q, t.r))
    );
    const frontier = openPlacementSlots(placed);
    // Deterministic pick from open edge-sharing slots using integer hashing
    const pickIdx =
      Math.abs((seed * 2654435761) ^ (step * 73856093) ^ (frontier.length * 19349663)) %
      frontier.length;
    const { q, r } = frontier[pickIdx];

    // Bypass the once-per-turn player guard during world generation
    state.tilePlacedThisTurn = false;
    const err = applyPlaceTile(state, { q, r, rot: (seed + step) % 6 });
    if (!err) {
      const id = state.lastPlacedTileId;
      state.territories[id].owner = -1;
      state.territories[id].locked = { i: 0, c: 0, a: 0 };
    }
  }

  state.tilePlacedThisTurn = false;
  state.adj = deriveHexAdjacency(state.territories);
  return state.territories;
}