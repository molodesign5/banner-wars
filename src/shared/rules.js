// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

export { peekTileTemplate, generateHexMap } from './tiles.js';
export { drawPool } from './tiles.js';
export { rollEvent } from './events.js';
export { NEUTRAL, total, movable, fmtUnits, unitCost, neighborsOf, territoryTraits } from './rules/helpers.js';
import { rulesFor } from './packs/index.js';
import { createCursor, usesCustomMapFlow } from './engine/flowCursor.js';

export const createGame = config => {
  const R = rulesFor(config?.pack);
  const state = R.rules.turn.createGame(config, R);
  if (state.phase !== 'setup' && usesCustomMapFlow(R)) state.cursor = createCursor(R, state, 'mapTurn');
  return state;
};
export const controllerOf = st => { const R = rulesFor(st); return R.rules.turn.controllerOf(st, R); };
export const computeIncome = (st, pid) => rulesFor(st).rules.turn.computeIncome(st, pid, rulesFor(st));
export { applyAction } from './rules/actions.js';
