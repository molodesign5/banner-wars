// A Session is how the UI talks to the game authority. The UI only ever uses:
//   session.state              latest game state (read only)
//   session.dispatch(action)   -> { ok, error? }
//   session.subscribe(fn)      fn(state, meta) on every change; returns an unsubscribe function
//
// LocalSession (below) runs the rules in this page: hot-seat and AI games.
// Online play (host-authoritative): the host runs a LocalSession-style authority and broadcasts state;
// each client uses a RemoteSession with the same three members over WebRTC data channels
// (with a WebSocket relay fallback); see docs/NETWORKING.md.

import { applyAction } from '../shared/rules.ts';
import type { GameState, GameAction } from '../shared/rules.ts';

export type SessionDispatchResult<TState = any> =
  | { ok: true; state: TState }
  | { ok: false; error: string };

export interface SessionMeta<TAction = GameAction> {
  action: TAction;
}

export type SessionListener<TState = any, TAction = any> = (
  state: TState,
  meta: SessionMeta<TAction>,
) => void;

export class LocalSession<TState extends GameState = GameState, TAction = any> {
  state: TState;
  subs: Set<SessionListener<TState, TAction>>;

  constructor(state: TState) {
    this.state = state;
    this.subs = new Set();
  }

  subscribe(fn: SessionListener<TState, TAction>): () => boolean {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  dispatch(action: TAction): SessionDispatchResult<TState> {
    const r = applyAction(this.state, action as GameAction) as SessionDispatchResult<TState>;
    if (!r.ok) return r;
    this.state = r.state;
    for (const fn of [...this.subs]) fn(this.state, { action });
    return r;
  }
}
