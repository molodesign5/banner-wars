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
export const count = s => (s.hp > 0 ? Math.ceil(s.hp / (s.unitHp ?? unitHp(s.type)) - 1e-9) : 0);
const live = (b, side) => b.stacks.filter(s => s.hp > 0 && (!side || s.side === side));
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
      stacks.push({
        id: `${side}-${k}`, side, type: k, unitHp: unitHp(k, R),
        hp: Math.max(1, r1(units[k] * unitHp(k, R) * mult)), n0: units[k],
        x, y, moved: false, attacked: false, moveDist: 0,
      });
    }
  }
  const battle = {
    pack: R.id, grid: 'hex-odd-r', w: W, h: H, tiles, stacks, turn: 'A', round: 1, maxRounds: MAX_ROUNDS, rng,
    fortress: !!o.fortress, terrain: o.terrain, territory: o.territory, from: o.from,
    attackerEffects: o.attackerEffects || {}, defenderEffects: o.defenderEffects || {},
    attackerId: o.attackerId, defenderId: o.defenderId,
    names: o.names || { A: 'Attackers', D: 'Defenders' },
    result: null, log: ['The armies take the field.'],
  };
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
  const R = rulesFor(b);
  if (d0 > R.units[s.type].range) return 'Target is out of range.';
  const before = count(t);
  const spread = R.combat.modifiers.damageVariance;
  const roll = () => (1 - spread / 2) + spread * rnd(b.rng);
  const dmg = r1(calcDamage(b, s, s.x, s.y, t) * roll());
  hurt(t, dmg);
  say(b, `${label(b, s)} hits ${label(b, t)} for ${dmg} (${before - count(t)} lost).`);
  if (t.hp > 0 && d0 <= R.units[t.type].range) {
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
  if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(id)) return 'Stack already activated this round.';
  s.attacked = true; s.moved = true;
  if (Array.isArray(b.activatedStacks)) b.activatedStacks.push(id);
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
    case 'attack': return attack(b, a.stack, a.target);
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
    for (const s of live(b)) { s.moved = false; s.attacked = false; s.moveDist = 0; }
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


export function eligibleStrikeStacks(b, seat, phase) {
  const side = seat === 0 ? 'A' : 'D';
  const allowed = phase?.allowedActions || [];
  const attackAllowed = allowed.includes('BATTLE_ATTACK');
  const abilityAllowed = allowed.includes('BATTLE_ABILITY');
  const holdAllowed = allowed.includes('BATTLE_HOLD');
  const out = [];
  for (const s of live(b, side)) {
    if (s.hp <= 0 || s.attacked) continue;
    if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(s.id)) continue;
    let legal = false;
    if (holdAllowed) legal = true;
    if (attackAllowed && targetsFrom(b, s, s.x, s.y).length > 0) legal = true;
    if (abilityAllowed) legal = true;
    if (legal) out.push(s);
  }
  return out;
}

