// Banner Wars expressed as a platform "GameDefinition" (see docs/NETWORKING.md):
//   initial / validate / apply / outcome / serialize / digest
// Pure and deterministic: the same config + the same ordered step log gives the same state on
// every peer, which is what makes the log-sync model (host appends, everyone replays) work.

import { createGame, applyAction, controllerOf } from './rules.js';
import { nextAiAction } from './ai.js';
import { canonical, digest } from './hash.js';
import { packRef } from './packs/index.js';

export { canonical, digest };

export const bannerWars = {
  id: 'banner-wars',
  mode: 'turn-based',
  players: { min: 2, max: 6 },

  /** config = { players: [{name, ai}], seed, winPct?, maxRounds? }; the host picks the seed. */
  initial: config => createGame(config),

  /** Identifies the rules pack, so every peer can check it has the same one. */
  pack: id => packRef(id),

  /** Which seat must act next (-1 = neutral forces, null = game over). */
  actor: state => controllerOf(state),

  /** `actor` is the seat identity known to the host (from the connection), never from the step. */
  validate(state, step, actor) {
    const r = applyAction(state, { ...step, by: actor });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },

  apply(state, step, actor = step.by) {
    const r = applyAction(state, { ...step, by: actor });
    if (!r.ok) throw new Error(r.error);
    return r.state;
  },

  /** Optional: returns one legal action for whoever must act when that seat is AI/neutral. */
  ai: (state, seat) => nextAiAction(state, seat),

  outcome: state => (state.phase === 'gameover'
    ? { winner: state.winner, round: state.round }
    : null),

  /** Stable bytes for signatures / MACs. */
  serialize: step => canonical(step),

  digest: state => digest(state),
};

/** Rebuild a state from config + ordered steps (each step = { by, ...action }). */
export function replay(config, steps, def = bannerWars) {
  let st = def.initial(config);
  for (const step of steps) st = def.apply(st, step, step.by);
  return st;
}
