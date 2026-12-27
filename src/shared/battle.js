// Turn-based tactical battles. Each unit type is one "stack" on an 8x6 grid.
// Everything here is plain data + pure-ish functions (mutating the battle object passed in),
// so the same code runs in the browser, a Cloudflare Durable Object or a host peer.

import { UNITS, UNIT_KEYS, COMBAT } from './data.js';
import { rnd } from './rng.js';

export const W = 8, H = 6, MAX_ROUNDS = 8;
const TCOST = { p: 1, f: 2, h: 2 };
const MATCH = COMBAT.matchup;
const MODS = COMBAT.modifiers;
const MIX = {
  plain:  { f: 0.08, h: 0.08, w: 0.02 },
  forest: { f: 0.32, h: 0.05, w: 0.03 },
  hill:   { f: 0.08, h: 0.32, w: 0.03 },
  river:  { f: 0.06, h: 0.06, w: 0.16 },
};
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const key = (x, y) => x + ',' + y;

export const unitHp = type => UNITS[type]?.hp ?? 10;
export const count = s => (s.hp > 0 ? Math.ceil(s.hp / unitHp(s.type) - 1e-9) : 0);
const live = (b, side) => b.stacks.filter(s => s.hp > 0 && (!side || s.side === side));
export const stackAt = (b, x, y) => b.stacks.find(s => s.hp > 0 && s.x === x && s.y === y);
export const getStack = (b, id) => b.stacks.find(s => s.id === id);
const dist = (a, x, y) => Math.abs(a.x - x) + Math.abs(a.y - y);
const r1 = n => Math.round(n * 10) / 10;

export function createBattle(o) {
  const rng = { s: o.seed | 0 };
  const mix = MIX[o.terrain] || MIX.plain;
  const tiles = [];
  for (let y = 0; y < H; y++) {
    const row = [];
    for (let x = 0; x < W; x++) {
      if (x <= 1 || x >= W - 2) { row.push('p'); continue; }
      const r = rnd(rng);
      row.push(r < mix.w ? 'w' : r < mix.w + mix.f ? 'f' : r < mix.w + mix.f + mix.h ? 'h' : 'p');
    }
    tiles.push(row);
  }
  const POS = {
    A: { i: [1, 2], c: [1, 4], a: [0, 3] },
    D: { i: [W - 2, 3], c: [W - 2, 1], a: [W - 1, 2] },
  };
  const stacks = [];
  for (const side of ['A', 'D']) {
    const units = side === 'A' ? o.attacker : o.defender;
    const mult = side === 'A' ? (o.attHpMult ?? 1) : (o.defHpMult ?? 1);
    for (const k of UNIT_KEYS) {
      if (units[k] > 0) {
        const [x, y] = POS[side][k];
        stacks.push({
          id: `${side}-${k}`, side, type: k,
          hp: Math.max(1, r1(units[k] * unitHp(k) * mult)), n0: units[k],
          x, y, moved: false, attacked: false, moveDist: 0,
        });
      }
    }
  }
  return {
    w: W, h: H, tiles, stacks, turn: 'A', round: 1, maxRounds: MAX_ROUNDS, rng,
    fortress: !!o.fortress, terrain: o.terrain, territory: o.territory, from: o.from,
    attackerId: o.attackerId, defenderId: o.defenderId,
    names: o.names || { A: 'Attackers', D: 'Defenders' },
    result: null, log: ['The armies take the field.'],
  };
}

const say = (b, msg) => { b.log.push(msg); if (b.log.length > 40) b.log.shift(); };

