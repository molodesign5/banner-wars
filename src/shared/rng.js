// Deterministic helpers shared by client and (future) server.
// Only integer ops and + - * / are used, so every JS engine produces identical results.

/** Stateful PRNG: `h` is a plain object { s: uint32 } so it can live inside JSON game state. */
/**
 * @param {{ s: number }} h
 * @returns {number}
 */
export function rnd(h) {
  h.s = (h.s + 0x6D2B79F5) | 0;
  let t = Math.imul(h.s ^ (h.s >>> 15), 1 | h.s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * @param {{ s: number }} h
 * @param {number} n
 * @returns {number}
 */
export const rndInt = (h, n) => Math.floor(rnd(h) * n);
/**
 * @param {{ s: number }} h
 * @param {any[]} arr
 * @returns {any}
 */
export const pick = (h, arr) => arr[rndInt(h, arr.length)];

/**
 * @param {{ s: number }} h
 * @param {any[]} arr
 * @returns {any[]}
 */
export function shuffle(h, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rndInt(h, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Integer lattice hash -> [0,1). Used for map noise (no Math.sin, so no cross-engine drift). */
/**
 * @param {number} ix
 * @param {number} iy
 * @returns {number}
 */
export function hash2(ix, iy) {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
