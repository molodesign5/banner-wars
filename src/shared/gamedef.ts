// @ts-nocheck
// Banner Wars expressed as a platform "GameDefinition" (see docs/NETWORKING.md):
//   initial / validate / apply / outcome / serialize / digest
// Pure and deterministic: the same config + the same ordered step log gives the same state on
// every peer, which is what makes the log-sync model (host appends, everyone replays) work.

import { createGame, applyAction, controllerOf } from './rules.js';
import { nextAiAction } from './ai.js';

/** Canonical JSON: sorted keys, so equal values always serialise to equal strings. */
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

/** 64-bit (two FNV-1a lanes) hex digest of any JSON value. For desync detection, not security. */
export function digest(value) {
  const s = canonical(value);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

export const bannerWars = {
  id: 'banner-wars',
  mode: 'turn-based',
  players: { min: 2, max: 6 },

  /** config = { players: [{name, ai}], seed, winPct?, maxRounds? }; the host picks the seed. */
  initial: config => createGame(config),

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
  ai: state => nextAiAction(state),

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
