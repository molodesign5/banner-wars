// Rules packs: everything that makes a game variant. The engine never reads unit, event, terrain
// or map data directly; it asks for the pack named by the state: rulesFor(st).
// A pack may `extends` another one: objects merge key by key, arrays are replaced whole.

import manifest from './classic/manifest.json' with { type: 'json' };
import units from './classic/units.json' with { type: 'json' };
import combat from './classic/combat.json' with { type: 'json' };
import config from './classic/config.json' with { type: 'json' };
import map from './classic/map.json' with { type: 'json' };
import terrain from './classic/terrain.json' with { type: 'json' };
import tiles from './classic/tiles.json' with { type: 'json' };
import sprites from './classic/sprites.json' with { type: 'json' };
import hexagones from './classic/hexagones.json' with { type: 'json' };
import starfall from './starfall/manifest.json' with { type: 'json' };
import starfallUnits from './starfall/units.json' with { type: 'json' };
import starfallCombat from './starfall/combat.json' with { type: 'json' };
import starfallConfig from './starfall/config.json' with { type: 'json' };
import starfallMap from './starfall/map.json' with { type: 'json' };
import { digest } from '../hash.js';
import { checkPack } from './validate.js';

export const DEFAULT_PACK = 'classic';
const packs = new Map();

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
export const merge = (base, over) => {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v);
  return out;
};

function buildSprites(raw) {
  const out = {};
  // Unit sprites: linked to unit keys
  for (const [key, u] of Object.entries(raw.units || {})) {
    if (u.sprite) out[key] = u.sprite;
    if (u.spriteAtk) out[key + '_atk'] = u.spriteAtk;
    if (u.spriteDef) out[key + '_def'] = u.spriteDef;
  }
  // Terrain tile sprites
  for (const [key, t] of Object.entries(raw.terrain?.tiles || {})) {
    if (t.sprite) out[key] = t.sprite;
  }
  return out;
}

/** raw = { manifest, units, combat, config, map, terrain, tiles } */
export function registerPack(input) {
  const parent = input.manifest.extends;
  if (parent && !packs.has(parent)) throw new Error(`Unknown parent pack "${parent}".`);
  const raw = structuredClone(parent ? merge(packs.get(parent).raw, input) : input);
  const errors = checkPack(raw);
  if (errors.length) throw new Error(`Pack "${raw.manifest.id}": ${errors.join(' ')}`);

  const unitKeys = Object.keys(raw.units);
  const territories = raw.map.territories;
  const order = (raw.config.casualtyOrder || []).filter(k => unitKeys.includes(k));
  const pack = Object.freeze({
    raw,
    id: raw.manifest.id,
    version: raw.manifest.version,
    name: raw.manifest.name,
    hash: digest(raw),
    units: raw.units,
    unitKeys,
    roles: Object.fromEntries(unitKeys.filter(k => raw.units[k].role).map(k => [raw.units[k].role, k])),
    casualtyOrder: [...order, ...unitKeys.filter(k => !order.includes(k))],
    combat: raw.combat,
    config: raw.config,
    campaign: raw.config.campaign,
    events: raw.config.events,
    maxGarrison: raw.config.maxGarrison,
    colors: raw.config.playerColors,
    terrain: raw.terrain,
    tiles: raw.tiles,
    sprites: buildSprites(raw),
    hexagones: raw.hexagones || {},
    territories: territories.map(t => {
      const hex = t.hex ? raw.hexagones?.[t.hex] : null;
      return hex ? { ...t, terrain: hex.terrain ?? t.terrain, fortress: hex.fortress ?? t.fortress, railway: hex.railway ?? t.railway, income: hex.income ?? t.income, hexSprite: hex.sprite } : t;
    }),
    tb: Object.fromEntries(territories.map(t => {
      const hex = t.hex ? raw.hexagones?.[t.hex] : null;
      const resolved = hex ? { ...t, terrain: hex.terrain ?? t.terrain, fortress: hex.fortress ?? t.fortress, railway: hex.railway ?? t.railway, income: hex.income ?? t.income, hexSprite: hex.sprite } : t;
      return [t.id, resolved];
    })),
    regions: raw.map.regions.map(r => ({ ...r, territories: territories.filter(t => t.region === r.id).map(t => t.id) })),
  });
  packs.set(pack.id, pack);
  return pack;
}

registerPack({ manifest, units, combat, config, map, terrain, tiles, sprites, hexagones });
registerPack({ manifest: starfall, units: starfallUnits, combat: starfallCombat, config: starfallConfig, map: starfallMap, sprites: {}, hexagones: {} });

export const listPacks = () => [...packs.values()].map(({ id, name }) => ({ id, name }));

export function getPack(id = DEFAULT_PACK) {
  const p = packs.get(id);
  if (!p) throw new Error(`Unknown rules pack "${id}".`);
  return p;
}

/** The pack used by a state, a battle or a config. Anything without one uses the classic rules. */
export const rulesFor = x => getPack(x?.settings?.pack?.id ?? x?.pack?.id ?? x?.pack ?? DEFAULT_PACK);

export function packRef(id) {
  const { hash, version, id: packId } = getPack(id?.id ?? id ?? DEFAULT_PACK);
  return { id: packId, version, hash };
}

export const hasTrait = (rules, key, trait) => !!rules.units[key]?.traits?.includes(trait);
