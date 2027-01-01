// Battle rules for the base pack: damage modifiers, abilities, and battle AI hooks.

import * as B from '../../../battle.js';
import { rulesFor } from '../../index.js';

/**
 * @typedef {{
 *   id: string,
 *   short: string,
 *   scope: 'tile' | 'stack' | 'pair' | 'battle',
 *   label: string | ((c: any) => string),
 *   apply: (c: any) => number,
 * }} DamageModifier
 */

/** @type {DamageModifier[]} */
export const damageModifiers = [
  {
    id: 'matchup',
    short: 'MATCH',
    scope: 'pair',
    label: c => `${c.attName} vs ${c.defName}`,
    apply: c => c.matchup ?? 1,
  },
  {
    id: 'weakInMelee',
    short: 'MELEE',
    scope: 'pair',
    label: c => `${c.attName} in melee`,
    apply: c => c.has(c.att, 'weakInMelee') && c.distance === 1 ? c.mods.artilleryMeleeMult : 1,
  },
  {
    id: 'attackerTile',
    short: 'ATK TILE',
    scope: 'tile',
    label: c => c.tileLabel(c.from, 'atkMod'),
    apply: c => c.tileMod(c.from, 'atkMod'),
  },
  {
    id: 'defenderTile',
    short: 'DEF TILE',
    scope: 'tile',
    label: c => c.tileLabel(c.def, 'defMod'),
    apply: c => c.tileMod(c.def, 'defMod'),
  },
  {
    id: 'fortress',
    short: 'FORT',
    scope: 'battle',
    label: 'Fortress cover',
    apply: c => c.def.side === 'D' && c.battle.fortress ? c.mods.fortressDefMult : 1,
  },
  {
    id: 'attackerBuilding',
    short: 'ATK EFF',
    scope: 'battle',
    label: 'Attacker site bonus',
    apply: c => c.att.side === 'A'
      ? (c.battle.attackerEffects?.atkMult ?? 1)
      : (c.battle.defenderEffects?.atkMult ?? 1),
  },
  {
    id: 'defenderBuilding',
    short: 'DEF EFF',
    scope: 'battle',
    label: 'Defender site bonus',
    apply: c => c.def.side === 'D'
      ? (c.battle.defenderEffects?.defMult ?? 1)
      : (c.battle.attackerEffects?.defMult ?? 1),
  },
  {
    id: 'charge',
    short: 'CHARGE',
    scope: 'stack',
    label: 'Cavalry charge',
    apply: c => !c.counter && c.has(c.att, 'charge') && c.att.moveDist >= c.mods.cavalryChargeMinDist
      ? c.mods.cavalryChargeMult
      : 1,
  },
  {
    id: 'counter',
    short: 'COUNTER',
    scope: 'pair',
    label: 'Counterattack',
    apply: c => c.counter ? c.mods.counterMult : 1,
  },
];

/** @type {Record<string, any>} */
export const abilities = {};

/**
 * Analytical distribution for a single rollExplodingD6 (capped at 5 rerolls).
 * Pure and read-only — never touches b.rng.
 */
function explodingD6Dist() {
  const dist = new Map();
  // Exact probabilities: p(6^k * r) = (1/6)^(k+1) for k in 0..4, r in 1..5; k=5, r in 1..6.
  for (let k = 0; k < 5; k++) {
    const p = (1 / 6) ** (k + 1);
    for (let r = 1; r <= 5; r++) {
      const val = k * 6 + r;
      const entry = dist.get(val) || { p: 0, pNonOne: 0 };
      entry.p += p;
      if (!(k === 0 && r === 1)) entry.pNonOne += p;
      dist.set(val, entry);
    }
  }
  const pCap = (1 / 6) ** 6;
  for (let r = 1; r <= 6; r++) {
    const val = 5 * 6 + r;
    const entry = dist.get(val) || { p: 0, pNonOne: 0 };
    entry.p += pCap;
    entry.pNonOne += pCap;
    dist.set(val, entry);
  }
  return dist;
}

const ED6_DIST = explodingD6Dist();

/**
 * Pure read-only preview of an attack between two stacks.
 * Computes analytical hit & wound probabilities using WOUND_THRESHOLDS.
 * Does not mutate b or touch b.rng.
 * @param {any} b
 * @param {string} attackerStackId
 * @param {string} defenderStackId
 */
