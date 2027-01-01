// Turn-based tactical battles. Each unit type is one "stack" on an 8x6 odd-r hex grid.
// Everything here is plain data + pure-ish functions (mutating the battle object passed in),
// so the same code runs in the browser, a Cloudflare Durable Object or a host peer.

import { getPack, rulesFor, hasTrait } from './packs/index.js';
import { rnd } from './rng.js';
import { packFactors, ignoredModifiers } from './bonuses.js';
import { createCursor, usesCustomBattleFlow, canRunAction, recordAction, advanceCursor, isLimitedPhase } from './engine/flowCursor.js';

export const W = 8, H = 6, MAX_ROUNDS = 8;

// Pointy-top hex neighbors in odd-r offset storage (odd rows shifted +0.5 hex right).
const HEX_DIRS = [
  [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]],
  [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]],
];

const key = (x, y) => x + ',' + y;
const neighbors = (x, y) => HEX_DIRS[y & 1].map(([dx, dy]) => [x + dx, y + dy]);
const toAxial = (x, y) => [x - ((y - (y & 1)) >> 1), y];

export const hexDist = (ax, ay, bx, by) => {
  const [aq, ar] = toAxial(ax, ay);
  const [bq, br] = toAxial(bx, by);
  const dq = aq - bq;
  const dr = ar - br;
  const ds = (-aq - ar) - (-bq - br);
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) >> 1;
};

export const unitHp = (type, R = getPack()) => R.units[type]?.hp ?? 10;
export const count = s => (Array.isArray(s.models) ? s.models.length : (s.hp > 0 ? Math.ceil(s.hp / (s.unitHp ?? unitHp(s.type)) - 1e-9) : 0));
const live = (b, side) => b.stacks.filter(s => s.hp > 0 && (!side || s.side === side));
export const stackKey = (s) => String(s?.id ?? s?.stackId);
export const stackAt = (b, x, y) => b.stacks.find(s => s.hp > 0 && s.x === x && s.y === y);
export const getStack = (b, id) => b.stacks.find(s => s.id === id);
const dist = (a, x, y) => hexDist(a.x, a.y, x, y);
const r1 = n => Math.round(n * 10) / 10;

/** Units without a start tile in the pack take the first free tile of their side's two columns. */
function deploy(R, side, types) {
  const taken = new Set(types.map(k => R.units[k].start?.[side]).filter(Boolean).map(([x, y]) => key(x, y)));
  const columns = side === 'A' ? [1, 0] : [W - 2, W - 1];
  return Object.fromEntries(types.map(k => {
    let spot = R.units[k].start?.[side];
    for (const x of columns) for (let y = 0; y < H && !spot; y++) {
      if (!taken.has(key(x, y))) { spot = [x, y]; taken.add(key(x, y)); }
    }
    return [k, spot];
  }));
}

export function rollExplodingD6(rng) {
  let d = Math.floor(rnd(rng) * 6) + 1;
  const naturalOne = d === 1;
  let total = d;
  let rerolls = 0;
  while (d === 6 && rerolls < 5) {
    d = Math.floor(rnd(rng) * 6) + 1;
    total += d;
    rerolls++;
  }
  return { total, naturalOne };
}

export function ensureModels(stack) {
  if (!stack) return [];
  if (!Array.isArray(stack.models)) {
    const n = Number.isInteger(stack.count) ? stack.count : (Number.isInteger(stack.n0) ? stack.n0 : 0);
    stack.models = Array.from({ length: n }, () => ({ w: 0, stunned: false }));
  }
  return stack.models;
}

export function syncStackCount(stack) {
  if (stack && Array.isArray(stack.models)) stack.count = stack.models.length;
  return stack;
}

export function combatDicePool(b, stack) {
  ensureModels(stack);
  const enemies = live(b).filter(t => t.side !== stack.side && hexDist(t.x, t.y, stack.x, stack.y) === 1);
  const adjEnemies = enemies.length;
  return 2 + Math.max(0, adjEnemies - 1);
}

