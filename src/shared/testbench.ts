// Test bench: run battles and mini-games in isolation, without a game, players or a map.
// Used by the sandbox page (sandbox.html), the CLI tools (tools/*-cli.mjs) and the tests, so
// all of them exercise exactly the engines the real game uses (battle.js, minigames.js).

import * as B from './battle.ts';
import type { BattleOutcome, BattleState, BattleTerrain, UnitCounts, UnitKey } from './battle.ts';
import { Runner, simulate, tierOf, rewardOf, generateCourse, GAMES } from './minigames.ts';
import type {
  FrameInput,
  MinigameId,
  MinigameInput,
  MinigameReward,
  ObstacleKind,
  RewardTier,
  RunnerResult,
} from './minigames.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export interface BattleConfig {
  attacker: UnitCounts;
  defender: UnitCounts;
  terrain: BattleTerrain;
  fortress: boolean;
  seed: number;
  attHpMult: number;
  defHpMult: number;
}

export interface BattleConfigInput {
  attacker?: Partial<UnitCounts>;
  defender?: Partial<UnitCounts>;
  terrain?: string;
  fortress?: boolean;
  seed?: number;
  attHpMult?: number;
  defHpMult?: number;
}

export interface BattleSummary {
  outcome: BattleOutcome | null;
  rounds: number;
  survivors: { A: UnitCounts; D: UnitCounts };
  losses: { A: number; D: number };
  log: string[];
}

export interface BattleStatsResult {
  n: number;
  attackerWins: number;
  defenderWins: number;
  timeouts: number;
  avgRounds: number;
  avgLossAttacker: number;
  avgLossDefender: number;
}

export interface VerifyRunResult {
  replay: RunnerResult;
  tier: RewardTier;
  reward: MinigameReward;
  matches: boolean | null;
}

export interface MinigameStatsResult {
  n: number;
  bot: Record<RewardTier, number>;
  idle: Record<RewardTier, number>;
  avgHits: number;
  avgProgress: number;
}

export interface CourseItemSummary {
  kind: ObstacleKind;
  x: number;
  w: number;
  h: number;
}

// ------------------------------------------------------------------------------------------------
// Battle Helpers & Presets
// ------------------------------------------------------------------------------------------------
export const zero = (): UnitCounts => ({ i: 0, c: 0, a: 0 });
export const totalOf = (u: UnitCounts): number => u.i + u.c + u.a;

/** "i=8,c=2,a=1" or "8i 2c 1a" -> { i: 8, c: 2, a: 1 } */
export function parseUnits(text: unknown): UnitCounts {
  const u = zero();
  for (const m of String(text ?? '').matchAll(/([ica])\s*=\s*(\d+)|(\d+)\s*([ica])/gi)) {
    const key = (m[1] ?? m[4]).toLowerCase() as UnitKey;
    u[key] = Number(m[2] ?? m[3]);
  }
  return u;
}

export const TERRAINS: readonly BattleTerrain[] = ['plain', 'forest', 'hill', 'river'];

/** Normalised scenario for one battle. */
export function battleConfig(o: BattleConfigInput = {}): BattleConfig {
  const terrain = TERRAINS.includes(o.terrain as BattleTerrain)
    ? (o.terrain as BattleTerrain)
    : 'plain';

  return {
    attacker: { ...zero(), ...o.attacker },
    defender: { ...zero(), ...o.defender },
    terrain,
    fortress: Boolean(o.fortress),
    seed: typeof o.seed === 'number' && Number.isInteger(o.seed) ? o.seed : 1,
    attHpMult: o.attHpMult ?? 1, // 0.85 = attackers after a failed Citadel Raid
    defHpMult: o.defHpMult ?? 1, // 0.7  = defenders after a good Citadel Raid
  };
}

export function makeBattle(cfg: BattleConfigInput): BattleState {
  const c = battleConfig(cfg);
  return B.createBattle({
    attacker: c.attacker,
    defender: c.defender,
    terrain: c.terrain,
    fortress: c.fortress,
    seed: c.seed,
    attHpMult: c.attHpMult,
    defHpMult: c.defHpMult,
    attackerId: 0,
    defenderId: 1,
    territory: 'Sandbox',
    from: 'Sandbox',
    names: { A: 'Attackers', D: 'Defenders' },
  });
}

export function summarizeBattle(cfg: BattleConfigInput, b: BattleState): BattleSummary {
  const c = battleConfig(cfg);
  const sa = B.survivors(b, 'A');
  const sd = B.survivors(b, 'D');

  return {
    outcome: b.result ? b.result.outcome : null, // 'A' | 'D' | 'timeout' | 'retreat'
    rounds: Math.min(b.round, b.maxRounds),
    survivors: { A: sa, D: sd },
    losses: {
      A: totalOf(c.attacker) - totalOf(sa),
      D: totalOf(c.defender) - totalOf(sd),
    },
    log: b.log.slice(),
  };
}