export function eligibleBattleStacks(b, seat, phase) {
  const side = seat === 0 ? 'A' : 'D';
  const allowed = phase?.allowedActions || [];
  const moveAllowed = allowed.includes('BATTLE_MOVE');
  const attackAllowed = allowed.includes('BATTLE_ATTACK');
  const holdAllowed = allowed.includes('BATTLE_HOLD');
  const abilityAllowed = allowed.includes('BATTLE_ABILITY');
  const out = [];
  for (const s of live(b, side)) {
    if (s.hp <= 0 || s.attacked) continue;
    if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(s.id)) continue;
    let legal = false;
    if (moveAllowed && !s.moved && reachable(b, s).size > 0) legal = true;
    if (attackAllowed && targetsFrom(b, s, s.x, s.y).length > 0) legal = true;
    if (holdAllowed) legal = true;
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
    case 'attack': err = attack(b, a.stack, a.target); break;
    case 'hold': err = hold(b, a.stackId ?? a.stack); break;
    case 'retreat': err = retreat(b); break;
    default: return 'Unknown battle action.';
  }
  if (err || b.result) return err;
  b.cursor = recordAction(b.cursor, pack, { type: actionType }, b.cursor.activeSeat);
  const strikePhase = (phase.id === 'battle_strike') || ((phase.allowedActions || []).includes('BATTLE_ATTACK') && !(phase.allowedActions || []).includes('BATTLE_MOVE'));
  // track activated stacks for strike phase
  if (strikePhase && (a.type === 'attack' || a.type === 'hold')) {
    const sid = a.type === 'hold' ? (a.stackId ?? a.stack) : a.stack;
    if (Array.isArray(b.activatedStacks) && !b.activatedStacks.includes(sid)) b.activatedStacks.push(sid);
  }
  const movePhase = phase.allowedActions.includes('BATTLE_MOVE') && !phase.allowedActions.includes('BATTLE_ATTACK');
  const hasLegalMove = live(b).some(s => !s.moved && !s.attacked && reachable(b, s).size > 0);
  const stillUnmoved = live(b).some(s => !s.moved && !s.attacked);
  const canStillMove = stillUnmoved && hasLegalMove;
  const legalLeft = (b, ph) => {
    const allowed = ph.allowedActions || [];
    const moveAllowed = allowed.includes('BATTLE_MOVE');
    const attackAllowed = allowed.includes('BATTLE_ATTACK');
    const holdAllowed = allowed.includes('BATTLE_HOLD');
    for (const s of live(b, b.turn)) {
      if (s.attacked) continue;
      if (moveAllowed && !s.moved && reachable(b, s).size > 0) return true;
      if (attackAllowed && targetsFrom(b, s, s.x, s.y).length > 0) return true;
      if (holdAllowed) return true;
    }
    return false;
  };
  if (Number.isInteger(phase.actionBudget) && b.cursor.actionsUsed >= phase.actionBudget) {
    if (movePhase && canStillMove) {
      const nextSeat = b.cursor.activeSeat === 0 ? 1 : 0;
      b.cursor = { ...b.cursor, activeSeat: nextSeat, seatOrderIndex: b.cursor.seats.indexOf(nextSeat), actedSeats: [], actionsUsed: 0 };
      b.turn = nextSeat === 0 ? 'A' : 'D';
      if (Array.isArray(b.activatedStacks)) b.activatedStacks = b.activatedStacks; // keep
    } else {
      advanceBattleFlow(b);
    }
  } else {
    const mine = live(b, b.turn);
    if (mine.length && mine.every(s => s.attacked)) advanceBattleFlow(b, true);
    else if (!legalLeft(b, phase)) advanceBattleFlow(b, true);
  }
  if (strikePhase) {
    const curSeat = b.cursor.activeSeat;
    const oppSeat = curSeat === 0 ? 1 : 0;
    const eligOpp = eligibleStrikeStacks(b, oppSeat, phase).length > 0;
    const eligCur = eligibleStrikeStacks(b, curSeat, phase).length > 0;
    if (eligOpp) {
      b.cursor = { ...b.cursor, activeSeat: oppSeat, seatOrderIndex: b.cursor.seats.indexOf(oppSeat), actionsUsed: 0 };
      b.turn = oppSeat === 0 ? 'A' : 'D';
    } else if (eligCur) {
      b.cursor = { ...b.cursor, actionsUsed: 0 };
    } else {
      if (Array.isArray(b.activatedStacks)) b.activatedStacks = [];
      advanceBattleFlow(b, true);
    }
    if (b.result) return null;
    return null;
  }
  if (!Number.isInteger(phase.actionBudget) && !legalLeft(b, phase)) advanceBattleFlow(b, true);
  return null;
}

/** Simple greedy AI for the side whose turn it is. Returns one action at a time. */
export function aiAction(b) {
  const R = rulesFor(b);
  const side = b.turn;
  const mine = live(b, side).filter(s => !s.attacked);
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
