// Deterministic helpers shared by client and (future) server.
// Only integer ops and + - * / are used, so every JS engine produces identical results.

export interface RngState {
  s: number;
}

/** Stateful PRNG: `h` is a plain object { s: uint32 } so it can live inside JSON game state. */
export function rnd(h: RngState): number {
  h.s = (h.s + 0x6d2b79f5) | 0;
  let t = Math.imul(h.s ^ (h.s >>> 15), 1 | h.s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export const rndInt = (h: RngState, n: number): number => Math.floor(rnd(h) * n);

export const pick = <T>(h: RngState, arr: readonly T[]): T => arr[rndInt(h, arr.length)];

export function shuffle<T>(h: RngState, arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rndInt(h, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Integer lattice hash -> [0,1). Used for map noise (no Math.sin, so no cross-engine drift). */
export function hash2(ix: number, iy: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
