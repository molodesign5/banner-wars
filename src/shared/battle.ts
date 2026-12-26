// Turn-based tactical battles. Each unit type is one "stack" on an 8x6 grid.
// Everything here is plain data + pure-ish functions (mutating the battle object passed in),
// so the same code runs in the browser, a Cloudflare Durable Object or a host peer.

import { UNITS, UNIT_KEYS } from './data.ts';
import { rnd } from './rng.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type Side = 'A' | 'D';
export type UnitKey = 'i' | 'c' | 'a';
export type UnitCounts = Record<UnitKey, number>;
export type BattleTile = 'p' | 'f' | 'h' | 'w';
export type BattleTerrain = 'plain' | 'forest' | 'hill' | 'river';
export type BattleOutcome = 'A' | 'D' | 'timeout' | 'retreat';

export interface RngState {
  s: number;
}

export interface BattleStack {
  id: string;
  side: Side;
  type: UnitKey;
  hp: number;
  n0: number;
  x: number;
  y: number;
  moved: boolean;
  attacked: boolean;
  moveDist: number;
}

export interface BattleState {
  w: number;
  h: number;
  tiles: BattleTile[][];
  stacks: BattleStack[];
  turn: Side;
  round: number;
  maxRounds: number;
  rng: RngState;
  fortress: boolean;
  terrain: BattleTerrain | string;
  territory?: string;
  from?: string;
  attackerId?: number;
  defenderId?: number;
  names: Record<Side, string>;
  result: { outcome: BattleOutcome } | null;
  log: string[];
}

export interface CreateBattleOptions {
  seed: number;
  terrain: BattleTerrain | string;
  fortress?: boolean;
  attacker: UnitCounts;
  defender: UnitCounts;
  attHpMult?: number;
  defHpMult?: number;
  territory?: string;
  from?: string;
  attackerId?: number;
  defenderId?: number;
  names?: Record<Side, string>;
}

export type BattleEngineAction =
  | { type: 'move'; stack: string; x: number; y: number }
  | { type: 'attack'; stack: string; target: string }
  | { type: 'hold'; stack: string }
  | { type: 'end' }
  | { type: 'retreat' };

// ------------------------------------------------------------------------------------------------
// Constants & Helpers
// ------------------------------------------------------------------------------------------------
export const W = 8;
export const H = 6;
export const MAX_ROUNDS = 8;

const TCOST: Record<Exclude<BattleTile, 'w'>, number> = { p: 1, f: 2, h: 2 };

const MATCH: Record<UnitKey, Record<UnitKey, number>> = {
  i: { i: 1, c: 0.75, a: 1.5 },
  c: { i: 1.5, c: 1, a: 0.75 },
  a: { i: 0.75, c: 1.5, a: 1 },
};

const MIX: Record<BattleTerrain, { f: number; h: number; w: number }> = {
  plain: { f: 0.08, h: 0.08, w: 0.02 },
  forest: { f: 0.32, h: 0.05, w: 0.03 },
  hill: { f: 0.08, h: 0.32, w: 0.03 },
  river: { f: 0.06, h: 0.06, w: 0.16 },
};

const DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const key = (x: number, y: number): string => `${x},${y}`;

export const count = (s: BattleStack): number => (s.hp > 0 ? Math.ceil(s.hp / 10 - 1e-9) : 0);

const live = (b: BattleState, side?: Side): BattleStack[] =>
  b.stacks.filter(s => s.hp > 0 && (!side || s.side === side));

export const stackAt = (b: BattleState, x: number, y: number): BattleStack | undefined =>
  b.stacks.find(s => s.hp > 0 && s.x === x && s.y === y);

export const getStack = (b: BattleState, id: string): BattleStack | undefined =>
  b.stacks.find(s => s.id === id);

const dist = (a: { x: number; y: number }, x: number, y: number): number =>
  Math.abs(a.x - x) + Math.abs(a.y - y);

