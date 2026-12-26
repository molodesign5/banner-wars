// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

import {
  TERRITORIES,
  TB,
  REGIONS,
  UNITS,
  UNIT_KEYS,
  PLAYER_COLORS,
  MAX_GARRISON,
} from './data.ts';
import type { RegionKey, UnitCounts, UnitKey } from './data.ts';
import { GRID } from './mapgen.ts';
import { rndInt, shuffle } from './rng.ts';
import type { RngState } from './rng.ts';
import { applyPlaceTile, generateHexMap } from './tiles.ts';
import type { HexTerritoryState, TileTerrain } from './tiles.ts';
import { rollEvent } from './events.ts';
import type { ActiveEvent } from './events.ts';
import { createCombatFlow } from './combatFlow.ts';
import type { CombatBattleAction, MinigameType, PendingAttack } from './combatFlow.ts';
import type { BattleState } from './battle.ts';

export { DRAW_POOL, peekTileTemplate, generateHexMap } from './tiles.ts';
export { EFFECTS, rollEvent } from './events.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type GamePhase = 'main' | 'battle' | 'minigame' | 'gameover';
export type BattleMode = 'manual' | 'auto';
export type MapMode = 'classic' | 'hex';

export interface Player {
  id: number;
  name: string;
  color: string;
  colorName: string;
  ai: boolean;
  gold: number;
  alive: boolean;
}

export interface TerritoryMeta {
  name?: string;
  terrain: TileTerrain | string;
  income?: number;
  region?: RegionKey | string | null;
  fortress?: boolean;
  railway?: boolean;
}

export interface TerritoryState extends Partial<Omit<HexTerritoryState, 'owner' | 'units' | 'locked'>> {
  owner: number;
  units: UnitCounts;
  locked: UnitCounts;
}

export interface GameState {
  v: number;
  seed: number;
  rng: RngState;
  round: number;
  phase: GamePhase;
  current: number;
  order: number[];
  orderIdx: number;
  players: Player[];
  territories: Record<string, TerritoryState>;
  adj?: Record<string, string[]>;
  tilePlacedThisTurn: boolean;
  lastPlacedTileId?: string;
  modifiers: {
    storm: boolean;
    discount: number;
    incomeDelta: Partial<Record<RegionKey, number>>;
  };
  event: ActiveEvent | null;
  pending: PendingAttack | null;
  pendingMinigame: {
    game: MinigameType;
    seed: number;
    player: number;
  } | null;
  battle: BattleState | null;
  log: string[];
  winner: number | null;
  settings: {
    winPct: number;
    maxRounds: number;
    battleMode: BattleMode;
    mapMode: MapMode;
  };
  actionCount: number;
}

export interface CreateGameOptions {
  players: Array<{ name?: string; ai?: boolean }>;
  seed?: number;
  winPct?: number;
  maxRounds?: number;
  battleMode?: BattleMode;
  mapMode?: MapMode;
}

export type GameAction =
  | { type: 'RECRUIT'; by: number; territory: string; unit: UnitKey; count?: number }
  | { type: 'MOVE' | 'ATTACK'; by: number; from: string; to: string; units: Partial<UnitCounts> }
  | { type: 'END_TURN'; by: number }
  | { type: 'MINIGAME_RESULT'; by: number; inputs: unknown }
  | { type: 'MINIGAME_SKIP'; by: number }
  | { type: 'PLACE_TILE'; by: number; q: number; r: number; rot?: number }
  | (CombatBattleAction & { by: number });

export type ApplyActionResult =
  | { ok: true; state: GameState }
  | { ok: false; error: string };

export interface IncomeBreakdown {
  base: number;
  bonus: number;
  catchup: number;
  total: number;
}

// ------------------------------------------------------------------------------------------------
// Constants & Helpers
// ------------------------------------------------------------------------------------------------
export const NEUTRAL = -1;
export const ADJ = GRID.adj;

export const total = (u: UnitCounts): number => u.i + u.c + u.a;

export const movable = (t: TerritoryState): UnitCounts => ({
  i: t.units.i - t.locked.i,
  c: t.units.c - t.locked.c,
  a: t.units.a - t.locked.a,
});

export const fmtUnits = (u: UnitCounts): string =>
  UNIT_KEYS.filter(k => u[k] > 0)
    .map(k => `${u[k]} ${UNITS[k].short}`)
    .join(', ') || 'none';

export const unitCost = (st: GameState, k: UnitKey): number =>
  Math.max(1, UNITS[k].cost - st.modifiers.discount);

const zero = (): UnitCounts => ({ i: 0, c: 0, a: 0 });
const pn = (st: GameState, id: number): string => (id < 0 ? 'Neutral forces' : st.players[id].name);
const meta = (st: GameState, id: string): TerritoryMeta =>
  st?.territories?.[id]?.name ? (st.territories[id] as TerritoryMeta) : TB[id];
