// Deterministic side-scrolling runner used by both action mini-games.
// The client steps the sim live while recording inputs; the authority replays those inputs
// with `simulate()` and trusts only its own result. No DOM, no Math.random, no Date.

import { rnd } from './rng.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type MinigameId = 'rail' | 'citadel';
export type ObstacleKind = 'gap' | 'crate' | 'spikes' | 'barrel' | 'guard';
export type InputKey = 'j' | 'a';
export type MinigameInput = readonly [frame: number, key: InputKey];
export type RewardTier = 'perfect' | 'good' | 'fail';

export interface GameSpec {
  readonly title: string;
  readonly length: number;
  readonly speed: number;
  readonly lives: number;
  readonly canAttack: boolean;
  readonly kinds: ReadonlyArray<readonly [ObstacleKind, number]>;
}

export interface Obstacle {
  kind: ObstacleKind;
  x: number;
  w: number;
  h: number;
  dead: boolean;
  hit: boolean;
}

export interface FrameInput {
  j: boolean;
  a: boolean;
}

export interface RunnerResult {
  completed: boolean;
  lives: number;
  hits: number;
  kills: number;
  progress: number;
  frames: number;
}

export type MinigameReward =
  | { tier: RewardTier; gold: number; text: string }
  | { tier: RewardTier; instant: boolean; defHpMult: number; attHpMult: number; text: string };

// ------------------------------------------------------------------------------------------------
// Constants & Course Generation
// ------------------------------------------------------------------------------------------------
export const GAMES: Readonly<Record<MinigameId, GameSpec>> = {
  rail: {
    title: 'Rail Dash',
    length: 5200,
    speed: 3.6,
    lives: 3,
    canAttack: false,
    kinds: [
      ['gap', 0.55],
      ['crate', 0.45],
    ],
  },
  citadel: {
    title: 'Citadel Raid',
    length: 4600,
    speed: 3.3,
    lives: 3,
    canAttack: true,
    kinds: [
      ['spikes', 0.3],
      ['barrel', 0.25],
      ['guard', 0.45],
    ],
  },
};

export const KIND: Readonly<Record<ObstacleKind, { readonly w: number; readonly h: number }>> = {
  gap:    { w: 64, h: 0 },
  crate:  { w: 28, h: 30 },
  spikes: { w: 34, h: 16 },
  barrel: { w: 26, h: 32 },
  guard:  { w: 24, h: 80 },
};

export const PHYS = {
  jumpV: 9.5,
  gravity: 0.62,
  pw: 18,
  ph: 30,
  attackFrames: 10,
  attackCooldown: 26,
  reach: 56,
  maxFrames: 3000,
} as const;

export function generateCourse(game: MinigameId, seed: number): Obstacle[] {
  const g = GAMES[game];
  const h = { s: seed | 0 };
  const obs: Obstacle[] = [];
  let x = 450;

  while (x < g.length - 350) {
    const r = rnd(h);
    let acc = 0;
    let kind: ObstacleKind = g.kinds[g.kinds.length - 1][0];
    for (const [k, wt] of g.kinds) {
      acc += wt;
      if (r < acc) {
        kind = k;
        break;
      }
    }
    const spec = KIND[kind];
    obs.push({ kind, x: Math.round(x), w: spec.w, h: spec.h, dead: false, hit: false });
    x += spec.w + 170 + rnd(h) * 130;
  }

  return obs;
}

// ------------------------------------------------------------------------------------------------
// Deterministic Runner Simulation
// ------------------------------------------------------------------------------------------------
export class Runner {
  readonly game: MinigameId;
  readonly g: GameSpec;
  readonly obs: Obstacle[];

  x = 0;
  y = 0;
  vy = 0;
  frame = 0;
  lives: number;
  hits = 0;
  kills = 0;
  invuln = 0;
  stagger = 0;
  atkT = 0;
  atkCd = 0;
  done = false;
  completed = false;

  constructor(game: MinigameId, seed: number) {
    this.game = game;
    this.g = GAMES[game];
    this.obs = generateCourse(game, seed);
    this.lives = this.g.lives;
  }

  hurt(): void {
    if (this.invuln > 0) return;
    this.hits++;
    this.lives--;
    this.invuln = 60;
    this.stagger = 25;
    if (this.lives <= 0) {
      this.done = true;
      this.completed = false;
    }
  }