export function previewBattleAttack(b, attackerStackId, defenderStackId) {
  const att = B.getStack(b, attackerStackId);
  const def = B.getStack(b, defenderStackId);
  if (!att || !def || att.hp <= 0 || def.hp <= 0) {
    return {
      minDamage: 0, maxDamage: 0, modifiers: [], willCounter: false, counterMin: 0, counterMax: 0,
      hitChance: 0, woundChance: 0, woundProbs: { none: 1, stunned: 0, light: 0, serious: 0, critical: 0, killed: 0 },
    };
  }
  const rules = rulesFor(b);
  const thresholds = rules.woundThresholds || rules.raw?.WOUND_THRESHOLDS;
  const attUnit = rules.units[att.type] || {};
  const defUnit = rules.units[def.type] || {};
  const dist = B.hexDist(def.x, def.y, att.x, att.y);
  const leadW = s => (Array.isArray(s.models) && s.models[0] ? s.models[0].w || 0 : 0);
  const isRanged = (attUnit.aim ?? 0) > 0 && dist > 1;

  let hitChance = 0;
  const modifiers = [];
  if (isRanged) {
    const tile = rules.terrain.tiles[b.tiles[att.y]?.[att.x]];
    const onHill = !!(b.tiles[att.y]?.[att.x] === 'h' || tile?.atkMod === 'hillAtkMult');
    const targetNumber = 6 + Math.max(0, dist - 2) - (onHill ? 1 : 0);
    if (onHill) modifiers.push('Highland +1 aim');
    for (const [val, { pNonOne }] of ED6_DIST) {
      if (val + (attUnit.aim ?? 0) >= targetNumber) hitChance += pNonOne;
    }
  } else {
    const effAtt = Math.max(0, (attUnit.att ?? 0) - leadW(att));
    const effDef = Math.max(0, (defUnit.def ?? 0) - leadW(def));
    const targetNumber = 4 + effDef;
    if (att.charged) modifiers.push('Charge (+2 INI, all ATK)');
    if (leadW(att) > 0) modifiers.push(`Attacker wound -${leadW(att)}`);
    if (leadW(def) > 0) modifiers.push(`Defender wound -${leadW(def)}`);
    for (const [val, { pNonOne }] of ED6_DIST) {
      if (val + effAtt >= targetNumber) hitChance += pNonOne;
    }
  }

  const woundProbs = { none: 0, stunned: 0, light: 0, serious: 0, critical: 0, killed: 0 };
  const strMinusRes = (attUnit.str ?? 0) - (defUnit.res ?? 0);
  for (const [val, { p }] of ED6_DIST) {
    const tier = B.woundTierFromRoll(val + strMinusRes, thresholds);
    woundProbs[tier] = (woundProbs[tier] || 0) + p;
  }
  const woundChance = 1 - woundProbs.none;

  const spread = rules?.combat?.modifiers?.damageVariance ?? 0;
  const ex = B.explainDamage(b, att, att.x, att.y, def, false);
  const total = ex.total;
  const minDamage = Math.round(total * (1 - spread / 2) * 10) / 10;
  const maxDamage = Math.round(total * (1 + spread / 2) * 10) / 10;
  const canRetaliate = dist === 1;
  const willCounter = canRetaliate && def.hp > 0;
  let counterMin = 0, counterMax = 0;
  if (willCounter) {
    const cex = B.explainDamage(b, def, def.x, def.y, att, true);
    const ctotal = cex.total;
    counterMin = Math.round(ctotal * (1 - spread / 2) * 10) / 10;
    counterMax = Math.round(ctotal * (1 + spread / 2) * 10) / 10;
  }
  return {
    minDamage,
    maxDamage,
    modifiers,
    willCounter,
    counterMin,
    counterMax,
    isRanged,
    hitChance: Math.round(hitChance * 1000) / 1000,
    woundChance: Math.round(woundChance * 1000) / 1000,
    woundProbs: Object.fromEntries(Object.entries(woundProbs).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
  };
}

/**
 * @param {any} battle
 * @returns {void}
 */
export function onTurnStart(battle) {}