// Initial game creation and active-controller lookup.

import { getPack, packRef, DEFAULT_PACK } from '../packs/index.js';
import { rndInt, shuffle } from '../rng.js';
import { generateHexMap } from '../tiles.js';
import { deriveHexAdjacency } from '../hex.js';
import { NEUTRAL, log, meta, zero } from './helpers.js';
import { beginTurn } from './turns.js';

/**
 * battleMode: 'manual' (tactical battles are played out) or 'auto' (every battle is auto-resolved
 * by the engine, chosen when the game starts). Mini-games still apply in both modes.
 */
export function createGame({
  players,
  seed,
  winPct,
  maxRounds,
  battleMode = 'manual',
  mapMode = 'classic',
  pack = DEFAULT_PACK,
}) {
  const R = getPack(pack?.id ?? pack);
  if (pack?.hash && pack.hash !== R.hash) throw new Error(`This game uses a different version of the "${R.name}" rules.`);
  const CAMPAIGN = R.campaign;
  if (winPct === undefined) winPct = CAMPAIGN.defaultWinPct;
  if (maxRounds === undefined) maxRounds = CAMPAIGN.defaultMaxRounds;
  seed = (seed ?? Math.floor(Math.random() * 2 ** 31)) | 0;
  const resolvedMapMode = mapMode === 'hex' ? 'hex' : 'classic';
  const st = {
    v: 1,
    seed,
    rng: { s: seed },
    round: 1,
    phase: 'main',
    current: 0,
    order: [],
    orderIdx: 0,
    players: players.map((p, i) => ({
      id: i,
      name: p.name || `Player ${i + 1}`,
      color: R.colors[i].hex,
      colorName: R.colors[i].name,
      ai: !!p.ai,
      gold: CAMPAIGN.startingGold,
      alive: true,
    })),
    territories: {},
    tilePlacedThisTurn: false,
    modifiers: { storm: false, discount: 0, incomeDelta: {} },
    event: null,
    pending: null,
    pendingMinigame: null,
    battle: null,
    log: [],
    winner: null,
    settings: {
      winPct,
      maxRounds,
      battleMode: battleMode === 'auto' ? 'auto' : 'manual',
      mapMode: resolvedMapMode,
      pack: packRef(R.id),
    },
    actionCount: 0,
  };

  if (resolvedMapMode === 'hex') {
    generateHexMap(st, CAMPAIGN.hexTiles, seed);
  } else {
    R.territories.forEach((t, idx) => {
      const col = (idx % 5) - 2;
      const row = Math.floor(idx / 5) - 2;
      const q = t.q !== undefined ? t.q : col - Math.floor(row / 2);
      const r = t.r !== undefined ? t.r : row;
      st.territories[t.id] = { owner: NEUTRAL, units: zero(R), locked: zero(R), q, r };
    });
    st.adj = deriveHexAdjacency(st.territories);
  }

  const ids = shuffle(st.rng, Object.keys(st.territories));
  const P = st.players.length;
  const per = Math.floor(CAMPAIGN.startingTerritories / P);
  ids.forEach((id, idx) => {
    const owner = idx < per * P ? Math.floor(idx / per) : NEUTRAL;
    const units = zero(R);
    const { basic, ranged } = R.roles;
    if (owner >= 0) {
      units[basic] = CAMPAIGN.startingUnits;
    } else {
      units[basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
      if (ranged && meta(st, id)?.fortress) units[ranged] = 1;
    }
    st.territories[id] = {
      ...st.territories[id],
      owner,
      units,
      locked: zero(R),
    };
  });

  st.order = shuffle(st.rng, st.players.map(p => p.id));
  st.orderIdx = 0;
  st.current = st.order[0];
  log(st, `A new war begins with ${P} banners. Control ${Math.ceil(ids.length * winPct)} territories to win.`);
  beginTurn(st);
  return st;
}

export function controllerOf(st) {
  if (st.phase === 'main') return st.current;
  if (st.phase === 'minigame') return st.pendingMinigame.player;
  if (st.phase === 'battle') return st.battle.turn === 'A' ? st.battle.attackerId : st.battle.defenderId;
  if (st.phase === 'battleResult') return st.battle.attackerId;
  return null;
}