export function resolveDiceSplit(b, stack, action, isHumanControlled, isCharging) {
  const pool = combatDicePool(b, stack);
  action = action || {};
  let atk, def;
  if (b.diceSplitMode === 'manual' && isHumanControlled) {
    const hasAtk = action.attackDice !== undefined;
    const hasDef = action.defenseDice !== undefined;
    if (hasAtk || hasDef) {
      atk = action.attackDice;
      def = action.defenseDice;
      if (!(Number.isInteger(atk) && Number.isInteger(def) && atk >= 0 && def >= 0 && atk + def === pool)) {
        return { ok: false, error: 'ATK and DEF dice must sum to ' + pool };
      }
    } else {
      atk = Math.ceil(pool / 2);
      def = pool - atk;
    }
  } else {
    if (isCharging) { atk = pool; def = 0; }
    else { atk = Math.ceil(pool / 2); def = pool - atk; }
  }
  return { ok: true, attackDice: atk, defenseDice: def };
}

export function woundTierFromRoll(score, thresholds) {
  const t = thresholds || getPack('base')?.woundThresholds || getPack('base')?.raw?.WOUND_THRESHOLDS;
  if (!t) return 'none';
  if (score >= t.killed) return 'killed';
  if (score >= t.critical) return 'critical';
  if (score >= t.serious) return 'serious';
  if (score >= t.light) return 'light';
  if (score >= t.stunned) return 'stunned';
  return 'none';
}

export function applyWoundTier(targetStack, tier) {
  ensureModels(targetStack);
  if (!targetStack || targetStack.models.length === 0 || tier === 'none') return;
  const m = targetStack.models[0];
  if (tier === 'stunned') { m.stunned = true; }
  else if (tier === 'killed') { targetStack.models.shift(); }
  else if (tier === 'light') { m.w += 1; if (m.w > 3) targetStack.models.shift(); }
  else if (tier === 'serious') { m.w += 2; if (m.w > 3) targetStack.models.shift(); }
  else if (tier === 'critical') { m.w += 3; if (m.w > 3) targetStack.models.shift(); }
  syncStackCount(targetStack);
  if (targetStack) {
    const uh = targetStack.unitHp || 1;
    targetStack.hp = targetStack.models.length ? targetStack.models.length * uh : 0;
  }
}

export function createBattle(o) {
  const R = rulesFor(o);
  const battleFlow = o.battleFlow || R.flow?.battleTurn;
  const flowPack = { ...R, flow: { ...R.flow, battleTurn: battleFlow } };
  const rng = { s: o.seed | 0 };
  const mix = R.terrain.mix[o.terrain] || R.terrain.mix.plain;
  const tiles = [];
  for (let y = 0; y < H; y++) {
    const row = [];
    for (let x = 0; x < W; x++) {
      if (x <= 1 || x >= W - 2) { row.push('p'); continue; }
      const r = rnd(rng);
      let acc = 0, tile = 'p';
      for (const [code, share] of mix) { acc += share; if (r < acc) { tile = code; break; } }
      row.push(tile);
    }
    tiles.push(row);
  }
  const stacks = [];
  for (const side of ['A', 'D']) {
    const units = side === 'A' ? o.attacker : o.defender;
    const mult = side === 'A' ? (o.attHpMult ?? 1) : (o.defHpMult ?? 1);
    const types = R.unitKeys.filter(k => units[k] > 0);
    const spots = deploy(R, side, types);
    for (const k of types) {
      const [x, y] = spots[k];
      const modelCount = Math.max(1, Math.round(units[k] * mult));
      stacks.push({
        id: `${side}-${k}`, side, type: k, unitHp: unitHp(k, R),
        hp: modelCount * unitHp(k, R), n0: units[k], count: modelCount,
        models: Array.from({ length: modelCount }, () => ({ w: 0, stunned: false })),
        charged: false,
        x, y, moved: false, attacked: false, moveDist: 0,
      });
    }
  }
  const battle = {
    pack: R.id, grid: 'hex-odd-r', w: W, h: H, tiles, stacks, turn: 'A', round: 1, maxRounds: MAX_ROUNDS, rng,
    fortress: !!o.fortress, terrain: o.terrain, territory: o.territory ?? null, from: o.from ?? null,
    attackerEffects: o.attackerEffects || {}, defenderEffects: o.defenderEffects || {},
    attackerId: o.attackerId ?? null, defenderId: o.defenderId ?? null,
    names: o.names || { A: 'Attackers', D: 'Defenders' },
    result: null, log: ['The armies take the field.'],
  };
  const settings = o.settings || o;
  battle.diceSplitMode = settings?.diceSplitMode === 'manual' ? 'manual' : 'auto';
  battle.maxRounds = battleFlow?.maxRounds ?? MAX_ROUNDS;
  battle.cursor = createCursor(flowPack, { round: 1, current: 0, players: [{ id: 0 }, { id: 1 }] }, 'battleTurn');
  battle.battleFlow = battleFlow;
  battle.flowManaged = usesCustomBattleFlow(flowPack);
  if (battleFlow?.phases?.some(p => p.actionBudget === 1 || p.actionBudget === '1')) battle.activatedStacks = [];
  return battle;
}

