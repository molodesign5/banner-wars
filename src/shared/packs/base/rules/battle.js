// Battle rules for the base pack: damage modifiers, abilities, and battle AI hooks.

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
 * @param {any} battle
 * @returns {void}
 */
export function onTurnStart(battle) {}