const r1 = (n: number): number => Math.round(n * 10) / 10;

// ------------------------------------------------------------------------------------------------
// Battle Lifecycle & Pathfinding
// ------------------------------------------------------------------------------------------------
export function createBattle(o: CreateBattleOptions): BattleState {
  const rng: RngState = { s: o.seed | 0 };
  const mix = MIX[o.terrain as BattleTerrain] ?? MIX.plain;
  const tiles: BattleTile[][] = [];

  for (let y = 0; y < H; y++) {
    const row: BattleTile[] = [];
    for (let x = 0; x < W; x++) {
      if (x <= 1 || x >= W - 2) {
        row.push('p');
        continue;
      }
      const r = rnd(rng);
      row.push(r < mix.w ? 'w' : r < mix.w + mix.f ? 'f' : r < mix.w + mix.f + mix.h ? 'h' : 'p');
    }
    tiles.push(row);
  }

  const POS: Record<Side, Record<UnitKey, [number, number]>> = {
    A: { i: [1, 2], c: [1, 4], a: [0, 3] },
    D: { i: [W - 2, 3], c: [W - 2, 1], a: [W - 1, 2] },
  };

  const stacks: BattleStack[] = [];
  const keys = UNIT_KEYS as readonly UnitKey[];

  for (const side of ['A', 'D'] as const) {
    const units = side === 'A' ? o.attacker : o.defender;
    const mult = side === 'A' ? (o.attHpMult ?? 1) : (o.defHpMult ?? 1);
    for (const k of keys) {
      if (units[k] > 0) {
        const [x, y] = POS[side][k];
        stacks.push({
          id: `${side}-${k}`,
          side,
          type: k,
          hp: Math.max(1, r1(units[k] * 10 * mult)),
          n0: units[k],
          x,
          y,
          moved: false,
          attacked: false,
          moveDist: 0,
        });
      }
    }
  }

  return {
    w: W,
    h: H,
    tiles,
    stacks,
    turn: 'A',
    round: 1,
    maxRounds: MAX_ROUNDS,
    rng,
    fortress: Boolean(o.fortress),
    terrain: o.terrain,
    territory: o.territory,
    from: o.from,
    attackerId: o.attackerId,
    defenderId: o.defenderId,
    names: o.names ?? { A: 'Attackers', D: 'Defenders' },
    result: null,
    log: ['The armies take the field.'],
  };
}

const say = (b: BattleState, msg: string): void => {
  b.log.push(msg);
  if (b.log.length > 40) b.log.shift();
};

/** Map "x,y" -> movement cost for every tile the stack can reach this turn. */
export function reachable(b: BattleState, s: BattleStack): Map<string, number> {
  const out = new Map<string, number>();
  if (s.moved || s.attacked) return out;

  const mp = UNITS[s.type].move;
  const best = new Map<string, number>([[key(s.x, s.y), 0]]);
  const open: Array<[number, number, number]> = [[s.x, s.y, 0]];

  while (open.length) {
    open.sort((p, q) => p[2] - q[2]);
    const current = open.shift();
    if (!current) break;

    const [x, y, c] = current;
    if (c > (best.get(key(x, y)) ?? Infinity)) continue;

    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;

      const tile = b.tiles[ny][nx];
      if (tile === 'w' || stackAt(b, nx, ny)) continue;

      const nc = c + TCOST[tile];
      if (nc > mp) continue;

      const k = key(nx, ny);
      if (!best.has(k) || nc < (best.get(k) ?? Infinity)) {
        best.set(k, nc);
        open.push([nx, ny, nc]);
      }
    }
  }

  best.delete(key(s.x, s.y));
  return best;
}

export function targetsFrom(b: BattleState, s: BattleStack, x: number, y: number): BattleStack[] {
  const r = UNITS[s.type].range;
  return live(b).filter(t => t.side !== s.side && dist(t, x, y) <= r);
}