const say = (b, msg) => { b.log.push(msg); if (b.log.length > 40) b.log.shift(); };

/** Map "x,y" -> movement cost for every hex the stack can reach this turn. */
export function reachable(b, s) {
  const out = new Map();
  if (s.moved || s.attacked) return out;
  const R = rulesFor(b);
  const mp = R.units[s.type].move;
  const best = new Map([[key(s.x, s.y), 0]]);
  const open = [[s.x, s.y, 0]];
  while (open.length) {
    open.sort((p, q) => p[2] - q[2]);
    const [x, y, c] = open.shift();
    if (c > best.get(key(x, y))) continue;
    for (const [nx, ny] of neighbors(x, y)) {
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const tile = b.tiles[ny][nx];
      if (R.terrain.tiles[tile].passable === false || stackAt(b, nx, ny)) continue;
      const nc = c + R.terrain.tiles[tile].moveCost;
      if (nc > mp) continue;
      const k = key(nx, ny);
      if (!best.has(k) || nc < best.get(k)) { best.set(k, nc); open.push([nx, ny, nc]); }
    }
  }
  best.delete(key(s.x, s.y));
  return best;
}

export function targetsFrom(b, s, x, y) {
  const r = rulesFor(b).units[s.type].range;
  return live(b).filter(t => t.side !== s.side && dist(t, x, y) <= r);
}

function buildCombatContext(b, R, att, ax, ay, def, counter) {
  const MODS = R.combat.modifiers;
  const tileAt = pos => R.terrain.tiles[b.tiles[pos.y][pos.x]];
  return {
    att,
    def,
    attName: R.units[att.type]?.short ?? att.type,
    defName: R.units[def.type]?.short ?? def.type,
    matchup: R.combat.matchup[att.type]?.[def.type] ?? 1,
    distance: dist(def, ax, ay),
    from: { x: ax, y: ay },
    counter,
    battle: b,
    mods: MODS,
    has: (u, trait) => hasTrait(R, u.type, trait),
    tileMod: (pos, kind) => {
      const code = tileAt(pos)?.[kind];
      return code ? MODS[code] : 1;
    },
    tileLabel: (pos, kind) => {
      const t = tileAt(pos);
      const code = t?.[kind];
      return t?.[`${kind}Label`] ?? t?.name ?? code ?? kind;
    },
  };
}

/**
 * Evaluates all rule modifiers and returns both final unrolled damage and
 * display-ready bonus/malus chips for the map preview UI.
 */
export function explainDamage(b, att, ax, ay, def, counter = false) {
  const R = rulesFor(b);
  const ctx = buildCombatContext(b, R, att, ax, ay, def, counter);
  const base = count(att) * R.units[att.type].atk;
  const modifiers = R.rules?.battle?.damageModifiers ?? [];
  const factors = [];
  let total = base;

  const pushFactor = (id, short, scope, label, mult) => {
    if (Math.abs(mult - 1) < 1e-6) return;
    total *= mult;
    factors.push({
      id,
      short,
      scope,
      label,
      mult: Math.round(mult * 100) / 100,
      pct: Math.round((mult - 1) * 100),
      kind: mult > 1 ? 'bonus' : 'malus',
    });
  };

  if (!modifiers.some(m => m.id === 'matchup')) {
    pushFactor('matchup', 'MATCH', 'pair', `${ctx.attName} vs ${ctx.defName}`, ctx.matchup);
  }
  const ignored = ignoredModifiers(R, att);
  for (const m of modifiers) {
    if (ignored.has(m.id)) continue;
    const mult = m.apply(ctx) ?? 1;
    const text = typeof m.label === 'function' ? m.label(ctx) : (m.label ?? m.id);
    pushFactor(m.id, m.short ?? m.id, m.scope ?? 'pair', text, mult);
  }
  for (const f of packFactors(R, ctx)) pushFactor(f.id, f.short, 'pair', f.label, f.mult);

  return { base: r1(base), total, factors };
}

