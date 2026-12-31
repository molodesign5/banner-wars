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
 * Pure read-only preview of an attack between two stacks.
 * Does not mutate b or touch b.rng.
 * @param {any} b
 * @param {string} attackerStackId
 * @param {string} defenderStackId
 */
export function previewBattleAttack(b, attackerStackId, defenderStackId) {
  const att = B.getStack(b, attackerStackId);
  const def = B.getStack(b, defenderStackId);
  if (!att || !def || att.hp <= 0 || def.hp <= 0) {
    return { minDamage: 0, maxDamage: 0, modifiers: [], willCounter: false, counterMin: 0, counterMax: 0 };
  }
  const rules = rulesFor(b);
  const spread = rules?.combat?.modifiers?.damageVariance ?? 0;
  const ex = B.explainDamage(b, att, att.x, att.y, def, false);
  const total = ex.total;
  const minDamage = Math.round(total * (1 - spread / 2) * 10) / 10;
  const maxDamage = Math.round(total * (1 + spread / 2) * 10) / 10;
  const modifiers = (ex.factors || []).map(f => f.label || f.id || f.short);
  const dist = B.hexDist(def.x, def.y, att.x, att.y);
  const range = rules?.units?.[def.type]?.range ?? 0;
  const canRetaliate = dist <= range;
  const survives = def.hp > minDamage;
  const willCounter = canRetaliate && survives;
  let counterMin = 0, counterMax = 0;
  if (willCounter) {
    const cex = B.explainDamage(b, def, def.x, def.y, att, true);
    const ctotal = cex.total;
    counterMin = Math.round(ctotal * (1 - spread / 2) * 10) / 10;
    counterMax = Math.round(ctotal * (1 + spread / 2) * 10) / 10;
  }
  return { minDamage, maxDamage, modifiers, willCounter, counterMin, counterMax };
}

/**
 * @param {any} battle
 * @returns {void}
 */
export function onTurnStart(battle) {}