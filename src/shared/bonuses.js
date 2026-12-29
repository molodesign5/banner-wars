// Data-driven damage types, resistances and bonus rules. Values come from the pack.
const damageOf = u => u.damage || { physical: 1 };
const tile = (c, p) => c.battle.tiles[p.y][p.x];
const has = (R, s, t) => !!R.units[s.type].traits?.includes(t);

const CONDITIONS = {
  attackerUnit: (R, c, v) => c.att.type === v,
  defenderUnit: (R, c, v) => c.def.type === v,
  attackerTrait: (R, c, v) => has(R, c.att, v),
  defenderTrait: (R, c, v) => has(R, c.def, v),
  attackerTile: (R, c, v) => tile(c, c.from) === v,
  defenderTile: (R, c, v) => tile(c, c.def) === v,
  defenderSide: (R, c, v) => c.def.side === v,
  damageType: (R, c, v) => damageOf(R.units[c.att.type])[v] > 0,
  counter: (R, c, v) => c.counter === v,
};

/** Damage rule ids that every damage type of the attacker ignores. */
export function ignoredModifiers(R, att) {
  const lists = Object.entries(damageOf(R.units[att.type])).filter(([, s]) => s > 0)
    .map(([t]) => R.combat.damageTypes?.[t]?.ignores || []);
  return new Set((lists[0] || []).filter(id => lists.every(l => l.includes(id))));
}

export function packFactors(R, c) {
  const resist = R.units[c.def.type].resist || {};
  const mix = Object.entries(damageOf(R.units[c.att.type])).reduce((n, [t, s]) => n + s * (resist[t] ?? 1), 0);
  const out = [{ id: 'resist', short: 'RES', label: 'Damage type', mult: mix }];
  for (const [id, b] of Object.entries(R.combat.bonuses || {})) {
    if (Object.entries(b.when || {}).every(([k, v]) => CONDITIONS[k]?.(R, c, v))) {
      out.push({ id, short: b.short || 'BONUS', label: b.label || id, mult: b.mult });
    }
  }
  // The limit covers only these pack factors, so existing packs behave as before.
  const product = out.reduce((n, f) => n * f.mult, 1);
  const [min, max] = R.combat.limits || [0.25, 3];
  const capped = Math.min(max, Math.max(min, product));
  if (capped !== product) out.push({ id: 'limit', short: 'CAP', label: 'Bonus limit', mult: capped / product });
  return out;
}

export function checkBonuses(units, combat = {}, traits) {
  const errors = [];
  for (const [k, u] of Object.entries(units)) {
    if (u.damage) {
      const shares = Object.values(u.damage);
      if (!shares.every(s => s >= 0) || Math.abs(shares.reduce((a, b) => a + b, 0) - 1) > 1e-6) errors.push(`Unit ${k}: damage shares must add up to 1.`);
      for (const t of Object.keys(u.damage)) if (t !== 'physical' && !combat.damageTypes?.[t]) errors.push(`Unit ${k}: unknown damage type "${t}".`);
    }
    for (const v of Object.values(u.resist || {})) if (!(v > 0)) errors.push(`Unit ${k}: resist values must be above 0.`);
  }
  for (const [id, b] of Object.entries(combat.bonuses || {})) {
    if (!(b.mult > 0)) errors.push(`Bonus ${id}: mult must be above 0.`);
    for (const [k, v] of Object.entries(b.when || {})) {
      if (!CONDITIONS[k]) errors.push(`Bonus ${id}: unknown condition "${k}".`);
      if (k.endsWith('Trait') && !traits.has(v)) errors.push(`Bonus ${id}: unknown trait "${v}".`);
      if (k.endsWith('Unit') && !units[v]) errors.push(`Bonus ${id}: unknown unit "${v}".`);
    }
  }
  return errors;
}