export function calcDamage(b, att, ax, ay, def, counter = false) {
  return explainDamage(b, att, ax, ay, def, counter).total;
}

/** Returns rule-driven badges for drawing directly on hex (x, y). */
export function tileModifiers(b, x, y) {
  const R = rulesFor(b);
  const MODS = R.combat.modifiers;
  const tile = R.terrain.tiles[b.tiles[y]?.[x]];
  const badges = [];
  if (!tile) return badges;

  if (tile.passable === false) {
    badges.push({ id: 'blocked', short: 'BLOCK', label: tile.name ?? 'Impassable', kind: 'malus' });
    return badges;
  }
  if (tile.moveCost > 1) {
    badges.push({
      id: 'moveCost',
      short: `MP ${tile.moveCost}`,
      label: `${tile.name ?? 'Rough'} move cost ${tile.moveCost}`,
      kind: 'malus',
    });
  }
  for (const kind of ['atkMod', 'defMod']) {
    const code = tile[kind];
    const mult = code ? MODS[code] : 1;
    if (!code || Math.abs(mult - 1) < 1e-6) continue;
    const pct = Math.round((mult - 1) * 100);
    const isAtk = kind === 'atkMod';
    badges.push({
      id: `${kind}:${code}`,
      short: `${isAtk ? 'ATK' : 'DMG'} ${pct > 0 ? '+' : ''}${pct}%`,
      label: tile[`${kind}Label`] ?? tile.name ?? code,
      kind: (isAtk ? mult > 1 : mult < 1) ? 'bonus' : 'malus',
    });
  }
  return badges;
}

function hurt(s, d) { s.hp = Math.max(0, r1(s.hp - d)); }
const label = (b, s) => `${b.names[s.side]} ${rulesFor(b).units[s.type].short}`;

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
  s.moveDist = dist(s, x, y);
  s.x = x; s.y = y; s.moved = true;
  ensureModels(s);
  const enemies = live(b).filter(t => t.side !== s.side);
  if (enemies.some(t => hexDist(t.x, t.y, s.x, s.y) === 1)) s.charged = true;
  autoEnd(b);
  return null;
}

