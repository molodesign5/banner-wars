// Builds territory shapes (a Voronoi-like cell grid with a noisy coastline) and derives
// adjacency from which cells touch. Pure arithmetic + integer hashing, so the result is
// identical on every client and server (important for lockstep / authoritative play).

import { TERRITORIES, MAP_W, MAP_H } from './data.js';
import { hash2 } from './rng.js';

export interface MapGridData {
  readonly cols: number;
  readonly rows: number;
  readonly cells: Int16Array;
  readonly adj: Readonly<Record<string, readonly string[]>>;
}

export const CELL = 3;
const R0 = 90;

const smooth = (t: number): number => t * t * (3 - 2 * t);

function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

function build(): MapGridData {
  const cols = MAP_W / CELL;
  const rows = MAP_H / CELL;
  const cells = new Int16Array(cols * rows).fill(-1);

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const cx = (x + 0.5) * CELL;
      const cy = (y + 0.5) * CELL;
      let best = -1;
      let bd = Infinity;

      for (let k = 0; k < TERRITORIES.length; k++) {
        const dx = cx - TERRITORIES[k].x;
        const dy = cy - TERRITORIES[k].y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bd) {
          bd = d2;
          best = k;
        }
      }

      const r = R0 * (0.82 + 0.36 * vnoise(cx / 80, cy / 80));
      if (bd <= r * r) cells[y * cols + x] = best;
    }
  }

  const sets: Array<Set<number>> = TERRITORIES.map(() => new Set<number>());
  const link = (a: number, b: number): void => {
    if (a >= 0 && b >= 0 && a !== b) {
      sets[a].add(b);
      sets[b].add(a);
    }
  };

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const k = cells[y * cols + x];
      if (x + 1 < cols) link(k, cells[y * cols + x + 1]);
      if (y + 1 < rows) link(k, cells[(y + 1) * cols + x]);
    }
  }

  const adj: Record<string, string[]> = {};
  TERRITORIES.forEach((t, i) => {
    adj[t.id] = [...sets[i]].map(j => TERRITORIES[j].id).sort();
  });

  return { cols, rows, cells, adj };
}

export const GRID: MapGridData = build();
