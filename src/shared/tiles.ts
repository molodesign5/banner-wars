import {
  checkEdgeMatch,
  DEFAULT_EDGES,
  deriveHexAdjacency,
  hexKey,
  isValidPlacement,
  openPlacementSlots,
} from './hex.ts';
import type { HexEdges } from './hex.ts';
import type { UnitCounts } from './data.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type TileTerrain = 'plain' | 'forest' | 'hill' | 'river';

export interface TileTemplate {
  readonly terrain: TileTerrain;
  readonly income: number;
  readonly fortress: boolean;
  readonly railway: boolean;
  readonly name: string;
  readonly edges: HexEdges;
}

export interface HexTerritoryState {
  id: string;
  name: string;
  q: number;
  r: number;
  rot: number;
  edges: HexEdges;
  terrain: TileTerrain;
  income: number;
  region: string | null;
  fortress: boolean;
  railway: boolean;
  owner: number;
  units: UnitCounts;
  locked: UnitCounts;
}

export interface HexMapGameState {
  current: number;
  territories: Record<string, HexTerritoryState>;
  adj?: Record<string, string[]>;
  tilePlacedThisTurn?: boolean;
  lastPlacedTileId?: string;
}

export interface PlaceTileParams {
  q: number;
  r: number;
  rot?: number;
}

// ------------------------------------------------------------------------------------------------
// Tile Pool & Placement Logic
// ------------------------------------------------------------------------------------------------
export const DRAW_POOL: readonly TileTemplate[] = [
  { terrain: 'plain',  income: 2, fortress: false, railway: false, name: 'Greenmarch', edges: ['land', 'land', 'land', 'land', 'land', 'land'] },
  { terrain: 'forest', income: 1, fortress: false, railway: false, name: 'Mossglade',  edges: ['land', 'land', 'land', 'land', 'land', 'land'] },
  { terrain: 'hill',   income: 2, fortress: false, railway: false, name: 'Cragwatch',  edges: ['land', 'land', 'land', 'land', 'land', 'land'] },
  { terrain: 'river',  income: 2, fortress: false, railway: false, name: 'Stoneford',  edges: ['river', 'land', 'land', 'river', 'land', 'land'] },
  { terrain: 'hill',   income: 2, fortress: true,  railway: false, name: 'Highkeep',   edges: ['road', 'land', 'land', 'land', 'land', 'land'] },
  { terrain: 'plain',  income: 3, fortress: false, railway: true,  name: 'Tradeway',   edges: ['road', 'land', 'land', 'road', 'land', 'land'] },
];

export function peekTileTemplate(
  territories: Readonly<Record<string, unknown>>,
  q: number,
  r: number
): TileTemplate {
  const count = Object.keys(territories).length;
  const hash = Math.abs((count * 73856093) ^ (q * 19349663) ^ (r * 83492791));
  return DRAW_POOL[hash % DRAW_POOL.length];
}

export function applyPlaceTile(st: HexMapGameState, action: PlaceTileParams): string | null {
  const { q, r, rot = 0 } = action;
  if (!isValidPlacement(st.territories, q, r)) {
    return 'Tile must touch an existing hex edge.';
  }
  if (st.tilePlacedThisTurn) {
    return 'Already placed a tile this turn.';
  }

  const template = peekTileTemplate(st.territories, q, r);
  const normRot = ((rot % 6) + 6) % 6;
  const match = checkEdgeMatch(st.territories, q, r, template.edges, normRot);
  if (!match.ok) {
    return 'Tile edges do not match adjacent terrain (press R to rotate).';
  }

  const count = Object.keys(st.territories).length;
  const id = `X${count + 1}`;
  const num = Math.max(1, count - 23);

  st.territories[id] = {
    id,
    name: `${template.name} ${num}`,
    q,
    r,
    rot: normRot,
    edges: template.edges,
    terrain: template.terrain,
    income: template.income,
    region: null,
    fortress: template.fortress,
    railway: template.railway,
    owner: st.current,
    units: { i: 1, c: 0, a: 0 },
    locked: { i: 1, c: 0, a: 0 },
  };

  st.adj = deriveHexAdjacency(st.territories);
  st.tilePlacedThisTurn = true;
  st.lastPlacedTileId = id;
  return null;
}

export function generateHexMap(
  state: HexMapGameState,
  targetCount = 24,
  seed = 1
): Record<string, HexTerritoryState> {
  state.territories = {
    X1: {
      id: 'X1',
      name: 'Highhearth',
      q: 0,
      r: 0,
      rot: 0,
      edges: DEFAULT_EDGES,
      terrain: 'plain',
      income: 3,
      region: null,
      fortress: true,
      railway: false,
      owner: -1,
      units: { i: 1, c: 0, a: 0 },
      locked: { i: 0, c: 0, a: 0 },
    },
  };

  for (let step = 1; step < targetCount * 3 && Object.keys(state.territories).length < targetCount; step++) {
    const placed = new Set(Object.values(state.territories).map(t => hexKey(t.q, t.r)));
    const frontier = openPlacementSlots(placed);
    if (!frontier.length) break;

    const pickIdx =
      Math.abs((seed * 2654435761) ^ (step * 73856093) ^ (frontier.length * 19349663)) %
      frontier.length;
    const { q, r } = frontier[pickIdx];
    const template = peekTileTemplate(state.territories, q, r);
    const startRot = (seed + step) % 6;

    let chosenRot: number | null = null;
    for (let offset = 0; offset < 6; offset++) {
      const candidate = (startRot + offset) % 6;
      if (checkEdgeMatch(state.territories, q, r, template.edges, candidate).ok) {
        chosenRot = candidate;
        break;
      }
    }
    if (chosenRot === null) continue;

    state.tilePlacedThisTurn = false;
    const err = applyPlaceTile(state, { q, r, rot: chosenRot });
    if (!err && state.lastPlacedTileId) {
      const id = state.lastPlacedTileId;
      state.territories[id].owner = -1;
      state.territories[id].locked = { i: 0, c: 0, a: 0 };
    }
  }

  state.tilePlacedThisTurn = false;
  state.adj = deriveHexAdjacency(state.territories);
  return state.territories;
}
