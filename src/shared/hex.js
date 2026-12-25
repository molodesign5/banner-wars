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

export function axialToPixel(q, r, radius, originX = 0, originY = 0) {
  return {
    x: originX + radius * SQRT3 * (q + r / 2),
    y: originY + radius * 1.5 * r,
  };
}

export function pixelToAxial(px, py, radius, originX = 0, originY = 0) {
  const x = px - originX;
  const y = py - originY;
  const qf = ((SQRT3 / 3) * x - (1 / 3) * y) / radius;
  const rf = ((2 / 3) * y) / radius;
  return axialRound(qf, rf);
}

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

export function hexNeighbors(q, r) {
  return HEX_DIRS.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
}

// Valid Carcassonne-style placement slots: empty hexes touching at least one placed hex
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
