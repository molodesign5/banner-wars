// src/shared/hex.ts
export const SQRT3 = 1.7320508075688772;

export interface AxialCoord {
  q: number;
  r: number;
}

export interface PixelPoint {
  x: number;
  y: number;
}

export type HexEdgeType = 'land' | 'water' | 'river' | 'road' | (string & {});
export type HexEdges = readonly [
  HexEdgeType,
  HexEdgeType,
  HexEdgeType,
  HexEdgeType,
  HexEdgeType,
  HexEdgeType,
];

export interface HexTileRecord {
  id?: string;
  q?: number;
  r?: number;
  edges?: readonly HexEdgeType[];
  rot?: number;
}

export interface EdgeConflict {
  dir: number;
  mine: HexEdgeType;
  theirs: HexEdgeType;
  neighborId?: string;
}

export interface EdgeMatchResult {
  ok: boolean;
  touching: number;
  conflicts: EdgeConflict[];
}

// Pointy-top axial neighbor directions (edge-sharing, clockwise from East)
export const HEX_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

export const hexKey = (q: number, r: number): string => `${q},${r}`;

export function axialToPixel(
  q: number,
  r: number,
  radius: number,
  originX = 0,
  originY = 0
): PixelPoint {
  return {
    x: originX + radius * SQRT3 * (q + r / 2),
    y: originY + radius * 1.5 * r,
  };
}

export function pixelToAxial(
  px: number,
  py: number,
  radius: number,
  originX = 0,
  originY = 0
): AxialCoord {
  const x = px - originX;
  const y = py - originY;
  const qf = ((SQRT3 / 3) * x - (1 / 3) * y) / radius;
  const rf = ((2 / 3) * y) / radius;
  return axialRound(qf, rf);
}

export function axialRound(qf: number, rf: number): AxialCoord {
  const sf = -qf - rf;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);

  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - sf);

  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { q, r };
}

export function hexNeighbors(q: number, r: number): AxialCoord[] {
  return HEX_DIRS.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
}

// Valid Carcassonne-style placement slots: empty hexes touching at least one placed hex
export function openPlacementSlots(placedKeys: ReadonlySet<string>): AxialCoord[] {
  const open = new Map<string, AxialCoord>();
  for (const key of placedKeys) {
    const [q, r] = key.split(',').map(Number);
    for (const n of hexNeighbors(q, r)) {
      const nk = hexKey(n.q, n.r);
      if (!placedKeys.has(nk)) open.set(nk, n);
    }
  }
  return [...open.values()];
}

export function deriveHexAdjacency(
  territoriesById: Readonly<Record<string, HexTileRecord>>
): Record<string, string[]> {
  const byCoord = new Map<string, string>();
  const adj: Record<string, string[]> = {};

  for (const [id, t] of Object.entries(territoriesById)) {
    adj[id] = [];
    if (t.q !== undefined && t.r !== undefined) {
      byCoord.set(hexKey(t.q, t.r), id);
    }
  }

  for (const [id, t] of Object.entries(territoriesById)) {
    if (t.q === undefined || t.r === undefined) continue;
    for (const n of hexNeighbors(t.q, t.r)) {
      const nid = byCoord.get(hexKey(n.q, n.r));
      if (nid) adj[id].push(nid);
    }
  }
  return adj;
}

export function isValidPlacement(
  territoriesById: Readonly<Record<string, HexTileRecord>>,
  q: number,
  r: number
): boolean {
  if (!Number.isInteger(q) || !Number.isInteger(r)) return false;
  const placed = new Set<string>();
  for (const t of Object.values(territoriesById)) {
    if (t.q !== undefined && t.r !== undefined) placed.add(hexKey(t.q, t.r));
  }
  const target = hexKey(q, r);
  if (placed.has(target)) return false;
  return hexNeighbors(q, r).some(n => placed.has(hexKey(n.q, n.r)));
}

export const DEFAULT_EDGES: HexEdges = ['land', 'land', 'land', 'land', 'land', 'land'];

export function edgeAt(
  edges: readonly HexEdgeType[] | undefined,
  rot: number,
  dir: number
): HexEdgeType {
  const list = edges ?? DEFAULT_EDGES;
  const r = ((rot % 6) + 6) % 6;
  const idx = (((dir - r) % 6) + 6) % 6;
  return list[idx] ?? 'land';
}

export function checkEdgeMatch(
  territoriesById: Readonly<Record<string, HexTileRecord>>,
  q: number,
  r: number,
  edges: readonly HexEdgeType[] | undefined,
  rot = 0
): EdgeMatchResult {
  const byCoord = new Map<string, HexTileRecord>();
  for (const [id, t] of Object.entries(territoriesById)) {
    if (t.q !== undefined && t.r !== undefined) {
      byCoord.set(hexKey(t.q, t.r), { ...t, id: t.id ?? id });
    }
  }

  const conflicts: EdgeConflict[] = [];
  let touching = 0;

  for (let dir = 0; dir < 6; dir++) {
    const [dq, dr] = HEX_DIRS[dir];
    const neighbor = byCoord.get(hexKey(q + dq, r + dr));
    if (!neighbor) continue;
    touching++;

    const mine = edgeAt(edges, rot, dir);
    const theirs = edgeAt(neighbor.edges, neighbor.rot ?? 0, (dir + 3) % 6);
    if (mine !== theirs) {
      conflicts.push({ dir, mine, theirs, neighborId: neighbor.id });
    }
  }

  return { ok: touching > 0 && conflicts.length === 0, touching, conflicts };
}