  /** inp = { j: bool, a: bool } for this frame. */
  step(inp: FrameInput): void {
    if (this.done) return;

    if (inp.j && this.y === 0) this.vy = PHYS.jumpV;
    if (inp.a && this.g.canAttack && this.atkCd === 0) {
      this.atkT = PHYS.attackFrames;
      this.atkCd = PHYS.attackCooldown;
    }

    this.x += this.g.speed * (this.stagger > 0 ? 0.4 : 1);
    if (this.vy !== 0 || this.y > 0) {
      this.y += this.vy;
      this.vy -= PHYS.gravity;
      if (this.y <= 0) {
        this.y = 0;
        this.vy = 0;
      }
    }

    const px0 = this.x;
    const px1 = this.x + PHYS.pw;

    // guards: killed by the attack arc
    if (this.atkT > 0) {
      for (const o of this.obs) {
        if (o.kind === 'guard' && !o.dead && o.x <= px0 + PHYS.reach && o.x + o.w >= px0) {
          o.dead = true;
          this.kills++;
        }
      }
    }

    // collisions
    for (const o of this.obs) {
      if (o.dead || o.hit) continue;
      if (px1 < o.x || px0 > o.x + o.w) continue;

      if (o.kind === 'gap') {
        const cx = this.x + PHYS.pw / 2;
        if (this.y === 0 && cx > o.x + 4 && cx < o.x + o.w - 4) {
          this.hurt();
          o.hit = true;
          this.x = o.x + o.w + 8;
          this.y = 0;
          this.vy = 0;
        }
      } else if (this.y < o.h) {
        this.hurt();
        o.hit = true;
      }
    }

    if (this.atkT > 0) this.atkT--;
    if (this.atkCd > 0) this.atkCd--;
    if (this.invuln > 0) this.invuln--;
    if (this.stagger > 0) this.stagger--;

    if (!this.done && this.x >= this.g.length) {
      this.done = true;
      this.completed = true;
    }
    this.frame++;
    if (!this.done && this.frame >= PHYS.maxFrames) {
      this.done = true;
      this.completed = false;
    }
  }

  result(): RunnerResult {
    return {
      completed: this.completed,
      lives: this.lives,
      hits: this.hits,
      kills: this.kills,
      progress: Math.round(Math.min(1, this.x / this.g.length) * 1000) / 1000,
      frames: this.frame,
    };
  }
}

/** inputs: array of [frame, 'j' | 'a']. Returns the result object. */
export function simulate(game: MinigameId, seed: number, inputs: readonly MinigameInput[]): RunnerResult {
  const byFrame = new Map<number, Partial<FrameInput>>();
  for (const [f, k] of inputs) {
    const e = byFrame.get(f) ?? {};
    if (k === 'j') e.j = true;
    if (k === 'a') e.a = true;
    byFrame.set(f, e);
  }

  const r = new Runner(game, seed);
  while (!r.done && r.frame < PHYS.maxFrames) {
    const e = byFrame.get(r.frame);
    r.step({ j: Boolean(e?.j), a: Boolean(e?.a) });
  }
  return r.result();
}

export const tierOf = (res: RunnerResult): RewardTier =>
  res.completed ? (res.hits === 0 ? 'perfect' : 'good') : 'fail';

/** What a result is worth. The rules engine and the sandbox both read this, so they cannot drift apart. */
export function rewardOf(game: MinigameId, res: RunnerResult): MinigameReward {
  const tier = tierOf(res);
  if (game === 'rail') {
    const gold = tier === 'perfect' ? 8 : tier === 'good' ? 5 : Math.floor(res.progress * 4);
    return { tier, gold, text: `${gold} gold from the supply train` };
  }
  if (tier === 'perfect') {
    return { tier, instant: true, defHpMult: 1, attHpMult: 1, text: 'the fortress falls at once (no battle)' };
  }
  if (tier === 'good') {
    return { tier, instant: false, defHpMult: 0.7, attHpMult: 1, text: 'defenders start at 70% strength' };
  }
  return { tier, instant: false, defHpMult: 1, attHpMult: 0.85, text: 'attackers start at 85% strength' };
}

/** Human-readable reward table for UIs and docs. */
export function rewardTable(game: MinigameId): ReadonlyArray<readonly [RewardTier, string]> {
  return game === 'rail'
    ? [
        ['perfect', 'finish with no hits: 8 gold'],
        ['good', 'finish: 5 gold'],
        ['fail', 'out of lives: floor(progress x 4) gold'],
      ]
    : [
        ['perfect', 'finish with no hits: instant capture'],
        ['good', 'finish: defenders -30% strength'],
        ['fail', 'out of lives: attackers -15% strength'],
      ];
}

/** Validates an input log coming from a client. Returns a clean array or null. */
export function cleanInputs(inputs: unknown): MinigameInput[] | null {
  if (!Array.isArray(inputs) || inputs.length > 3000) return null;
  const out: MinigameInput[] = [];
  for (const e of inputs) {
    if (!Array.isArray(e) || e.length !== 2) return null;
    const [f, k] = e as [unknown, unknown];
    if (typeof f !== 'number' || !Number.isInteger(f) || f < 0 || f > PHYS.maxFrames) return null;
    if (k !== 'j' && k !== 'a') return null;
    out.push([f, k]);
  }
  return out;
}