export function calcDamage(
  b: BattleState,
  att: BattleStack,
  ax: number,
  ay: number,
  def: BattleStack,
  counter = false
): number {
  let d = count(att) * UNITS[att.type].atk * MATCH[att.type][def.type];
  if (att.type === 'a' && dist(def, ax, ay) === 1) d *= 0.5;
  if (b.tiles[ay][ax] === 'h') d *= 1.15;
  if (b.tiles[def.y][def.x] === 'f') d *= 0.8;
  if (def.side === 'D' && b.fortress) d *= 0.85;
  if (!counter && att.type === 'c' && att.moveDist >= 3) d *= 1.25;
  if (counter) d *= 0.5;
  return d;
}

function hurt(s: BattleStack, d: number): void {
  s.hp = Math.max(0, r1(s.hp - d));
}

const label = (b: BattleState, s: BattleStack): string => `${b.names[s.side]} ${UNITS[s.type].short}`;

function checkEnd(b: BattleState): void {
  if (!live(b, 'A').length) b.result = { outcome: 'D' };
  else if (!live(b, 'D').length) b.result = { outcome: 'A' };
}

// ------------------------------------------------------------------------------------------------
// Battle Actions
// ------------------------------------------------------------------------------------------------
export function move(b: BattleState, id: string, x: number, y: number): string | null {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id);
  if (!s || s.hp <= 0) return 'No such unit.';
  if (s.side !== b.turn) return 'Not that side\u2019s turn.';
  if (s.moved || s.attacked) return 'This unit has already moved.';

  const cost = reachable(b, s).get(key(x, y));
  if (cost === undefined) return 'Cannot reach that tile.';

  s.moveDist = Math.abs(s.x - x) + Math.abs(s.y - y);
  s.x = x;
  s.y = y;
  s.moved = true;
  return null;
}

export function attack(b: BattleState, id: string, tid: string): string | null {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id);
  const t = getStack(b, tid);
  if (!s || s.hp <= 0) return 'No such unit.';
  if (s.side !== b.turn) return 'Not that side\u2019s turn.';
  if (s.attacked) return 'This unit has already acted.';
  if (!t || t.hp <= 0 || t.side === s.side) return 'Invalid target.';

  const d0 = dist(t, s.x, s.y);
  if (d0 > UNITS[s.type].range) return 'Target is out of range.';

  const before = count(t);
  const dmg = r1(calcDamage(b, s, s.x, s.y, t) * (0.9 + 0.2 * rnd(b.rng)));
  hurt(t, dmg);
  say(b, `${label(b, s)} hits ${label(b, t)} for ${dmg} (${before - count(t)} lost).`);

  if (t.hp > 0 && d0 <= UNITS[t.type].range) {
    const sb = count(s);
    const cd = r1(calcDamage(b, t, t.x, t.y, s, true) * (0.9 + 0.2 * rnd(b.rng)));
    hurt(s, cd);
    say(b, `${label(b, t)} strikes back for ${cd} (${sb - count(s)} lost).`);
  }

  s.attacked = true;
  s.moved = true;
  checkEnd(b);
  autoEnd(b);
  return null;
}

export function hold(b: BattleState, id: string): string | null {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id);
  if (!s || s.hp <= 0 || s.side !== b.turn) return 'Invalid unit.';
  s.attacked = true;
  s.moved = true;
  autoEnd(b);
  return null;
}

function autoEnd(b: BattleState): void {
  if (!b.result && live(b, b.turn).every(s => s.attacked)) {
    endTurn(b);
  }
}

export function endTurn(b: BattleState): string | null {
  if (b.result) return 'The battle is over.';
  b.turn = b.turn === 'A' ? 'D' : 'A';
  if (b.turn === 'A') {
    b.round++;
    if (b.round > b.maxRounds) {
      b.result = { outcome: 'timeout' };
      say(b, 'Night falls. The attackers withdraw.');
      return null;
    }
  }
  for (const s of live(b, b.turn)) {
    s.moved = false;
    s.attacked = false;
    s.moveDist = 0;
  }
  return null;
}