/** Map "x,y" -> movement cost for every tile the stack can reach this turn. */
export function reachable(b, s) {
  const out = new Map();
  if (s.moved || s.attacked) return out;
  const mp = UNITS[s.type].move;
  const best = new Map([[key(s.x, s.y), 0]]);
  const open = [[s.x, s.y, 0]];
  while (open.length) {
    open.sort((p, q) => p[2] - q[2]);
    const [x, y, c] = open.shift();
    if (c > best.get(key(x, y))) continue;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const tile = b.tiles[ny][nx];
      if (tile === 'w' || stackAt(b, nx, ny)) continue;
      const nc = c + TCOST[tile];
      if (nc > mp) continue;
      const k = key(nx, ny);
      if (!best.has(k) || nc < best.get(k)) { best.set(k, nc); open.push([nx, ny, nc]); }
    }
  }
  best.delete(key(s.x, s.y));
  return best;
}

export function targetsFrom(b, s, x, y) {
  const r = UNITS[s.type].range;
  return live(b).filter(t => t.side !== s.side && dist(t, x, y) <= r);
}

export function calcDamage(b, att, ax, ay, def, counter = false) {
  const mult = MATCH[att.type]?.[def.type] ?? 1;
  let d = count(att) * UNITS[att.type].atk * mult;
  if (att.type === 'a' && dist(def, ax, ay) === 1) d *= MODS.artilleryMeleeMult;
  if (b.tiles[ay][ax] === 'h') d *= MODS.hillAtkMult;
  if (b.tiles[def.y][def.x] === 'f') d *= MODS.forestDefMult;
  if (def.side === 'D' && b.fortress) d *= MODS.fortressDefMult;
  if (!counter && att.type === 'c' && att.moveDist >= MODS.cavalryChargeMinDist) d *= MODS.cavalryChargeMult;
  if (counter) d *= MODS.counterMult;
  return d;
}

function hurt(s, d) { s.hp = Math.max(0, r1(s.hp - d)); }
const label = (b, s) => `${b.names[s.side]} ${UNITS[s.type].short}`;

function checkEnd(b) {
  if (!live(b, 'A').length) b.result = { outcome: 'D' };
  else if (!live(b, 'D').length) b.result = { outcome: 'A' };
}

export function move(b, id, x, y) {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id);
  if (!s || s.hp <= 0) return 'No such unit.';
  if (s.side !== b.turn) return 'Not that side\u2019s turn.';
  if (s.moved || s.attacked) return 'This unit has already moved.';
  const cost = reachable(b, s).get(key(x, y));
  if (cost === undefined) return 'Cannot reach that tile.';
  s.moveDist = Math.abs(s.x - x) + Math.abs(s.y - y);
  s.x = x; s.y = y; s.moved = true;
  autoEnd(b);
  return null;
}

export function attack(b, id, tid) {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id), t = getStack(b, tid);
  if (!s || s.hp <= 0) return 'No such unit.';
  if (s.side !== b.turn) return 'Not that side\u2019s turn.';
  if (s.attacked) return 'This unit has already acted.';
  if (!t || t.hp <= 0 || t.side === s.side) return 'Invalid target.';
  const d0 = dist(t, s.x, s.y);
  if (d0 > UNITS[s.type].range) return 'Target is out of range.';
  const before = count(t);
  const spread = MODS.damageVariance;
  const roll = () => (1 - spread / 2) + spread * rnd(b.rng);
  const dmg = r1(calcDamage(b, s, s.x, s.y, t) * roll());
  hurt(t, dmg);
  say(b, `${label(b, s)} hits ${label(b, t)} for ${dmg} (${before - count(t)} lost).`);
  if (t.hp > 0 && d0 <= UNITS[t.type].range) {
    const sb = count(s);
    const cd = r1(calcDamage(b, t, t.x, t.y, s, true) * roll());
    hurt(s, cd);
    say(b, `${label(b, t)} strikes back for ${cd} (${sb - count(s)} lost).`);
  }
  s.attacked = true; s.moved = true;
  checkEnd(b);
  autoEnd(b);
  return null;
}

export function hold(b, id) {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id);
  if (!s || s.hp <= 0 || s.side !== b.turn) return 'Invalid unit.';
  s.attacked = true; s.moved = true;
  autoEnd(b);
  return null;
}