export function attack(b, id, tid, action = {}) {
  if (b.result) return 'The battle is over.';
  const s = getStack(b, id), t = getStack(b, tid);
  if (!s || s.hp <= 0) return 'No such unit.';
  if (s.side !== b.turn) return 'Not that side\u2019s turn.';
  if (s.attacked) return 'This unit has already acted.';
  if (!t || t.hp <= 0 || t.side === s.side) return 'Invalid target.';
  const R = rulesFor(b);
  const thresholds = R.woundThresholds || R.raw?.WOUND_THRESHOLDS;
  const d0 = dist(t, s.x, s.y);
  if (d0 > R.units[s.type].range) return 'Target is out of range.';
  ensureModels(s); ensureModels(t);
  const isHumanControlled = action.isHumanControlled === true || action.humanControlled === true;
  const isCharging = !!s.charged;
  const attUnit = R.units[s.type];
  const defUnit = R.units[t.type];

  // Ranged attack (no melee parry dice)
  const aim = attUnit.aim ?? 0;
  if (aim > 0 && d0 > 1) {
    const shots = Math.max(1, s.models.length);
    let inflicted = 0;
    let hits = 0;
    const tile = R.terrain.tiles[b.tiles[s.y]?.[s.x]];
    const onHill = !!(b.tiles[s.y]?.[s.x] === 'h' || tile?.atkMod === 'hillAtkMult');
    const fortRes = b.fortress && t.side === 'D' ? 1 : 0;
    const targetNumber = 6 + Math.max(0, d0 - 2) - (onHill ? 1 : 0);
    for (let i = 0; i < shots && t.models.length > 0; i++) {
      const roll = rollExplodingD6(b.rng);
      if (!roll.naturalOne && roll.total + aim >= targetNumber) {
        hits++;
        const woundRoll = rollExplodingD6(b.rng).total + (attUnit.str ?? 0) - ((defUnit.res ?? 0) + fortRes);
        const tier = woundTierFromRoll(woundRoll, thresholds);
        applyWoundTier(t, tier);
        if (tier !== 'none') inflicted++;
      }
    }
    say(b, `${label(b, s)} shoots ${label(b, t)}: ${hits}/${shots} hit(s), ${inflicted} wound(s).`);
    s.attacked = true; s.moved = true;
    checkEnd(b);
    autoEnd(b);
    return null;
  }

  // Melee clash (adjacent)
  if (d0 !== 1) return 'Target is out of range.';
  const attSplit = resolveDiceSplit(b, s, action, isHumanControlled, isCharging);
  if (!attSplit.ok) return attSplit.error;
  const defSplit = resolveDiceSplit(b, t, {}, false, false);

  const leadW = st => st.models[0]?.w || 0;
  const atkInit = (attUnit.ini ?? 0) + (s.charged ? 2 : 0) - leadW(s);
  const defInit = (defUnit.ini ?? 0) - leadW(t);
  const order = atkInit >= defInit
    ? [[s, t, attUnit, defUnit, attSplit.attackDice, defSplit.defenseDice], [t, s, defUnit, attUnit, defSplit.attackDice, attSplit.defenseDice]]
    : [[t, s, defUnit, attUnit, defSplit.attackDice, attSplit.defenseDice], [s, t, attUnit, defUnit, attSplit.attackDice, defSplit.defenseDice]];

  const resolveStrike = (striker, defender, strikerUnit, defenderUnit, atkDice, defDice) => {
    if (striker.models.length === 0 || defender.models.length === 0) return;
    const fortBonus = b.fortress && defender.side === 'D' ? 1 : 0;
    const effAtt = Math.max(0, (strikerUnit.att ?? 0) - leadW(striker));
    const effDef = Math.max(0, (defenderUnit.def ?? 0) + fortBonus - leadW(defender));
    const totalAtkDice = atkDice * striker.models.length;
    const totalDefDice = defDice * defender.models.length;
    const hits = [];
    for (let i = 0; i < totalAtkDice; i++) {
      const r = rollExplodingD6(b.rng);
      const score = r.total + effAtt;
      if (!r.naturalOne && score >= 4 + effDef) hits.push(score);
    }
    hits.sort((a, c) => c - a);

    const parries = [];
    for (let i = 0; i < totalDefDice; i++) {
      const r = rollExplodingD6(b.rng);
      parries.push(r.total + effDef);
    }
    parries.sort((a, c) => c - a);

    const remaining = [...hits];
    for (const p of parries) {
      const idx = remaining.findIndex(h => p >= h);
      if (idx >= 0) remaining.splice(idx, 1);
    }

    let inflicted = 0;
    for (let i = 0; i < remaining.length; i++) {
      if (defender.models.length === 0) break;
      const woundRoll = rollExplodingD6(b.rng).total + (strikerUnit.str ?? 0) - ((defenderUnit.res ?? 0) + fortBonus);
      const tier = woundTierFromRoll(woundRoll, thresholds);
      applyWoundTier(defender, tier);
      if (tier !== 'none') inflicted++;
    }
    say(b, `${label(b, striker)} strikes ${label(b, defender)}: ${hits.length} hit(s), ${hits.length - remaining.length} parried, ${inflicted} wound(s).`);
  };

  for (const args of order) {
    resolveStrike(...args);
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
  if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(String(id))) return 'Stack already activated this round.';
  if (!b.flowManaged) {
    s.attacked = true; s.moved = true;
  }
  if (Array.isArray(b.activatedStacks)) { const k = String(id); if (!b.activatedStacks.includes(k)) b.activatedStacks.push(k); }
  autoEnd(b);
  return null;
}

