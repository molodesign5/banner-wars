// @ts-nocheck
// A Session is how the UI talks to the game authority. The UI only ever uses:
//   session.state              latest game state (read only)
//   session.dispatch(action)   -> { ok, error? }
//   session.subscribe(fn)      fn(state, meta) on every change; returns an unsubscribe function
//
// LocalSession (below) runs the rules in this page: hot-seat and AI games.
// Online play (host-authoritative): the host runs a LocalSession-style authority and broadcasts state;
// each client uses a RemoteSession with the same three members over WebRTC data channels
// (with a WebSocket relay fallback); see docs/NETWORKING.md.

import { applyAction } from '../shared/rules.js';

export class LocalSession {
  constructor(state) {
    this.state = state;
    this.subs = new Set();
  }

  subscribe(fn) {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  dispatch(action) {
    const r = applyAction(this.state, action);
    if (!r.ok) return r;
    this.state = r.state;
    for (const fn of [...this.subs]) fn(this.state, { action });
    return r;
  }
}
