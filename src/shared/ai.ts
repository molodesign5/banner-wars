// Basic AI that returns ONE legal action at a time for whoever currently has control
// (an AI player or the neutral garrison). Used for AI slots, neutral defenders and tests.

import { TB, UNIT_KEYS } from './data.ts';
import { ADJ, controllerOf, total, movable, unitCost } from './rules.ts';
import * as B from './battle.ts';
import type { GameState } from './rules.ts';
import type { BattleState } from './battle.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type UnitKey = 'i' | 'c' | 'a';
export type UnitCounts = Record<UnitKey, number>;
export type GamePhase = 'main' | 'battle' | 'minigame' | 'gameover';

export interface Player {
  id: number;
  name: string;
  gold: number;
  ai: boolean;
  alive: boolean;
}

export interface TerritoryState {
  owner: number;
  units: UnitCounts;
  locked: UnitCounts;
  fortress?: boolean;
}

export interface AiGameState {
  phase: GamePhase;
  current: number;
  players: Player[];
  territories: Record<string, TerritoryState>;
  adj?: Record<string, string[]>;
  battle?: unknown;
  modifiers: {
    storm: boolean;
    discount: number;
    incomeDelta: Record<string, number>;
  };
}

export type AiAction =
  | { type: 'MINIGAME_SKIP'; by: number }
  | { type: 'END_TURN'; by: number }
  | { type: 'RECRUIT'; by: number; territory: string; unit: UnitKey; count: number }
  | { type: 'ATTACK'; by: number; from: string; to: string; units: UnitCounts }
  | { type: 'MOVE'; by: number; from: string; to: string; units: UnitCounts }
  | { type: 'BATTLE_MOVE'; by: number; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; by: number; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; by: number; stack: string }
  | { type: 'BATTLE_END_TURN'; by: number };

type RawBattleAiAction =
  | { type: 'move'; stack: string; x: number; y: number }
  | { type: 'attack'; stack: string; target: string }
  | { type: 'hold'; stack: string }
  | { type: 'end' };

type BattleActionWithoutBy =
  | { type: 'BATTLE_MOVE'; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; stack: string }
  | { type: 'BATTLE_END_TURN' };

// ------------------------------------------------------------------------------------------------
// Helpers & AI Decision Engine
// ------------------------------------------------------------------------------------------------
const territoryIds = (st: AiGameState): string[] => Object.keys(st.territories);

const neighborsOf = (st: AiGameState, id: string): string[] =>
  (st.adj?.[id] ?? ADJ[id] ?? []).filter(nid => Boolean(st.territories[nid]));

const BATTLE_MAP: Record<RawBattleAiAction['type'], (a: RawBattleAiAction) => BattleActionWithoutBy> = {
  move: a => {
    const m = a as Extract<RawBattleAiAction, { type: 'move' }>;
    return { type: 'BATTLE_MOVE', stack: m.stack, x: m.x, y: m.y };
  },
  attack: a => {
    const atk = a as Extract<RawBattleAiAction, { type: 'attack' }>;
    return { type: 'BATTLE_ATTACK', stack: atk.stack, target: atk.target };
  },
  hold: a => {
    const h = a as Extract<RawBattleAiAction, { type: 'hold' }>;
    return { type: 'BATTLE_HOLD', stack: h.stack };
  },
  end: () => ({ type: 'BATTLE_END_TURN' }),
};

function enemyAdj(st: AiGameState, id: string, me: number): number {
  let sum = 0;
  for (const nid of neighborsOf(st, id)) {
    const s = st.territories[nid];
    if (s && s.owner !== me) {
      sum += total(s.units);
    }
  }
  return sum;
}