export function retreat(b: BattleState): string | null {
  if (b.result) return 'The battle is over.';
  if (b.turn !== 'A') return 'Only the attacker can retreat, on their turn.';
  for (const s of live(b, 'A')) {
    s.hp = Math.max(1, r1(s.hp * 0.9));
  }
  b.result = { outcome: 'retreat' };
  say(b, 'The attackers retreat.');
  return null;
}

export function survivors(b: BattleState, side: Side): UnitCounts {
  const u: UnitCounts = { i: 0, c: 0, a: 0 };
  for (const s of live(b, side)) {
    u[s.type] = count(s);
  }
  return u;
}

/** Generic entry point used by the rules engine and AI. */
export function perform(b: BattleState, a: BattleEngineAction): string | null {
  switch (a.type) {
    case 'move':
      return move(b, a.stack, a.x, a.y);
    case 'attack':
      return attack(b, a.stack, a.target);
    case 'hold':
      return hold(b, a.stack);
    case 'end':
      return endTurn(b);
    case 'retreat':
      return retreat(b);
    default:
      return 'Unknown battle action.';
  }
}

/** Simple greedy AI for the side whose turn it is. Returns one action at a time. */
export function aiAction(b: BattleState): BattleEngineAction {
  const side = b.turn;
  const mine = live(b, side).filter(s => !s.attacked);
  if (!mine.length) return { type: 'end' };

  const enemies = live(b, side === 'A' ? 'D' : 'A');
  let best: { score: number; s: BattleStack; x: number; y: number; t: BattleStack } | null = null;

  for (const s of mine) {
    const spots: Array<[number, number]> = [[s.x, s.y]];
    for (const k of reachable(b, s).keys()) {
      const [rx, ry] = k.split(',').map(Number);
      spots.push([rx, ry]);
    }
    for (const [x, y] of spots) {
      for (const t of targetsFrom(b, s, x, y)) {
        const dmg = Math.min(calcDamage(b, s, x, y, t), t.hp);
        const risk = dist(t, x, y) <= UNITS[t.type].range ? calcDamage(b, t, t.x, t.y, s, true) : 0;
        const score = dmg - 0.5 * risk;
        if (!best || score > best.score) {
          best = { score, s, x, y, t };
        }
      }
    }
  }

  if (best) {
    if (best.s.x !== best.x || best.s.y !== best.y) {
      return { type: 'move', stack: best.s.id, x: best.x, y: best.y };
    }
    return { type: 'attack', stack: best.s.id, target: best.t.id };
  }

  const s = mine.find(m => !m.moved);
  if (s && enemies.length) {
    const want = s.type === 'a' ? 3 : 1;
    const near = (x: number, y: number): number => Math.min(...enemies.map(e => dist(e, x, y)));
    let bestSpot: [number, number] | null = null;
    let bestScore = Math.abs(near(s.x, s.y) - want) * 10;

    for (const [k, c] of reachable(b, s)) {
      const [x, y] = k.split(',').map(Number);
      const sc = Math.abs(near(x, y) - want) * 10 + c;
      if (sc < bestScore) {
        bestScore = sc;
        bestSpot = [x, y];
      }
    }
    if (bestSpot) {
      return { type: 'move', stack: s.id, x: bestSpot[0], y: bestSpot[1] };
    }
  }

  return { type: 'hold', stack: (s ?? mine[0]).id };
}

export function autoResolve(b: BattleState): void {
  for (let guard = 0; !b.result && guard < 600; guard++) {
    const err = perform(b, aiAction(b));
    if (err) {
      endTurn(b);
    }
  }
  if (!b.result) {
    b.result = { outcome: 'timeout' };
  }
}
