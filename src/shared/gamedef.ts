// Banner Wars expressed as a platform "GameDefinition" (see docs/NETWORKING.md):
//   initial / validate / apply / outcome / serialize / digest
// Pure and deterministic: the same config + the same ordered step log gives the same state on
// every peer, which is what makes the log-sync model (host appends, everyone replays) work.

import { createGame, applyAction, controllerOf } from './rules.ts';
import { nextAiAction } from './ai.ts';
import type { GameAction, GameState } from './rules.ts'

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface GameConfig {
  players: Array<{ name: string; ai: boolean }>;
  seed?: number;
  winPct?: number;
  maxRounds?: number;
  battleMode?: 'manual' | 'auto';
  mapMode?: 'classic' | 'hex';
}

export interface GameStep {
  type: string;
  by: number;
  [key: string]: unknown;
}

export interface DefinitionState {
  phase: 'main' | 'battle' | 'minigame' | 'gameover';
  winner: number;
  round: number;
}

export interface GameOutcome {
  winner: number;
  round: number;
}

export type ValidationResult = { ok: true } | { ok: false; error: string };

export interface GameDefinition<
  TState extends DefinitionState = DefinitionState,
  TConfig = GameConfig,
  TStep extends GameStep = GameStep,
> {
  readonly id: string;
  readonly mode: 'turn-based';
  readonly players: { readonly min: number; readonly max: number };
  initial(config: TConfig): TState;
  actor(state: TState): number | null;
  validate(state: TState, step: Omit<TStep, 'by'>, actor: number): ValidationResult;
  apply(state: TState, step: TStep, actor?: number): TState;
  ai(state: TState): TStep | null;
  outcome(state: TState): GameOutcome | null;
  serialize(step: unknown): string;
  digest(state: unknown): string;
}

// ------------------------------------------------------------------------------------------------
// Deterministic Serialization & Hashing
// ------------------------------------------------------------------------------------------------
/** Canonical JSON: sorted keys, so equal values always serialise to equal strings. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';

  const obj = v as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .sort()
      .map(k => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(',') +
    '}'
  );
}

/** 64-bit (two FNV-1a lanes) hex digest of any JSON value. For desync detection, not security. */
export function digest(value: unknown): string {
  const s = canonical(value);
  let a = 0x811c9dc5;
  let b = 0x9747b28c;

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }

  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

// ------------------------------------------------------------------------------------------------
// GameDefinition Implementation
// ------------------------------------------------------------------------------------------------
export const bannerWars: GameDefinition = {
  id: 'banner-wars',
  mode: 'turn-based',
  players: { min: 2, max: 6 },

  /** config = { players: [{name, ai}], seed, winPct?, maxRounds? }; the host picks the seed. */
  initial: config => createGame(config) as DefinitionState,

  /** Which seat must act next (-1 = neutral forces, null = game over). */
  actor: state => controllerOf(state as unknown as GameState) as number | null,

  /** `actor` is the seat identity known to the host (from the connection), never from the step. */
  validate(state, step, actor) {
    const r = applyAction(state as unknown as GameState, { ...step, by: actor } as unknown as GameAction) as
      | { ok: true; state: DefinitionState }
      | { ok: false; error: string };
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },

  apply(state, step, actor = step.by) {
    const r = applyAction(state as unknown as GameState, { ...step, by: actor } as unknown as GameAction) as
      | { ok: true; state: DefinitionState }
      | { ok: false; error: string };
    if (!r.ok) throw new Error(r.error);
    return r.state;
  },

  /** Optional: returns one legal action for whoever must act when that seat is AI/neutral. */
  ai: state => nextAiAction(state as never) as GameStep | null,

  outcome: state =>
    state.phase === 'gameover'
      ? { winner: state.winner, round: state.round }
      : null,

  /** Stable bytes for signatures / MACs. */
  serialize: step => canonical(step),

  digest: state => digest(state),
};

/** Rebuild a state from config + ordered steps (each step = { by, ...action }). */
export function replay<
  TState extends DefinitionState = DefinitionState,
  TConfig = GameConfig,
  TStep extends GameStep = GameStep,
>(
  config: TConfig,
  steps: readonly TStep[],
  def: GameDefinition<TState, TConfig, TStep> = bannerWars as unknown as GameDefinition<TState, TConfig, TStep>
): TState {
  let st = def.initial(config);
  for (const step of steps) {
    st = def.apply(st, step, step.by);
  }
  return st;
}