export function nextAiAction(st: AiGameState): AiAction | null {
  const by = controllerOf(st as unknown as GameState) as number | null;
  if (by === null) return null;

  if (st.phase === 'minigame') return { type: 'MINIGAME_SKIP', by };

  if (st.phase === 'battle') {
    const a = B.aiAction(st.battle as unknown as BattleState) as RawBattleAiAction;
    return { ...BATTLE_MAP[a.type](a), by };
  }

  if (st.phase !== 'main') return null;

  const me = st.current;
  const p = st.players[me];
  const owned = territoryIds(st).filter(id => st.territories[id].owner === me);
  if (!owned.length) return { type: 'END_TURN', by };

  const keys = UNIT_KEYS as readonly UnitKey[];

  // 1. Recruit on the most threatened border territory.
  if (p.gold >= unitCost(st as unknown as GameState, 'i')) {
    let target = owned[0];
    let bestThreat = -Infinity;

    for (const id of owned) {
      const threat = enemyAdj(st, id, me) - total(st.territories[id].units);
      if (threat > bestThreat) {
        bestThreat = threat;
        target = id;
      }
    }

    const sum = (k: UnitKey): number =>
      owned.reduce((n, id) => n + st.territories[id].units[k], 0);

    let unit: UnitKey = 'i';
    if (p.gold >= unitCost(st as unknown as GameState, 'a') && sum('a') * 2 < sum('i')) {
      unit = 'a';
    } else if (p.gold >= unitCost(st as unknown as GameState, 'c') && sum('c') * 3 < sum('i') && !st.modifiers.storm) {
      unit = 'c';
    }

    if (total(st.territories[target].units) < 38) {
      return { type: 'RECRUIT', by, territory: target, unit, count: 1 };
    }
  }

  // 2. Attack the weakest-looking neighbour.
  let best: { score: number; from: string; to: string; units: UnitCounts } | null = null;

  for (const id of owned) {
    const t = st.territories[id];
    const mv = movable(t) as UnitCounts;
    if (st.modifiers.storm) mv.c = 0;

    let room = total(t.units) - 1;
    const send: UnitCounts = { i: 0, c: 0, a: 0 };
    for (const k of keys) {
      const n = Math.min(mv[k], room);
      send[k] = n;
      room -= n;
    }

    const sendTotal = total(send);
    if (sendTotal < 2) continue;

    for (const nb of neighborsOf(st, id)) {
      const d = st.territories[nb];
      if (!d || d.owner === me) continue;

      const isFortress = d.fortress ?? TB[nb]?.fortress ?? false;
      const defence = total(d.units) * (isFortress ? 1.35 : 1);
      const ratio = sendTotal / Math.max(1, defence);

      if (ratio >= 1.5) {
        const score = ratio + (d.owner === -1 ? 0.3 : 0);
        if (!best || score > best.score) {
          best = { score, from: id, to: nb, units: send };
        }
      }
    }
  }

  if (best) {
    return { type: 'ATTACK', by, from: best.from, to: best.to, units: best.units };
  }

  // 3. Shift spare troops from quiet interior territories towards the front.
  for (const id of owned) {
    if (enemyAdj(st, id, me) > 0) continue;

    const t = st.territories[id];
    const mv = movable(t) as UnitCounts;
    if (st.modifiers.storm) mv.c = 0;

    let room = total(t.units) - 1;
    const send: UnitCounts = { i: 0, c: 0, a: 0 };
    for (const k of keys) {
      const n = Math.min(mv[k], room);
      send[k] = n;
      room -= n;
    }

    if (total(send) < 1) continue;

    let dest: string | null = null;
    let ds = 0;

    for (const nb of neighborsOf(st, id)) {
      const neighbor = st.territories[nb];
      if (!neighbor || neighbor.owner !== me) continue;

      const s = enemyAdj(st, nb, me);
      if (s > ds && total(neighbor.units) + total(send) <= 40) {
        ds = s;
        dest = nb;
      }
    }

    if (dest) {
      return { type: 'MOVE', by, from: id, to: dest, units: send };
    }
  }

  return { type: 'END_TURN', by };
}
