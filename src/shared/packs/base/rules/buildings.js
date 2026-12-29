// Building rules for the base pack. Default capture policy keeps buildings on the hexagon.
// Base itself ships no buildings; packs add them via data.buildings.

export const slotLimit = 3;

/**
 * @param {{ territory?: any }} ctx
 * @returns {any[]}
 */
export function onCapture({ territory }) {
  return territory.buildings ?? [];
}

/**
 * @param {{ st: any, player: any, territory: any, buildingId: string, defs?: any }} ctx
 * @returns {string | null}
 */
export function canBuild({ st, player, territory, buildingId, defs, slotLimit: limit = slotLimit }) {
  const def = (defs || {})[buildingId];
  if (!def) return 'Unknown building.';
  if (def.terrain && !def.terrain.includes(territory.terrain)) {
    return `Cannot build ${def.name} on ${territory.terrain}.`;
  }
  const built = territory.buildings ?? [];
  if (built.length >= limit) return `This territory already has the maximum of ${limit} buildings.`;
  if (built.includes(buildingId)) return `${def.name} is already built here.`;
  if (def.requires?.some(req => !built.includes(req))) {
    return `Missing prerequisite for ${def.name}.`;
  }
  for (const [res, amount] of Object.entries(def.cost ?? {})) {
    const have = res === 'gold' ? player.gold : (player.resources?.[res] ?? 0);
    if (have < amount) return `Not enough ${res}.`;
  }
  return null;
}
