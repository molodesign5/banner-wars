import {
  checkEdgeMatch,
  DEFAULT_EDGES,
  deriveHexAdjacency,
  hexKey,
  isValidPlacement,
  openPlacementSlots,
} from './hex.js';
import { getPack, rulesFor } from './packs/index.js';
import { zero } from './rules/helpers.js';

/**
 * @returns {any[]}
 */
export function drawPool() {
  return getPack().tiles.pool;
}

/**
 * @param {Record<string, any>} territories
 * @param {number} q
 * @param {number} r
 * @param {any[]} [pool]
 * @returns {any}
 */
export function peekTileTemplate(territories, q, r, pool) {
  if (pool === undefined) pool = drawPool();
  const count = Object.keys(territories).length;
  const hash = Math.abs((count * 73856093) ^ (q * 19349663) ^ (r * 83492791));
  return pool[hash % pool.length];
}

/**
 * @param {any} st
 * @param {any} action
 * @returns {string | null}
 */
export function applyPlaceTile(st, action) {
  const { q, r, rot = 0 } = action;
  if (!isValidPlacement(st.territories, q, r)) {
    return 'Tile must touch an existing hex edge.';
  }
  if (st.tilePlacedThisTurn) {
    return 'Already placed a tile this turn.';
  }

  const R = rulesFor(st);
  const template = peekTileTemplate(st.territories, q, r, R.tiles.pool);
  const normRot = ((rot % 6) + 6) % 6;
  const match = checkEdgeMatch(st.territories, q, r, template.edges, normRot);
  if (!match.ok) {
    return 'Tile edges do not match adjacent terrain (press R to rotate).';
  }

  const count = Object.keys(st.territories).length;
  const id = `X${count + 1}`;
  const num = Math.max(1, count - (R.campaign.hexTiles - 1));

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
    units: { ...zero(R), [R.roles.basic]: 1 },
    locked: { ...zero(R), [R.roles.basic]: 1 },
  };

  st.adj = deriveHexAdjacency(st.territories);
  st.tilePlacedThisTurn = true;
  st.lastPlacedTileId = id;
  return null;
}

/**
 * @param {any} state
 * @param {number} [targetCount]
 * @param {number} [seed]
 * @returns {any}
 */
export function generateHexMap(state, targetCount = 24, seed = 1) {
  const R = rulesFor(state);
  state.territories = {
    X1: {
      id: 'X1',
      name: R.tiles.capital.name,
      q: 0,
      r: 0,
      rot: 0,
      edges: DEFAULT_EDGES,
      terrain: R.tiles.capital.terrain,
      income: R.tiles.capital.income,
      region: null,
      fortress: R.tiles.capital.fortress,
      railway: R.tiles.capital.railway,
      owner: -1,
      units: { ...zero(R), [R.roles.basic]: 1 },
      locked: zero(R),
    },
  };

  for (let step = 1; step < targetCount * 3 && Object.keys(state.territories).length < targetCount; step++) {
    const placed = new Set(Object.values(state.territories).map(t => hexKey(t.q, t.r)));
    const frontier = openPlacementSlots(placed);
    const pickIdx =
      Math.abs((seed * 2654435761) ^ (step * 73856093) ^ (frontier.length * 19349663)) %
      frontier.length;
    const { q, r } = frontier[pickIdx];
    const template = peekTileTemplate(state.territories, q, r, R.tiles.pool);
    const startRot = (seed + step) % 6;

    let chosenRot = null;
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
    if (!err) {
      const id = state.lastPlacedTileId;
      state.territories[id].owner = -1;
      state.territories[id].locked = zero(R);
    }
  }

  state.tilePlacedThisTurn = false;
  state.adj = deriveHexAdjacency(state.territories);
  return state.territories;
}