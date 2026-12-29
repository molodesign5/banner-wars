// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

export { peekTileTemplate, generateHexMap } from './tiles.js';
export { drawPool } from './tiles.js';
export { rollEvent } from './events.js';
export { NEUTRAL, total, movable, fmtUnits, unitCost, neighborsOf, territoryTraits } from './rules/helpers.js';
export { createGame, controllerOf, computeIncome } from './packs/base/rules/turn.js';
export { applyAction } from './rules/actions.js';
