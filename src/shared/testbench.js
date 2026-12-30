// Test bench: run battles and mini-games in isolation, without a game, players or a map.
// Used by the sandbox page (sandbox.html), the CLI tools (tools/*-cli.mjs) and the tests, so
// all of them exercise exactly the engines the real game uses (battle.js, minigames.js).

import * as B from './battle.js';
import { getPack, rulesFor, DEFAULT_PACK } from './packs/index.js';
import { Runner, simulate, tierOf, rewardOf, generateCourse, GAMES } from './minigames.js';

export const zero = pack => Object.fromEntries(getPack(pack).unitKeys.map(k => [k, 0]));
export const totalOf = u => Object.values(u).reduce((n, v) => n + v, 0);

/** "i=8,c=2,a=1" or "8i 2c 1a" -> { i: 8, c: 2, a: 1 } */
export function parseUnits(text, pack) {
  const u = zero(pack);
  for (const m of String(text || '').matchAll(/([a-z]\w*)\s*=\s*(\d+)|(\d+)\s*([a-z]\w*)/gi)) {
    const key = (m[1] || m[4]).toLowerCase();
    u[key] = Number(m[2] ?? m[3]);
  }
  return u;
}

export const TERRAINS = ['plain', 'forest', 'hill', 'river'];

/** Normalised scenario for one battle. */
export function battleConfig(o = {}) {
  const pack = o.pack ?? DEFAULT_PACK;
  return {
    ...(pack === DEFAULT_PACK ? {} : { pack }),
    attacker: { ...zero(pack), ...o.attacker },
    defender: { ...zero(pack), ...o.defender },
    terrain: TERRAINS.includes(o.terrain) ? o.terrain : 'plain',
    fortress: !!o.fortress,
    battleFlow: o.battleFlow ?? null,
    seed: Number.isInteger(o.seed) ? o.seed : 1,
    attHpMult: o.attHpMult ?? 1,   // 0.85 = attackers after a failed Citadel Raid
    defHpMult: o.defHpMult ?? 1,   // 0.7  = defenders after a good Citadel Raid
  };
}

export function makeBattle(cfg) {
  cfg = battleConfig(cfg);
  return B.createBattle({
    pack: rulesFor(cfg).id,
    attacker: cfg.attacker, defender: cfg.defender, terrain: cfg.terrain, fortress: cfg.fortress,
    seed: cfg.seed, attHpMult: cfg.attHpMult, defHpMult: cfg.defHpMult,
    attackerId: 0, defenderId: 1, territory: 'Sandbox', from: 'Sandbox',
    names: { A: 'Attackers', D: 'Defenders' },
    battleFlow: cfg.battleFlow,
  });
}

export function summarizeBattle(cfg, b) {
  cfg = battleConfig(cfg);
  const sa = B.survivors(b, 'A'), sd = B.survivors(b, 'D');
  return {
    outcome: b.result ? b.result.outcome : null,           // 'A' | 'D' | 'timeout' | 'retreat'
    rounds: Math.min(b.round, b.maxRounds),
    survivors: { A: sa, D: sd },
    losses: { A: totalOf(cfg.attacker) - totalOf(sa), D: totalOf(cfg.defender) - totalOf(sd) },
    log: b.log.slice(),
  };
}

/** Plays one battle to the end with the built-in AI on both sides. */
export function runBattle(cfg) {
  const b = makeBattle(cfg);
  B.autoResolve(b);
  return summarizeBattle(cfg, b);
}

/** Many battles with different seeds: win rates and averages, for balance work. */
export function battleStats(cfg, n = 200) {
  cfg = battleConfig(cfg);
  const acc = { n, A: 0, D: 0, timeout: 0, rounds: 0, lossA: 0, lossD: 0 };
  for (let i = 0; i < n; i++) {
    const r = runBattle({ ...cfg, seed: cfg.seed + i * 7919 });
    acc[r.outcome] = (acc[r.outcome] || 0) + 1;
    acc.rounds += r.rounds; acc.lossA += r.losses.A; acc.lossD += r.losses.D;
  }
  return {
    n,
    attackerWins: acc.A / n, defenderWins: acc.D / n, timeouts: acc.timeout / n,
    avgRounds: acc.rounds / n, avgLossAttacker: acc.lossA / n, avgLossDefender: acc.lossD / n,
  };
}

export const SCENARIOS = {
  'All in': { attacker: { i: 8, c: 8, a: 8 }, defender: { i: 8, c: 8, a: 8 } },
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
export function botInputs(game, seed) {
  const r = new Runner(game, seed), inputs = [];
  while (!r.done) {
    const inp = { j: false, a: false };
    const cx = r.x + 9;
    for (const o of r.obs) {
      if (o.dead || o.hit || o.x + o.w < r.x) continue;
      if (o.kind === 'gap') { if (cx >= o.x - 25 && cx < o.x + 4) inp.j = true; }
      else if (o.kind === 'guard') { if (o.x - r.x <= 40 && o.x - r.x > 0) inp.a = true; }
      else if (o.x - r.x <= 45 && o.x - r.x > 0) inp.j = true;
      break;
    }
    if (inp.j) inputs.push([r.frame, 'j']);
    if (inp.a) inputs.push([r.frame, 'a']);
    r.step(inp);
  }
  return { inputs, result: r.result() };
}

/** Replays an input log exactly as the authority would, and compares it with a claimed result. */
export function verifyRun(game, seed, inputs, claimed) {
  const replay = simulate(game, seed, inputs);
  return { replay, tier: tierOf(replay), reward: rewardOf(game, replay), matches: claimed ? JSON.stringify(replay) === JSON.stringify(claimed) : null };
}

export function minigameStats(game, n = 100, seed0 = 1) {
  const tiers = { perfect: 0, good: 0, fail: 0 }, idle = { perfect: 0, good: 0, fail: 0 };
  let hits = 0, progress = 0;
  for (let i = 0; i < n; i++) {
    const seed = seed0 + i;
    const bot = botInputs(game, seed);
    tiers[tierOf(bot.result)]++; hits += bot.result.hits; progress += bot.result.progress;
    idle[tierOf(simulate(game, seed, []))]++;
  }
  return { n, bot: tiers, idle, avgHits: hits / n, avgProgress: progress / n };
}

export function describeCourse(game, seed) {
  return generateCourse(game, seed).map(o => ({ kind: o.kind, x: o.x, w: o.w, h: o.h }));
}

export { GAMES };
