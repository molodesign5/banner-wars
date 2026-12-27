// Classic pack data under the names the browser UI uses. The rules engine does not import this:
// it reads the pack named by the game state (see packs/index.js).

import { getPack } from './packs/index.js';

const R = getPack('classic');
const config = R.config;

export const MAP_W = config.mapWidth;
export const MAP_H = config.mapHeight;
export const MAX_GARRISON = R.maxGarrison;
export const UNIT_KEYS = R.unitKeys;
export const UNITS = R.units;
export const COMBAT = R.combat;
export const CAMPAIGN = R.campaign;
export const TERRAIN_LABELS = config.terrainLabels;
export const PLAYER_COLORS = R.colors;
export const NEUTRAL_COLOR = config.neutralColor;
export const TERRITORIES = R.territories;
export const TB = R.tb;
export const REGIONS = R.regions;
export const REGION_BY_ID = Object.fromEntries(REGIONS.map(r => [r.id, r]));
export const EVENT_CHANCE = config.eventChance;
export const EVENTS = R.events;
