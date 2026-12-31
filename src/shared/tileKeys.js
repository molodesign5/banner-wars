export const TILE_KEYS = Object.freeze({
  PLAIN: 'plain',
  FOREST: 'forest',
  HILL: 'hill',
  LAKE: 'lake',
  FARMLAND: 'farmland',
  RUINS: 'ruins',
});

export const DEFAULT_HEX_POOL = Object.freeze({
  [TILE_KEYS.PLAIN]: 7,
  [TILE_KEYS.FOREST]: 5,
  [TILE_KEYS.HILL]: 4,
  [TILE_KEYS.LAKE]: 3,
  [TILE_KEYS.FARMLAND]: 3,
  [TILE_KEYS.RUINS]: 2,
});

export const LEGACY_TILE_ALIASES = Object.freeze({
  river: TILE_KEYS.LAKE,
  railway: TILE_KEYS.FARMLAND,
  fortress: TILE_KEYS.RUINS,
});

export const TILE_SPRITE_BY_KEY = Object.freeze({
  [TILE_KEYS.PLAIN]: 'hexPlain',
  [TILE_KEYS.FOREST]: 'hexForest',
  [TILE_KEYS.HILL]: 'hexHill',
  [TILE_KEYS.LAKE]: 'hexLake',
  [TILE_KEYS.FARMLAND]: 'hexFarmland',
  [TILE_KEYS.RUINS]: 'hexRuins',
});

export const MAP_TERRAIN_SPRITE = Object.freeze({
  [TILE_KEYS.PLAIN]: 'meadow',
  [TILE_KEYS.FOREST]: 'forest',
  [TILE_KEYS.HILL]: 'hill',
  river: 'water',
  [TILE_KEYS.LAKE]: 'water',
  [TILE_KEYS.FARMLAND]: 'meadow',
  [TILE_KEYS.RUINS]: 'meadow',
});
