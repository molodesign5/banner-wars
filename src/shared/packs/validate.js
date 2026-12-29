// Checks a raw pack before it is used. Returns a list of problems (empty = fine).

import { ops as baseEventOps } from './base/rules/events.js';
import baseUnits from './base/units.json' with { type: 'json' };

export const TRAITS = [...new Set(Object.values(baseUnits).flatMap(u => u.traits || []))];
export const EVENT_OPS = Object.keys(baseEventOps);

/**
 * @param {{ units?: any, config?: any, map?: any, terrain?: any, tiles?: any }} raw
 * @returns {string[]}
 */
export function checkPack({ units = {}, config = {}, map = {}, terrain = {}, tiles = {} }) {
  const errors = [];
  const keys = Object.keys(units);
  if (!keys.length || keys.length > 12) errors.push('A pack needs 1 to 12 units.');
  const roles = new Set(), starts = new Set();
  for (const k of keys) {
    const u = units[k];
    if (!/^[a-z][a-z0-9_]*$/i.test(k) || k in {}) errors.push(`Bad unit key "${k}".`);
    if (!u.name || !u.short) errors.push(`Unit ${k} needs a name and a short name.`);
    for (const f of ['cost', 'atk', 'hp', 'move', 'range']) if (!(u[f] > 0)) errors.push(`Unit ${k}: ${f} must be above 0.`);
    for (const t of u.traits || []) if (!TRAITS.includes(t)) errors.push(`Unit ${k}: unknown trait "${t}".`);
    if (u.role) { if (roles.has(u.role)) errors.push(`Two units have the role "${u.role}".`); roles.add(u.role); }
    for (const [side, [x, y]] of Object.entries(u.start || {})) {
      const inColumns = side === 'A' ? x === 0 || x === 1 : x === 6 || x === 7;
      if (!inColumns || !(y >= 0 && y < 6) || starts.has(`${x},${y}`)) errors.push(`Unit ${k}: bad or shared start tile.`);
      starts.add(`${x},${y}`);
    }
  }
  if (!roles.has('basic')) errors.push('One unit needs the role "basic".');
  for (const e of config.events || []) {
    if (!EVENT_OPS.includes(e.effect?.op)) errors.push(`Event ${e.id}: unknown effect.`);
    if (!e.text) errors.push(`Event ${e.id} has no text.`);
    if (!(e.weight >= 0)) errors.push(`Event ${e.id}: bad weight.`);
  }
  const regions = new Set((map.regions || []).map(r => r.id));
  if (!map.territories?.length) errors.push('The map has no territories.');
  for (const t of map.territories || []) if (!regions.has(t.region)) errors.push(`Territory ${t.id}: unknown region.`);
  if (!terrain.tiles?.p || !terrain.mix?.plain) errors.push('Terrain needs a "p" tile and a "plain" mix.');
  if (!tiles.pool?.length || !tiles.capital) errors.push('Tiles need a capital and a pool.');
  return errors;
}