function autoEnd(b) {
  if (b.flowManaged) return;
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
  if (b.flowManaged) { advanceBattleFlow(b, true); return null; }
  b.turn = b.turn === 'A' ? 'D' : 'A';
  if (b.turn === 'A') {
    b.round++;
    if (b.round > b.maxRounds) {
      b.result = { outcome: 'timeout' };
      say(b, 'Night falls. The attackers withdraw.');
      return null;
    }
    for (const s of live(b)) {
      s.charged = false;
      ensureModels(s);
      for (const m of s.models) m.stunned = false;
    }
  }
  for (const s of live(b, b.turn)) { s.moved = false; s.attacked = false; s.moveDist = 0; }
  autoEnd(b);
  return null;
}

export function retreat(b) {
  if (b.result) return 'The battle is over.';
  if (b.turn !== 'A') return 'Only the attacker can retreat, on their turn.';
  for (const s of live(b, 'A')) s.hp = Math.max(1, r1(s.hp * rulesFor(b).combat.modifiers.retreatKeepMult));
  b.result = { outcome: 'retreat' };
  say(b, 'The attackers retreat.');
  return null;
}

export function survivors(b, side) {
  const u = Object.fromEntries(rulesFor(b).unitKeys.map(k => [k, 0]));
  for (const s of live(b, side)) u[s.type] = count(s);
  return u;
}

/** Generic entry point used by the rules engine and AI. */
export function perform(b, a) {
  if (b.flowManaged) return performWithFlow(b, a);
  switch (a.type) {
    case 'move': return move(b, a.stack, a.x, a.y);
    case 'attack': return attack(b, a.stack, a.target, a);
    case 'hold': return hold(b, a.stackId ?? a.stack);
    case 'end': return endTurn(b);
    case 'retreat': return retreat(b);
    default: return 'Unknown battle action.';
  }
}

function flowPack(b) {
  const R = rulesFor(b);
  return { ...R, flow: { ...R.flow, battleTurn: b.battleFlow || R.flow?.battleTurn } };
}

function syncBattleFlow(b, beforeRound) {
  const seat = b.cursor.activeSeat;
  b.turn = seat === 0 ? 'A' : 'D';
  if (b.cursor.round !== beforeRound) {
    b.round = b.cursor.round;
    if (b.round > b.maxRounds) {
      b.result = { outcome: 'timeout' };
      say(b, 'The battle reaches its round limit.');
      return;
    }
    for (const s of live(b)) {
      s.moved = false; s.attacked = false; s.moveDist = 0;
      s.charged = false;
      ensureModels(s);
      for (const m of s.models) m.stunned = false;
    }
    if (Array.isArray(b.activatedStacks)) b.activatedStacks = [];
  }
}

function advanceBattleFlow(b, force = false) {
  const beforeRound = b.cursor.round;
  const beforePhase = b.cursor.phaseIndex;
  b.cursor = advanceCursor(b.cursor, flowPack(b), { seatId: b.turn === 'A' ? 0 : 1, force });
  if (b.cursor.phaseIndex !== beforePhase && Array.isArray(b.activatedStacks)) b.activatedStacks = [];
  syncBattleFlow(b, beforeRound);
}