const neighborsOf = (st: GameState, id: string): readonly string[] => st.adj?.[id] ?? ADJ[id] ?? [];
const tn = (st: GameState, id: string): string => meta(st, id)?.name ?? id;

function log(st: GameState, msg: string): void {
  st.log.push(msg);
  if (st.log.length > 120) st.log.shift();
}

const { advanceAttack, doMinigame, doBattle } = createCombatFlow({
  log: (st, msg) => log(st as GameState, msg),
  checkWin: st => checkWin(st as GameState),
  meta: (st, id) => meta(st as GameState, id) as { name?: string; terrain: string; fortress?: boolean },
  formatUnits: fmtUnits,
});

// ------------------------------------------------------------------------------------------------
// Setup & Turn Lifecycle
// ------------------------------------------------------------------------------------------------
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
}: CreateGameOptions): GameState {
  const resolvedSeed = (seed ?? Math.floor(Math.random() * 2 ** 31)) | 0;
  const resolvedMapMode: MapMode = mapMode === 'hex' ? 'hex' : 'classic';

  const st: GameState = {
    v: 1,
    seed: resolvedSeed,
    rng: { s: resolvedSeed },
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
      ai: Boolean(p.ai),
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
    generateHexMap(st as Parameters<typeof generateHexMap>[0], 24, resolvedSeed);
  } else {
    for (const t of TERRITORIES) {
      st.territories[t.id] = { owner: NEUTRAL, units: zero(), locked: zero() };
    }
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

  st.order = shuffle(
    st.rng,
    st.players.map(p => p.id)
  );
  st.orderIdx = 0;
  st.current = st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(ids.length * winPct)} territories to win.`);
  beginTurn(st);
  return st;
}

export function controllerOf(st: GameState): number | null {
  if (st.phase === 'main') return st.current;
  if (st.phase === 'minigame') return st.pendingMinigame?.player ?? null;
  if (st.phase === 'battle' && st.battle) {
    return (st.battle.turn === 'A' ? st.battle.attackerId : st.battle.defenderId) ?? null;
  }
  return null;
}

export function computeIncome(st: GameState, pid: number): IncomeBreakdown {
  const entries = Object.entries(st.territories);
  let base = 1;
  let owned = 0;
  let totalClaimed = 0;

  for (const [id, s] of entries) {
    if (s.owner >= 0) totalClaimed++;
    if (s.owner !== pid) continue;
    owned++;
    const info = meta(st, id);
    const regionKey = info?.region as RegionKey | undefined;
    const delta = regionKey ? (st.modifiers.incomeDelta[regionKey] ?? 0) : 0;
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

function beginTurn(st: GameState): void {
  const p = st.players[st.current];
  const inc = computeIncome(st, p.id);
  p.gold += inc.total;
  for (const t of Object.values(st.territories)) {
    if (t.owner === p.id) t.locked = zero();
  }
  const extra = [inc.bonus ? `region bonus ${inc.bonus}` : '', inc.catchup ? 'catch-up +2' : '']
    .filter(Boolean)
    .join(', ');
  log(st, `Round ${st.round}: ${p.name} collects ${inc.total} gold${extra ? ` (${extra})` : ''}.`);
}

function nextTurn(st: GameState): void {
  for (let guard = 0; guard < 64; guard++) {
    st.orderIdx++;
    if (st.orderIdx >= st.order.length) {
      if (!newRound(st)) return;
    }
    const pid = st.order[st.orderIdx];
    if (!st.players[pid].alive) continue;
    st.current = pid;
    beginTurn(st);
    return;
  }
}

function newRound(st: GameState): boolean {
  st.round++;
  if (st.round > st.settings.maxRounds) {
    endByCap(st);
    return false;
  }
  st.order = shuffle(
    st.rng,
    st.players.filter(p => p.alive).map(p => p.id)
  );
  st.orderIdx = 0;
  st.modifiers = { storm: false, discount: 0, incomeDelta: {} };
  rollEvent(st as Parameters<typeof rollEvent>[0], (_s, msg) => log(st, msg));
  return true;
}

function endByCap(st: GameState): void {
  const counts = st.players.map(
    p => Object.values(st.territories).filter(t => t.owner === p.id).length
  );
  let best = 0;
  st.players.forEach((_p, i) => {
    if (counts[i] > counts[best]) best = i;
  });
  st.winner = best;
  st.phase = 'gameover';
  log(st, `The round limit is reached. ${st.players[best].name} holds the most land and wins.`);
}

function checkWin(st: GameState): void {
  const entries = Object.values(st.territories);
  const counts = new Array<number>(st.players.length).fill(0);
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
    const w = top ?? alive[0];
    st.winner = w.id;
    st.phase = 'gameover';
    log(st, `${w.name} wins the war!`);
  }
}

// ------------------------------------------------------------------------------------------------
// Actions
// ------------------------------------------------------------------------------------------------
export function applyAction(state: GameState, action: GameAction): ApplyActionResult {
  if (state.phase === 'gameover') return { ok: false, error: 'The game is over.' };
  const st = structuredClone(state);
  let err: string | null;
  try {
    err = handle(st, action);
  } catch (e) {
    err = 'Internal error: ' + (e instanceof Error ? e.message : String(e));
  }
  if (err) return { ok: false, error: err };
  st.actionCount++;
  return { ok: true, state: st };
}

function handle(st: GameState, a: GameAction): string | null {
  if (!a || a.by !== controllerOf(st)) return 'It is not your turn.';
  switch (a.type) {
    case 'RECRUIT':
      return doRecruit(st, a);
    case 'MOVE':
      return doMove(st, a, false);
    case 'ATTACK':
      return doMove(st, a, true);
    case 'END_TURN':
      if (st.phase !== 'main') return 'Finish the current action first.';
      log(st, `${st.players[st.current].name} ends their turn.`);
      nextTurn(st);
      st.tilePlacedThisTurn = false;
      return null;
    case 'MINIGAME_RESULT':
      return doMinigame(st as Parameters<typeof doMinigame>[0], a, false);
    case 'MINIGAME_SKIP':
      return doMinigame(st as Parameters<typeof doMinigame>[0], { inputs: [] }, true);
    case 'BATTLE_MOVE':
    case 'BATTLE_ATTACK':
    case 'BATTLE_HOLD':
    case 'BATTLE_END_TURN':
    case 'BATTLE_RETREAT':
    case 'BATTLE_AUTO':
      return doBattle(st as Parameters<typeof doBattle>[0], a);
    case 'PLACE_TILE':
      return applyPlaceTile(st as Parameters<typeof applyPlaceTile>[0], a);
    default:
      return 'Unknown action.';
  }
}

function cleanUnits(u: Partial<UnitCounts> | undefined): UnitCounts | null {
  const out = zero();
  for (const k of UNIT_KEYS) {
    const n = Number(u && u[k] !== undefined ? u[k] : 0);
    if (!Number.isInteger(n) || n < 0 || n > MAX_GARRISON) return null;
    out[k] = n;
  }
  return out;
}

function doRecruit(st: GameState, a: Extract<GameAction, { type: 'RECRUIT' }>): string | null {
  if (st.phase !== 'main') return 'Not available right now.';
  const t = st.territories[a.territory];
  if (!t || t.owner !== st.current) return 'You can only recruit in your own territories.';
  if (!UNITS[a.unit]) return 'Unknown unit.';
  const n = Math.floor(a.count ?? 1);
  if (!(n >= 1 && n <= 20)) return 'Invalid amount.';
  const cost = unitCost(st, a.unit) * n;
  const p = st.players[st.current];
  if (p.gold < cost) return 'Not enough gold.';
  if (total(t.units) + n > MAX_GARRISON) {
    return `A territory can hold at most ${MAX_GARRISON} units.`;
  }
  p.gold -= cost;
  t.units[a.unit] += n;
  log(st, `${p.name} recruits ${n} ${UNITS[a.unit].short} in ${tn(st, a.territory)}.`);
  return null;
}

function doMove(
  st: GameState,
  a: Extract<GameAction, { type: 'MOVE' | 'ATTACK' }>,
  isAttack: boolean
): string | null {
  if (st.phase !== 'main') return 'Not available right now.';
  const me = st.current;
  const F = st.territories[a.from];
  const T = st.territories[a.to];
  if (!F || !T) return 'Unknown territory.';
  if (F.owner !== me) return 'The source territory is not yours.';
  if (!neighborsOf(st, a.from).includes(a.to)) return 'Those territories are not adjacent.';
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
  if (!isAttack && total(T.units) + sum > MAX_GARRISON) {
    return `A territory can hold at most ${MAX_GARRISON} units.`;
  }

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

  const queue: MinigameType[] = [];
  const targetMeta = meta(st, a.to);
  if (targetMeta.railway) queue.push('rail');
  if (targetMeta.fortress) queue.push('citadel');

  st.pending = {
    from: a.from,
    to: a.to,
    attacker: me,
    units: u,
    queue,
    defHpMult: 1,
    attHpMult: 1,
    instant: false,
  };
  log(st, `${p.name} attacks ${tn(st, a.to)} (${pn(st, T.owner)}) from ${tn(st, a.from)} with ${fmtUnits(u)}.`);
  advanceAttack(st as Parameters<typeof advanceAttack>[0]);
  return null;
}
