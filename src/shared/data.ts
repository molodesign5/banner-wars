export const MAP_W = 960;
export const MAP_H = 600;
export const MAX_GARRISON = 40;

export const UNIT_KEYS = ['i', 'c', 'a'];

/** Unit types with their properties */
export type UnitKey = 'i' | 'c' | 'a';

export interface UnitProps {
  name: string;
  short: string;
  cost: number;
  atk: number;
  move: number;
  range: number;
}

export const UNITS: Record<UnitKey, UnitProps> = {
  i: { name: 'Shieldbearers', short: 'Shd', cost: 3, atk: 4, move: 2, range: 1 },
  c: { name: 'Lancers',       short: 'Lnc', cost: 5, atk: 5, move: 4, range: 1 },
  a: { name: 'Bombards',      short: 'Bmb', cost: 6, atk: 6, move: 1, range: 1 },
};

export type TerrainKey = 'plain' | 'p' | 'forest' | 'f' | 'hill' | 'h' | 'river' | 'w' | 'fortress' | 'railway';

export interface TerrainLabels {
  plain: string;
  p: string;
  forest: string;
  f: string;
  hill: string;
  h: string;
  river: string;
  w: string;
  fortress: string;
  railway: string;
}

export const TERRAIN_LABELS: TerrainLabels = {
  plain: 'meadows',
  p: 'meadows',
  forest: 'elderwood',
  f: 'elderwood',
  hill: 'highland',
  h: 'highland',
  river: 'fordwater',
  w: 'fordwater',
  fortress: 'citadel',
  railway: 'caravan road',
};

export type PlayerColor = {
  name: string;
  hex: string
}

export const PLAYER_COLORS: PlayerColor[] = [
  { name: 'Crimson', hex: '#d2473f' },
  { name: 'Azure',   hex: '#3d86d8' },
  { name: 'Emerald', hex: '#2fa56b' },
  { name: 'Amber',   hex: '#e2a92f' },
  { name: 'Violet',  hex: '#8d5fcb' },
  { name: 'Teal',    hex: '#2db3b0' },
];

export const NEUTRAL_COLOR = '#9a9378';

// Territory definition - derived from raw map data
export type Territory = {
  id: string;
  name: string;
  x: number;
  y: number;
  terrain: string;
  income: number;
  region: string;
  fortress: boolean;
  railway: boolean;
};

// Raw territory data from the original file - used for initialization
// Format: [id, name, x, y, terrain, income, region, flags]
// where flags is '' (none), 'F' (fortress), 'R' (railway), or 'FR' (both)
type RawTerritory = [
  string,   // id
  string,   // name
  number,   // x
  number,   // y
  string,   // terrain
  number,   // income
  string,   // region
  string,   // flags
];

const rawTerritories: RawTerritory[] = [
  ['T01', 'Hollowmere',  165, 125, 'hill',   1, 'frost', ''],
  ['T02', 'Greywatch',   302, 108, 'plain',  2, 'frost', 'F'],
  ['T03', 'Pinereach',   428, 132, 'forest', 1, 'heart', ''],
  ['T04', 'Stonefall',   565, 112, 'hill',   2, 'heart', ''],
  ['T05', 'Ironhelm',    695, 128, 'hill',   2, 'east',  'F'],
  ['T06', 'Coldhaven',   825, 115, 'plain',  1, 'east',  ''],
  ['T07', 'Amberfield',  155, 240, 'plain',  2, 'frost', ''],
  ['T08', 'Goldmeadow',  292, 228, 'plain',  3, 'frost', 'R'],
  ['T09', 'Millbrook',   432, 250, 'forest', 1, 'heart', ''],
  ['T10', 'Crossroads',  558, 232, 'plain',  3, 'heart', 'R'],
  ['T11', 'Oakhurst',    698, 245, 'forest', 2, 'east', ''],
  ['T12', 'Riverbend',   830, 238, 'river',  2, 'east', ''],
  ['T13', 'Saltmarsh',   170, 355, 'river',  1, 'south', ''],
  ['T14', 'Redcliff',    298, 342, 'hill',   2, 'south', 'F'],
  ['T15', 'Thornwood',   425, 365, 'forest', 1, 'river', ''],
  ['T16', 'Highgate',    565, 350, 'plain',  3, 'river', 'R'],
  ['T17', 'Brightwater', 692, 362, 'river',  2, 'sun',   ''],
  ['T18', 'Dunemark',    822, 350, 'plain',  2, 'sun',   'F'],
  ['T19', 'Emberfall',   160, 470, 'hill',   1, 'south', ''],
  ['T20', 'Southkeep',   305, 458, 'plain',  2, 'south', 'F'],
  ['T21', 'Windmere',    435, 480, 'plain',  3, 'river', 'R'],
  ['T22', 'Sandreach',   560, 462, 'plain',  2, 'river', ''],
  ['T23', 'Tidewatch',   702, 476, 'river',  1, 'sun',   ''],
  ['T24', 'Farhold',     828, 468, 'forest', 1, 'sun',   ''],
];

export const TERRITORIES: Territory[] = rawTerritories.map(([id, name, x, y, terrain, income, region, flags]) => ({
  id, name, x, y, terrain, income, region,
  fortress: flags.includes('F'),
  railway: flags.includes('R'),
}));

export const TB = Object.fromEntries(TERRITORIES.map(t => [t.id, t]));

export type RegionKey = 'frost' | 'heart' | 'east' | 'south' | 'river' | 'sun';

export interface RegionDef {
  id: RegionKey;
  name: string;
  bonus: number;
  territories: string[];
}

const regionDefs: Record<RegionKey, RegionDef> = {
  frost: { id: 'frost', name: 'Frostmarch', bonus: 2, territories: TERRITORIES.filter(t => t.region === 'frost').map(t => t.id) },
  heart: { id: 'heart', name: 'Heartland', bonus: 2, territories: TERRITORIES.filter(t => t.region === 'heart').map(t => t.id) },
  east:  { id: 'east',  name: 'Eastmarch', bonus: 2, territories: TERRITORIES.filter(t => t.region === 'east').map(t => t.id) },
  south: { id: 'south', name: 'Southwatch', bonus: 2, territories: TERRITORIES.filter(t => t.region === 'south').map(t => t.id) },
  river: { id: 'river', name: 'Riverlands', bonus: 2, territories: TERRITORIES.filter(t => t.region === 'river').map(t => t.id) },
  sun:   { id: 'sun',   name: 'Sunreach',   bonus: 2, territories: TERRITORIES.filter(t => t.region === 'sun').map(t => t.id) },
};

export const REGIONS: RegionDef[] = Object.values(regionDefs);
export const REGION_BY_ID = Object.fromEntries(REGIONS.map(r => [r.id, r]));

export const EVENT_CHANCE = 0.6;

export type EventId = 'raiders' | 'harvest' | 'drought' | 'deserters' | 'merchant' | 'storm' | 'relief';

export interface Event {
  id: EventId;
  weight: number;
  title: string;
}

export const EVENTS: Event[] = [
  { id: 'raiders',   weight: 3, title: 'Ashland Reavers' },
  { id: 'harvest',   weight: 2, title: 'Golden Tithe' },
  { id: 'drought',   weight: 2, title: 'Blighted Fields' },
  { id: 'deserters', weight: 2, title: 'Broken Oaths' },
  { id: 'merchant',  weight: 2, title: 'Guild Caravan' },
  { id: 'storm',     weight: 2, title: 'Iron Tempest' },
  { id: 'relief',    weight: 2, title: 'Sworn Levy' },
];