const UNIT_PHASE_ACTIONS = new Set(['BATTLE_MOVE', 'BATTLE_ATTACK', 'BATTLE_ABILITY']);
export function eligibleBattleStacks(b, seat, phase) {
  const side = seat === 0 ? 'A' : 'D';
  const unitActions = (phase?.allowedActions || []).filter(act => UNIT_PHASE_ACTIONS.has(act));
  const moveAllowed = unitActions.includes('BATTLE_MOVE');
  const attackAllowed = unitActions.includes('BATTLE_ATTACK');
  const abilityAllowed = unitActions.includes('BATTLE_ABILITY');
  const out = [];
  for (const s of live(b, side)) {
    if (s.hp <= 0 || s.attacked) continue;
    if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(stackKey(s))) continue;
    let legal = false;
    if (moveAllowed && !s.moved && reachable(b, s).size > 0) legal = true;
    if (attackAllowed && targetsFrom(b, s, s.x, s.y).length > 0) legal = true;
    if (abilityAllowed) legal = true;
    if (legal) out.push(s);
  }
  return out;
}
function performWithFlow(b, a) {
  if (b.result) return 'The battle is over.';
  const names = { move: 'BATTLE_MOVE', attack: 'BATTLE_ATTACK', hold: 'BATTLE_HOLD', end: 'BATTLE_PASS', retreat: 'BATTLE_RETREAT' };
  const actionType = names[a.type];
  const pack = flowPack(b);
  const phase = pack.flow.battleTurn.phases[b.cursor.phaseIndex];
  if (a.type === 'end') {
    if (isLimitedPhase(phase) && eligibleBattleStacks(b, b.cursor.activeSeat, phase).length > 0) {
      return 'Activate or skip all ready units first.';
    }
    advanceBattleFlow(b, true);
    let hops = 1;
    while (hops < 8 && !b.result) {
      const nextPack = flowPack(b);
      const nextPhase = nextPack.flow.battleTurn.phases[b.cursor.phaseIndex];
      if (eligibleBattleStacks(b, b.cursor.activeSeat, nextPhase).length > 0) break;
      advanceBattleFlow(b, true);
      hops++;
    }
    return null;
  }
  const gate = canRunAction(b.cursor, pack, { type: actionType });
  if (!gate.ok) return gate.error;
  const active = b.cursor.activeSeat === 0 ? 'A' : 'D';
  if (b.turn !== active) return 'It is not the active flow seat\'s turn.';
  let err;
  switch (a.type) {
    case 'move': err = move(b, a.stack, a.x, a.y); break;
    case 'attack': err = attack(b, a.stack, a.target, a); break;
    case 'hold': err = hold(b, a.stackId ?? a.stack); break;
    case 'retreat': err = retreat(b); break;
    default: return 'Unknown battle action.';
  }
  if (err || b.result) return err;
  b.cursor = recordAction(b.cursor, pack, { type: actionType }, b.cursor.activeSeat);
  const resolvedStack = (a.type === 'hold') ? getStack(b, a.stackId ?? a.stack) : getStack(b, a.stack);
  if (a.type !== 'retreat' && Array.isArray(b.activatedStacks)) {
    const sid = resolvedStack ? stackKey(resolvedStack) : (a.stackId ?? a.stack);
    if (sid != null) { const k = String(sid); if (!b.activatedStacks.includes(k)) b.activatedStacks.push(k); }
  }

  function advancePhaseOnce() {
    const flow = flowPack(b).flow.battleTurn;
    const phases = flow.phases || [];
    const nextIndex = (b.cursor.phaseIndex + 1) % phases.length;
    const wrapped = nextIndex === 0;
    const nextRound = wrapped ? b.cursor.round + 1 : b.cursor.round;
    b.cursor = {
      ...b.cursor,
      phaseIndex: nextIndex,
      round: nextRound,
      actionsUsed: 0,
    };
    if (Array.isArray(b.activatedStacks)) b.activatedStacks = [];
    if (wrapped) {
      b.round = nextRound;
      if (b.round > b.maxRounds) {
        b.result = { outcome: 'timeout' };
        say(b, 'The battle reaches its round limit.');
        return;
      }
      for (const s of live(b)) { s.moved = false; s.attacked = false; s.moveDist = 0; s.charged = false; ensureModels(s); for (const m of s.models) m.stunned = false; }
    }
  }

  function runTransition() {
    const flow = flowPack(b).flow.battleTurn;
    const phases = flow.phases || [];
    const maxHops = Math.max(2, phases.length * 2);
    const actingSeat = b.cursor.activeSeat;
    const otherSeat = actingSeat === 0 ? 1 : 0;
    const curPhase = phases[b.cursor.phaseIndex];
    const turnSlice = Number.isInteger(curPhase?.actionsPerTurn) && curPhase.actionsPerTurn > 0
      ? curPhase.actionsPerTurn
      : (Number.isInteger(curPhase?.actionBudget) && curPhase.actionBudget > 0 ? curPhase.actionBudget : 1);

    const curE = eligibleBattleStacks(b, actingSeat, curPhase);
    const oppE = eligibleBattleStacks(b, otherSeat, curPhase);

    if (curE.length > 0 || oppE.length > 0) {
      if (b.cursor.actionsUsed < turnSlice && curE.length > 0) {
        b.turn = actingSeat === 0 ? 'A' : 'D';
        return;
      }
      const nextSeat = oppE.length > 0 ? otherSeat : actingSeat;
      b.cursor = {
        ...b.cursor,
        activeSeat: nextSeat,
        seatOrderIndex: b.cursor.seats.indexOf(nextSeat),
        actionsUsed: 0,
      };
      b.turn = nextSeat === 0 ? 'A' : 'D';
      return;
    }

    for (let hop = 0; hop < maxHops && !b.result; hop++) {
      advancePhaseOnce();
      if (b.result) return;
      const nextPhase = phases[b.cursor.phaseIndex];
      const seat0 = 0;
      const seat1 = 1;
      const e0 = eligibleBattleStacks(b, seat0, nextPhase);
      const e1 = eligibleBattleStacks(b, seat1, nextPhase);
      if (e0.length > 0 || e1.length > 0) {
        const startSeat = e0.length > 0 ? seat0 : seat1;
        b.cursor = {
          ...b.cursor,
          activeSeat: startSeat,
          seatOrderIndex: b.cursor.seats.indexOf(startSeat),
          actionsUsed: 0,
        };
        b.turn = startSeat === 0 ? 'A' : 'D';
        return;
      }
    }
  }
  runTransition();
  if (b.result) return null;
  return null;
}