/** Plays one battle to the end with the built-in AI on both sides. */
export function runBattle(cfg: BattleConfigInput): BattleSummary {
  const b = makeBattle(cfg);
  B.autoResolve(b);
  return summarizeBattle(cfg, b);
}

/** Many battles with different seeds: win rates and averages, for balance work. */
export function battleStats(cfg: BattleConfigInput, n = 200): BattleStatsResult {
  const c = battleConfig(cfg);
  const acc = { n, A: 0, D: 0, timeout: 0, retreat: 0, rounds: 0, lossA: 0, lossD: 0 };

  for (let i = 0; i < n; i++) {
    const r = runBattle({ ...c, seed: c.seed + i * 7919 });
    if (r.outcome) {
      acc[r.outcome] = (acc[r.outcome] ?? 0) + 1;
    }
    acc.rounds += r.rounds;
    acc.lossA += r.losses.A;
    acc.lossD += r.losses.D;
  }

  return {
    n,
    attackerWins: acc.A / n,
    defenderWins: acc.D / n,
    timeouts: acc.timeout / n,
    avgRounds: acc.rounds / n,
    avgLossAttacker: acc.lossA / n,
    avgLossDefender: acc.lossD / n,
  };
}

export const SCENARIOS: Readonly<Record<string, BattleConfigInput>> = {
  'Even infantry fight': { attacker: { i: 8 }, defender: { i: 8 } },
  'Cavalry charge vs infantry': { attacker: { c: 6 }, defender: { i: 8 } },
  'Artillery siege of a fortress': { attacker: { a: 4, i: 4 }, defender: { i: 8 }, terrain: 'hill', fortress: true },
  'Mixed armies in a forest': { attacker: { i: 6, c: 3, a: 2 }, defender: { i: 6, c: 3, a: 2 }, terrain: 'forest' },
  'Outnumbered attackers': { attacker: { i: 3 }, defender: { i: 12 } },
  'After a failed Citadel Raid (-15%)': { attacker: { i: 8, a: 2 }, defender: { i: 8, a: 1 }, fortress: true, attHpMult: 0.85 },
  'After a good Citadel Raid (defenders -30%)': { attacker: { i: 8, a: 2 }, defender: { i: 8, a: 1 }, fortress: true, defHpMult: 0.7 },
};

// ------------------------------------------------------------------------------------------------
// Mini-games
// ------------------------------------------------------------------------------------------------

/** A scripted player that completes the course: returns its recorded inputs and the live result. */
export function botInputs(game: MinigameId, seed: number): { inputs: MinigameInput[]; result: RunnerResult } {
  const r = new Runner(game, seed);
  const inputs: MinigameInput[] = [];

  while (!r.done) {
    const inp: FrameInput = { j: false, a: false };
    const cx = r.x + 9;
    for (const o of r.obs) {
      if (o.dead || o.hit || o.x + o.w < r.x) continue;
      if (o.kind === 'gap') {
        if (cx >= o.x - 25 && cx < o.x + 4) inp.j = true;
      } else if (o.kind === 'guard') {
        if (o.x - r.x <= 40 && o.x - r.x > 0) inp.a = true;
      } else if (o.x - r.x <= 45 && o.x - r.x > 0) {
        inp.j = true;
      }
      break;
    }
    if (inp.j) inputs.push([r.frame, 'j']);
    if (inp.a) inputs.push([r.frame, 'a']);
    r.step(inp);
  }

  return { inputs, result: r.result() };
}

/** Replays an input log exactly as the authority would, and compares it with a claimed result. */
export function verifyRun(
  game: MinigameId,
  seed: number,
  inputs: readonly MinigameInput[],
  claimed?: RunnerResult | null
): VerifyRunResult {
  const replay = simulate(game, seed, inputs);
  return {
    replay,
    tier: tierOf(replay),
    reward: rewardOf(game, replay),
    matches: claimed ? JSON.stringify(replay) === JSON.stringify(claimed) : null,
  };
}

export function minigameStats(game: MinigameId, n = 100, seed0 = 1): MinigameStatsResult {
  const tiers: Record<RewardTier, number> = { perfect: 0, good: 0, fail: 0 };
  const idle: Record<RewardTier, number> = { perfect: 0, good: 0, fail: 0 };
  let hits = 0;
  let progress = 0;

  for (let i = 0; i < n; i++) {
    const seed = seed0 + i;
    const bot = botInputs(game, seed);
    tiers[tierOf(bot.result)]++;
    hits += bot.result.hits;
    progress += bot.result.progress;
    idle[tierOf(simulate(game, seed, []))]++;
  }

  return { n, bot: tiers, idle, avgHits: hits / n, avgProgress: progress / n };
}

export function describeCourse(game: MinigameId, seed: number): CourseItemSummary[] {
  return generateCourse(game, seed).map(o => ({ kind: o.kind, x: o.x, w: o.w, h: o.h }));
}

export { GAMES };
