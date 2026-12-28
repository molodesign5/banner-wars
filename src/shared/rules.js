// Authoritative rules engine. State is plain JSON; `applyAction(state, action)` returns a new
// state or an error. The UI, an AI, the host peer in an online game, or tests can all drive it.
//
// Every action carries `by` (the acting player id; -1 = neutral forces). A networked authority
// must overwrite `by` with the identity of the connection that sent the action.

export { DRAW_POOL, peekTileTemplate, generateHexMap } from './tiles.js';
export { EFFECTS, rollEvent } from './events.js';
export { NEUTRAL, total, movable, fmtUnits, unitCost, neighborsOf } from './rules/helpers.js';
export { createGame, controllerOf } from './rules/setup.js';
export { computeIncome } from './rules/turns.js';
export { applyAction } from './rules/actions.js';