function autoEnd(b) {
  if (b.result) return;
  for (const s of live(b, b.turn)) {
    if (s.attacked || targetsFrom(b, s, s.x, s.y).length) continue;
    // Let an unmoved unit reposition first. Once moved, or if it has no legal
    // move, no in-range target means it has no remaining action this turn.
    if (s.moved || reachable(b, s).size === 0) {
      s.attacked = true;
      say(b, `${label(b, s)} has no target and is done for this turn.`);
    }
  }
  if (live(b, b.turn).every(s => s.attacked)) endTurn(b);
}

export function endTurn(b) {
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
  for (const s of live(b, b.turn)) { s.moved = false; s.attacked = false; s.moveDist = 0; }
  autoEnd(b);
  return null;
}

export function retreat(b) {
  if (b.result) return 'The battle is over.';
  if (b.turn !== 'A') return 'Only the attacker can retreat, on their turn.';
  for (const s of live(b, 'A')) s.hp = Math.max(1, r1(s.hp * MODS.retreatKeepMult));
  b.result = { outcome: 'retreat' };
  say(b, 'The attackers retreat.');
  return null;
}

export function survivors(b, side) {
  const u = { i: 0, c: 0, a: 0 };
  for (const s of live(b, side)) u[s.type] = count(s);
  return u;
}

/** Generic entry point used by the rules engine and AI. */
export function perform(b, a) {
  switch (a.type) {
    case 'move': return move(b, a.stack, a.x, a.y);
    case 'attack': return attack(b, a.stack, a.target);
    case 'hold': return hold(b, a.stack);
    case 'end': return endTurn(b);
    case 'retreat': return retreat(b);
    default: return 'Unknown battle action.';
  }
}

/** Simple greedy AI for the side whose turn it is. Returns one action at a time. */
export function aiAction(b) {
  const side = b.turn;
  const mine = live(b, side).filter(s => !s.attacked);
  if (!mine.length) return { type: 'end' };
  const enemies = live(b, side === 'A' ? 'D' : 'A');
  let best = null;
  for (const s of mine) {
    const spots = [[s.x, s.y]];
    for (const k of reachable(b, s).keys()) spots.push(k.split(',').map(Number));
    for (const [x, y] of spots) {
      for (const t of targetsFrom(b, s, x, y)) {
        const dmg = Math.min(calcDamage(b, s, x, y, t), t.hp);
        const risk = dist(t, x, y) <= UNITS[t.type].range ? calcDamage(b, t, t.x, t.y, s, true) : 0;
        const score = dmg - 0.5 * risk;
        if (!best || score > best.score) best = { score, s, x, y, t };
      }
    }
  }
  if (best) {
    if (best.s.x !== best.x || best.s.y !== best.y) return { type: 'move', stack: best.s.id, x: best.x, y: best.y };
    return { type: 'attack', stack: best.s.id, target: best.t.id };
  }
  const s = mine.find(m => !m.moved);
  if (s && enemies.length) {
    const want = s.type === 'a' ? 3 : 1;
    const near = (x, y) => Math.min(...enemies.map(e => dist(e, x, y)));
    let bestSpot = null, bestScore = Math.abs(near(s.x, s.y) - want) * 10;
    for (const [k, c] of reachable(b, s)) {
      const [x, y] = k.split(',').map(Number);
      const sc = Math.abs(near(x, y) - want) * 10 + c;
      if (sc < bestScore) { bestScore = sc; bestSpot = [x, y]; }
    }
    if (bestSpot) return { type: 'move', stack: s.id, x: bestSpot[0], y: bestSpot[1] };
  }
  return { type: 'hold', stack: (s || mine[0]).id };
}

export function autoResolve(b) {
  for (let guard = 0; !b.result && guard < 600; guard++) {
    const err = perform(b, aiAction(b));
    if (err) { endTurn(b); }
  }
  if (!b.result) b.result = { outcome: 'timeout' };
}
