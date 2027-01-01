// Rules packs: everything that makes a game variant. The engine never reads unit, event, terrain
// or map data directly; it asks for the pack named by the state: rulesFor(st).
// A pack may `extends` another one: objects merge key by key, arrays are replaced whole.

import baseModule from './base/index.js';
import hexagones from './base/hexagones.json' with { type: 'json' };
import { digest } from '../hash.js';
import { checkPack } from './validate.js';

export const DEFAULT_PACK = 'base';
const packs = new Map();
const rulesMap = new Map();

export const PACK_META = [
  { id: 'base', name: 'Banner Wars', description: 'Base game' },
  { id: 'frontier', name: 'Frontier', description: 'Frontier variant' },
  { id: 'setupTest', name: 'Setup Test', description: 'Setup test variant' },
];

const PACK_LOADERS = {
  frontier: () => import('./frontier/index.js'),
  setupTest: () => import('./setupTest/index.js'),
};

export const loadedPacks = new Map();
export const inflightPacks = new Map();
if (typeof packs.get('base') !== 'undefined') loadedPacks.set('base', packs.get('base'));


const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
/**
 * @param {any} base
 * @param {any} over
 * @returns {any}
 */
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

/**
 * Register a rules pack. `data` is the pack's raw data object; `rules` is the pack's rules module namespace.
 * @param {any} data
 * @param {any} [rules]
 * @returns {any}
 */
export function registerPack(data, rules) {
  if (rules === undefined && data && typeof data === 'object' && ('rules' in data) && ('data' in data)) {
    rules = data.rules;
    data = data.data;
  }
  const parent = data?.manifest?.extends;
  if (parent && !packs.has(parent)) throw new Error(`Unknown parent pack "${parent}".`);
  const parentPack = parent ? packs.get(parent) : null;
  const parentRaw = parentPack?.raw ?? null;
  const parentRules = parent ? (rulesMap.get(parent) ?? {}) : {};
  const mergedRules = rules ? { ...parentRules, ...rules } : parentRules;
  const raw = structuredClone(parent ? merge(parentRaw, data) : data);
  const errors = checkPack(raw, mergedRules);
  if (errors.length) throw new Error(`Pack "${raw.manifest.id}": ${errors.join(' ')}`);
  const rulesVersionChain = [
    ...(parentPack?.rulesVersionChain ?? []),
    { id: raw.manifest.id, rulesVersion: raw.manifest.rulesVersion ?? 1 },
  ];

  const unitKeys = Object.keys(raw.units);
  const territories = raw.map.territories;
  const order = (raw.config.casualtyOrder || []).filter(k => unitKeys.includes(k));
  const pack = Object.freeze({
    raw,
    data: raw,
    id: raw.manifest.id,
    version: raw.manifest.version,
    name: raw.manifest.name,
    rulesVersionChain,
    hash: digest({ data: raw, rulesVersionChain }),
    units: raw.units,
    unitKeys,
    roles: Object.fromEntries(unitKeys.filter(k => raw.units[k].role).map(k => [raw.units[k].role, k])),
    casualtyOrder: [...order, ...unitKeys.filter(k => !order.includes(k))],
    combat: raw.combat,
    woundThresholds: raw.WOUND_THRESHOLDS,
    config: raw.config,
    campaign: raw.config.campaign,
    events: raw.config.events,
    maxGarrison: raw.config.maxGarrison,
    colors: raw.config.playerColors,
    terrain: raw.terrain,
    tiles: raw.tiles,
    buildings: raw.buildings,
    sprites: buildSprites(raw),
    hexagones: { ...hexagones, ...(raw.hexagones || {}) },
    flow: raw.flow,
    rules: mergedRules,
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
  rulesMap.set(pack.id, mergedRules);
  return pack;
}

registerPack(baseModule.data, baseModule.rules);
const basePack = packs.get('base');
loadedPacks.set('base', basePack);



export async function loadPack(packId) {
  const id = typeof packId === 'string' ? packId : (packId?.pack || packId?.settings?.pack || 'base');
  if (loadedPacks.has(id)) return loadedPacks.get(id);
  if (inflightPacks.has(id)) return inflightPacks.get(id);
  const loader = PACK_LOADERS[id];
  if (!loader) throw new Error(`Unknown rules pack "${id}".`);
  const promise = (async () => {
    const mod = await loader();
    const packData = mod?.default ?? mod;
    const registered = registerPack(packData.data, packData.rules);
    loadedPacks.set(id, registered);
    return registered;
  })();
  inflightPacks.set(id, promise);
  try { return await promise; }
  finally { inflightPacks.delete(id); }
}

/** @returns {{ id: string, name: string }[]} */
export const listPacks = () => PACK_META.map(({ id, name }) => ({ id, name }));

/**
 * @param {any} [id]
 * @returns {any}
 */
export function getPack(id = DEFAULT_PACK) {
  const p = loadedPacks.get(id) || packs.get(id);
  if (!p) throw new Error(`Rules pack "${id}" is not loaded. Call await loadPack("${id}") first.`);
  return p;
}

/** The pack used by a state, a battle or a config. Anything without one uses the base rules. */
/**
 * @param {any} [x]
 * @returns {any}
 */
export const rulesFor = x => getPack(typeof x === 'string' ? x : (x?.settings?.pack?.id ?? x?.pack?.id ?? x?.pack ?? DEFAULT_PACK));
/** @type {typeof rulesFor} */
export const packFor = rulesFor;

/**
 * @param {any} [id]
 * @returns {{ id: string, version: any, hash: string }}
 */
export function packRef(id) {
  const { hash, version, id: packId } = getPack(id?.id ?? id ?? DEFAULT_PACK);
  return { id: packId, version, hash };
}

/**
 * @param {any} rules
 * @param {string} key
 * @param {string} trait
 * @returns {boolean}
 */
export const hasTrait = (rules, key, trait) => !!rules.units[key]?.traits?.includes(trait);

export { buildHexTerritoryFields } from '../hex.js';