/** Simple greedy AI for the side whose turn it is. Returns one action at a time. */
export function aiAction(b) {
  const R = rulesFor(b);
  const side = b.turn;
  const mine = live(b, side).filter(s => !s.attacked && !(Array.isArray(b.activatedStacks) && b.activatedStacks.includes(stackKey(s))));
  if (b.flowManaged) {
    const phase = b.battleFlow.phases[b.cursor.phaseIndex];
    const allowed = phase.allowedActions;
    if (allowed.includes('BATTLE_MOVE') && !allowed.includes('BATTLE_ATTACK')) {
      const enemies = b.stacks.filter(s => s.hp > 0 && s.side !== side);
      for (const s of mine) {
        if (s.moved) continue;
        if (enemies.length) {
          const want = Math.max(1, R.units[s.type].range);
          const near = (x, y) => Math.min(...enemies.map(e => dist(e, x, y)));
          let bestSpot = null, bestScore = Infinity;
          for (const [k, c] of reachable(b, s)) {
            const [x, y] = k.split(',').map(Number);
            const sc = Math.abs(near(x, y) - want) * 10 + c;
            if (sc < bestScore) { bestScore = sc; bestSpot = [x, y]; }
          }
          if (bestSpot) return { type: 'move', stack: s.id, x: bestSpot[0], y: bestSpot[1] };
        }
        const spot = reachable(b, s).keys().next().value;
        if (spot) { const [x, y] = spot.split(',').map(Number); return { type: 'move', stack: s.id, x, y }; }
      }
      return { type: 'end' };
    }
    if (allowed.includes('BATTLE_ATTACK') && !allowed.includes('BATTLE_MOVE')) {
      for (const s of mine) {
        const target = targetsFrom(b, s, s.x, s.y)[0];
        if (target) return { type: 'attack', stack: s.id, target: target.id };
      }
      return mine.length ? { type: 'hold', stack: mine[0].id } : { type: 'end' };
    }
  }
  if (!mine.length) return { type: 'end' };
  const enemies = live(b, side === 'A' ? 'D' : 'A');
  let best = null;
  for (const s of mine) {
    const spots = [[s.x, s.y]];
    for (const k of reachable(b, s).keys()) spots.push(k.split(',').map(Number));
    for (const [x, y] of spots) {
      for (const t of targetsFrom(b, s, x, y)) {
        const dmg = Math.min(calcDamage(b, s, x, y, t), t.hp);
        const risk = dist(t, x, y) <= R.units[t.type].range ? calcDamage(b, t, t.x, t.y, s, true) : 0;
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
    const want = Math.max(1, R.units[s.type].range);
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


export function battleMoveAllowed(b) {
  if (!b?.flowManaged) return true;
  const phase = b?.battleFlow?.phases?.[b?.cursor?.phaseIndex];
  return !!(phase?.allowedActions || []).includes('BATTLE_MOVE');
}

export function movePhaseLabel(b) {
  const phases = b?.battleFlow?.phases || [];
  const p = phases.find(ph => (ph.allowedActions || []).includes('BATTLE_MOVE'));
  return p?.label || p?.id || 'Positioning';
}

export { isLimitedPhase } from './engine/flowCursor.js';
