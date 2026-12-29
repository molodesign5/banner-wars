// Battle rules for the base pack: damage modifiers, abilities, and battle AI hooks.

/** @type {{ id: string, apply: (c: any) => number }[]} */
export const damageModifiers = [
  { id: 'weakInMelee', apply: c => c.has(c.att, 'weakInMelee') && c.distance === 1 ? c.mods.artilleryMeleeMult : 1 },
  { id: 'attackerTile', apply: c => c.tileMod(c.from, 'atkMod') },
  { id: 'defenderTile', apply: c => c.tileMod(c.def, 'defMod') },
  { id: 'fortress',     apply: c => c.def.side === 'D' && c.battle.fortress ? c.mods.fortressDefMult : 1 },
  { id: 'attackerBuilding', apply: c => c.att.side === 'A' ? (c.battle.attackerEffects?.atkMult ?? 1) : (c.battle.defenderEffects?.atkMult ?? 1) },
  { id: 'defenderBuilding', apply: c => c.def.side === 'D' ? (c.battle.defenderEffects?.defMult ?? 1) : (c.battle.attackerEffects?.defMult ?? 1) },
  { id: 'charge',       apply: c => !c.counter && c.has(c.att, 'charge') && c.att.moveDist >= c.mods.cavalryChargeMinDist ? c.mods.cavalryChargeMult : 1 },
  { id: 'counter',      apply: c => c.counter ? c.mods.counterMult : 1 },
];

/** @type {Record<string, any>} */
export const abilities = {};

/**
 * @param {any} battle
 * @returns {void}
 */
export function onTurnStart(battle) {}
