// Static game data loaded from JSON files under ./data/.
// Edit those JSON files (or swap them via rules.html) to balance or re-theme the game.

import unitsData from './data/units.json' with { type: 'json' };
import configData from './data/config.json' with { type: 'json' };
import mapData from './data/map.json' with { type: 'json' };
import combatData from './data/combat.json' with { type: 'json' };

export const MAP_W = configData.mapWidth;
export const MAP_H = configData.mapHeight;
export const MAX_GARRISON = configData.maxGarrison;

export const UNIT_KEYS = Object.keys(unitsData);
export const UNITS = unitsData;

export const COMBAT = combatData;
export const CAMPAIGN = configData.campaign;

export const TERRAIN_LABELS = configData.terrainLabels;
export const PLAYER_COLORS = configData.playerColors;
export const NEUTRAL_COLOR = configData.neutralColor;

export const TERRITORIES = mapData.territories;
export const TB = Object.fromEntries(TERRITORIES.map(t => [t.id, t]));

export const REGIONS = mapData.regions.map(r => ({
  ...r,
  territories: TERRITORIES.filter(t => t.region === r.id).map(t => t.id),
}));
export const REGION_BY_ID = Object.fromEntries(REGIONS.map(r => [r.id, r]));

export const EVENT_CHANCE = configData.eventChance;
export const EVENTS = configData.events;
