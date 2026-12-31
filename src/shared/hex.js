// src/shared/hex.js
export const SQRT3 = 1.7320508075688772;

// Pointy-top axial neighbor directions (edge-sharing, clockwise from East)
export const HEX_DIRS = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

export const hexKey = (q, r) => `${q},${r}`;

/**
 * @param {number} q
 * @param {number} r
 * @param {number} radius
 * @param {number} [originX]
 * @param {number} [originY]
 * @returns {{ x: number, y: number }}
 */
export function axialToPixel(q, r, radius, originX = 0, originY = 0) {
  return {
    x: originX + radius * SQRT3 * (q + r / 2),
    y: originY + radius * 1.5 * r,
  };
}

/**
 * @param {number} px
 * @param {number} py
 * @param {number} radius
 * @param {number} [originX]
 * @param {number} [originY]
 * @returns {{ q: number, r: number }}
 */
export function pixelToAxial(px, py, radius, originX = 0, originY = 0) {
  const x = px - originX;
  const y = py - originY;
  const qf = ((SQRT3 / 3) * x - (1 / 3) * y) / radius;
  const rf = ((2 / 3) * y) / radius;
  return axialRound(qf, rf);
}

/**
 * @param {number} qf
 * @param {number} rf
 * @returns {{ q: number, r: number }}
 */
export function axialRound(qf, rf) {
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

/**
 * @param {number} q
 * @param {number} r
 * @returns {{ q: number, r: number }[]}
 */
export function hexNeighbors(q, r) {
  return HEX_DIRS.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
}

// Valid Carcassonne-style placement slots: empty hexes touching at least one placed hex
/**
 * @param {Set<string>} placedKeys
 * @returns {{ q: number, r: number }[]}
 */
export function openPlacementSlots(placedKeys) {
  const open = new Map();
  for (const key of placedKeys) {
    const [q, r] = key.split(',').map(Number);
    for (const n of hexNeighbors(q, r)) {
      const nk = hexKey(n.q, n.r);
      if (!placedKeys.has(nk)) open.set(nk, n);
    }
  }
  return [...open.values()];
}

/**
 * @param {any[]} territories
 * @returns {any[]}
 */
export function applyClassicHexLayout(territories) {
  return territories.map((t, idx) => {
    const col = (idx % 5) - 2;
    const row = Math.floor(idx / 5) - 2;
    const q = t.q !== undefined ? t.q : col - Math.floor(row / 2);
    const r = t.r !== undefined ? t.r : row;
    return { ...t, q, r };
  });
}

/**
 * @param {Record<string, any>} territoriesById
 * @returns {Record<string, string[]>}
 */
export function deriveHexAdjacency(territoriesById) {
  const byCoord = new Map();
  const adj = {};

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

/**
 * @param {Record<string, any>} territoriesById
 * @param {number} q
 * @param {number} r
 * @returns {boolean}
 */
export function isValidPlacement(territoriesById, q, r) {
  if (!Number.isInteger(q) || !Number.isInteger(r)) return false;
  const placed = new Set();
  for (const t of Object.values(territoriesById)) {
    if (t.q !== undefined && t.r !== undefined) placed.add(hexKey(t.q, t.r));
  }
  const target = hexKey(q, r);
  if (placed.has(target)) return false;
  return hexNeighbors(q, r).some((n) => placed.has(hexKey(n.q, n.r)));
}

// Append to src/shared/hex.js (pure JS, no DOM)
export const DEFAULT_EDGES = ['land', 'land', 'land', 'land', 'land', 'land'];

/**
 * @param {string[] | undefined} edges
 * @param {number} rot
 * @param {number} dir
 * @returns {string}
 */
export function edgeAt(edges, rot, dir) {
  const list = edges || DEFAULT_EDGES;
  const r = ((rot % 6) + 6) % 6;
  const idx = (((dir - r) % 6) + 6) % 6;
  return list[idx];
}

/**
 * @param {Record<string, any>} territoriesById
 * @param {number} q
 * @param {number} r
 * @param {string[]} edges
 * @param {number} [rot]
 * @returns {{ ok: boolean, touching: number, conflicts: any[] }}
 */
export function checkEdgeMatch(territoriesById, q, r, edges, rot = 0) {
  const byCoord = new Map();
  for (const t of Object.values(territoriesById)) {
    if (t.q !== undefined && t.r !== undefined) {
      byCoord.set(hexKey(t.q, t.r), t);
    }
  }

  const conflicts = [];
  let touching = 0;

  for (let dir = 0; dir < 6; dir++) {
    const [dq, dr] = HEX_DIRS[dir];
    const neighbor = byCoord.get(hexKey(q + dq, r + dr));
    if (!neighbor) continue;
    touching++;

    const mine = edgeAt(edges, rot, dir);
    const theirs = edgeAt(neighbor.edges, neighbor.rot || 0, (dir + 3) % 6);
    if (mine !== theirs) {
      conflicts.push({ dir, mine, theirs, neighborId: neighbor.id });
    }
  }

  return { ok: touching > 0 && conflicts.length === 0, touching, conflicts };
}

import { TILE_KEYS, TILE_SPRITE_BY_KEY, LEGACY_TILE_ALIASES } from './tileKeys.js';

export function buildHexTerritoryFields(pack, key) {
  const hexagones = pack?.hexagones || pack?.data?.hexagones || {};
  const resolvedKey = LEGACY_TILE_ALIASES[key] || key;
  const def = hexagones[resolvedKey] ?? hexagones[TILE_KEYS.PLAIN] ?? {};
  return {
    name: def.name,
    terrain: def.terrain,
    fortress: Boolean(def.fortress),
    railway: Boolean(def.railway),
    income: def.income,
    sprite: def.sprite || TILE_SPRITE_BY_KEY[resolvedKey],
    hexSprite: def.sprite || TILE_SPRITE_BY_KEY[resolvedKey],
  };
}
