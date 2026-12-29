// Deterministic side-scrolling runner used by both action mini-games.
// The client steps the sim live while recording inputs; the authority replays those inputs
// with `simulate()` and trusts only its own result. No DOM, no Math.random, no Date.

import { rnd } from './rng.js';

export const GAMES = {
  rail: {
    title: 'Rail Dash', length: 5200, speed: 3.6, lives: 3, canAttack: false,
    kinds: [['gap', 0.55], ['crate', 0.45]],
  },
  citadel: {
    title: 'Citadel Raid', length: 4600, speed: 3.3, lives: 3, canAttack: true,
    kinds: [['spikes', 0.3], ['barrel', 0.25], ['guard', 0.45]],
  },
};

export const KIND = {
  gap:    { w: 64, h: 0 },
  crate:  { w: 28, h: 30 },
  spikes: { w: 34, h: 16 },
  barrel: { w: 26, h: 32 },
  guard:  { w: 24, h: 80 },
};

export const PHYS = {
  jumpV: 9.5, gravity: 0.62, pw: 18, ph: 30,
  attackFrames: 10, attackCooldown: 26, reach: 56, maxFrames: 3000,
};

/**
 * @param {string} game
 * @param {number} seed
 * @returns {any[]}
 */
export function generateCourse(game, seed) {
  const g = GAMES[game];
  const h = { s: seed | 0 };
  const obs = [];
  let x = 450;
  while (x < g.length - 350) {
    const r = rnd(h);
    let acc = 0, kind = g.kinds[g.kinds.length - 1][0];
    for (const [k, wt] of g.kinds) { acc += wt; if (r < acc) { kind = k; break; } }
    const k = KIND[kind];
    obs.push({ kind, x: Math.round(x), w: k.w, h: k.h, dead: false, hit: false });
    x += k.w + 170 + rnd(h) * 130;
  }
  return obs;
}

/** @type {any} */
export class Runner {
  constructor(game, seed) {
    this.game = game;
    this.g = GAMES[game];
    this.obs = generateCourse(game, seed);
    this.x = 0; this.y = 0; this.vy = 0;
    this.frame = 0;
    this.lives = this.g.lives;
    this.hits = 0; this.kills = 0;
    this.invuln = 0; this.stagger = 0;
    this.atkT = 0; this.atkCd = 0;
    this.done = false; this.completed = false;
  }

  hurt() {
    if (this.invuln > 0) return;
    this.hits++; this.lives--;
    this.invuln = 60; this.stagger = 25;
    if (this.lives <= 0) { this.done = true; this.completed = false; }
  }

  /** inp = { j: bool, a: bool } for this frame. */
  step(inp) {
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
      if (this.y <= 0) { this.y = 0; this.vy = 0; }
    }
    const px0 = this.x, px1 = this.x + PHYS.pw;
    // guards: killed by the attack arc
    if (this.atkT > 0) {
      for (const o of this.obs) {
        if (o.kind === 'guard' && !o.dead && o.x <= px0 + PHYS.reach && o.x + o.w >= px0) {
          o.dead = true; this.kills++;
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
          this.x = o.x + o.w + 8; this.y = 0; this.vy = 0;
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
    if (!this.done && this.x >= this.g.length) { this.done = true; this.completed = true; }
    this.frame++;
    if (!this.done && this.frame >= PHYS.maxFrames) { this.done = true; this.completed = false; }
  }

  result() {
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
/**
 * @param {string} game
 * @param {number} seed
 * @param {any[]} inputs
 * @returns {any}
 */
export function simulate(game, seed, inputs) {
  const byFrame = new Map();
  for (const [f, k] of inputs) {
    const e = byFrame.get(f) || {};
    if (k === 'j') e.j = true;
    if (k === 'a') e.a = true;
    byFrame.set(f, e);
  }
  const r = new Runner(game, seed);
  while (!r.done && r.frame < PHYS.maxFrames) {
    const e = byFrame.get(r.frame);
    r.step({ j: !!(e && e.j), a: !!(e && e.a) });
  }
  return r.result();
}

/**
 * @param {any} res
 * @returns {string}
 */
export const tierOf = res => (res.completed ? (res.hits === 0 ? 'perfect' : 'good') : 'fail');

/** What a result is worth. The rules engine and the sandbox both read this, so they cannot drift apart. */
/**
 * @param {string} game
 * @param {any} res
 * @returns {any}
 */
export function rewardOf(game, res) {
  const tier = tierOf(res);
  if (game === 'rail') {
    const gold = tier === 'perfect' ? 8 : tier === 'good' ? 5 : Math.floor(res.progress * 4);
    return { tier, gold, text: `${gold} gold from the supply train` };
  }
  if (tier === 'perfect') return { tier, instant: true, defHpMult: 1, attHpMult: 1, text: 'the fortress falls at once (no battle)' };
  if (tier === 'good') return { tier, instant: false, defHpMult: 0.7, attHpMult: 1, text: 'defenders start at 70% strength' };
  return { tier, instant: false, defHpMult: 1, attHpMult: 0.85, text: 'attackers start at 85% strength' };
}

/** Human-readable reward table for UIs and docs. */
/**
 * @param {string} game
 * @returns {any[]}
 */
export function rewardTable(game) {
  return game === 'rail'
    ? [['perfect', 'finish with no hits: 8 gold'], ['good', 'finish: 5 gold'], ['fail', 'out of lives: floor(progress x 4) gold']]
    : [['perfect', 'finish with no hits: instant capture'], ['good', 'finish: defenders -30% strength'], ['fail', 'out of lives: attackers -15% strength']];
}

/** Validates an input log coming from a client. Returns a clean array or null. */
/**
 * @param {any} inputs
 * @returns {any[] | null}
 */
export function cleanInputs(inputs) {
  if (!Array.isArray(inputs) || inputs.length > 3000) return null;
  const out = [];
  for (const e of inputs) {
    if (!Array.isArray(e) || e.length !== 2) return null;
    const [f, k] = e;
    if (!Number.isInteger(f) || f < 0 || f > PHYS.maxFrames) return null;
    if (k !== 'j' && k !== 'a') return null;
    out.push([f, k]);
  }
  return out;
}
