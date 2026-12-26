// RemoteSession: a client connected to a HostSession. It implements the same Session interface
// as LocalSession (state, dispatch, subscribe) so the UI does not care where the rules run.
//
// It never trusts the host blindly. For every step it checks:
//   1. the host's signature over the step,
//   2. rev continuity and the digest chain (prev -> digest),
//   3. the acting player's own signature on the intent (except host / AI / neutral steps),
//   4. that the shared rules accept the action and produce the digest the host claims.
// Any failure freezes the session with a `fault` (tamper evidence) instead of continuing.

import { bannerWars } from '../../shared/gamedef.js';
import { verifySig } from '../../shared/crypto.js';
import { checkMessage, intentPayload, stepPayload } from '../../shared/protocol.js';

export interface Identity {
  pubKey: string;
  sign: (payload: any) => Promise<string>;
}

export interface SeatInfo {
  seat: number;
  name: string;
  ai: boolean;
  pubKey: string | null;
}

export interface SignedStep {
  epoch: number;
  rev: number;
  by: number;
  action: Record<string, any>;
  intentId: string;
  isig: string | null;
  prev: any;
  digest: any;
  sig: string | null;
}

export interface ClientTransport {
  kind?: string;
  path?: string;
  onmessage: ((msg: any) => void) | null;
  onstatus: ((status: string) => void) | null;
  send: (msg: any) => any;
}

export interface RemoteGameDef {
  mode: string;
  initial: (config: any) => any;
  digest: (state: any) => any;
  validate: (state: any, action: Record<string, any>, seat: number) => { ok: boolean; error?: string };
  apply: (state: any, action: Record<string, any>, by: number) => any;
}

export type Subscriber = (state: any, meta: Record<string, any>) => void;

export interface RemoteSessionOptions {
  identity: Identity;
  name?: string;
  hostPubKey: string;
  game?: RemoteGameDef;
  now?: () => number;
  resendMs?: number;
}

export interface DispatchResult {
  ok: boolean;
  pending?: boolean;
  error?: string;
}

export class RemoteSession {
  game: RemoteGameDef;
  identity: Identity;
  name: string;
  hostPubKey: string;
  now: () => number;
  resendMs: number;
  transport: ClientTransport | null;
  subs: Set<Subscriber>;
  state: any;
  digest: any;
  config: any;
  seats: SeatInfo[] | null;
  gid: any;
  seat: number | null;
  started: boolean;
  rev: number;
  epoch: number;
  fault: string | null;
  lastError: string | null;
  pending: Map<string, { msg: any; sentAt: number }>;
  _n: number;
  _queue: Promise<void>;
  _busy: number;
  _resyncAsked: number;
  _lastHello: number;
  _ackScheduled: boolean;

  constructor({
    identity,
    name = 'Player',
    hostPubKey,
    game = bannerWars,
    now = () => Date.now(),
    resendMs = 1500,
  }: RemoteSessionOptions) {
    if (game.mode !== 'turn-based') {
      throw new Error(`RemoteSession (LogSync) supports turn-based games, not "${game.mode}".`);
    }
    this.game = game;
    this.identity = identity;
    this.name = name;
    this.hostPubKey = hostPubKey;
    this.now = now;
    this.resendMs = resendMs;
    this.transport = null;
    this.subs = new Set();
    this.state = null;
    this.digest = null;
    this.config = null;
    this.seats = null;
    this.gid = null;
    this.seat = null;
    this.started = false;
    this.rev = 0;
    this.epoch = 0;
    this.fault = null;
    this.lastError = null;
    this.pending = new Map(); // intentId -> { msg, sentAt }
    this._n = 0;
    this._queue = Promise.resolve();
    this._busy = 0;
    this._resyncAsked = -1;
    this._lastHello = 0;
    this._ackScheduled = false;
  }

  get busy(): number {
    return this._busy;
  }

  get path(): string | null {
    return (this.transport && (this.transport.path || this.transport.kind)) || null;
  }

  idle(): Promise<void> {
    return this._queue;
  }

  subscribe(fn: Subscriber): () => boolean {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  _notify(meta: Record<string, any>): void {
    for (const fn of [...this.subs]) fn(this.state, meta);
  }

  attach(transport: ClientTransport): void {
    this.transport = transport;
    transport.onmessage = msg => this._enqueue(msg);
    transport.onstatus = s => {
      if (s === 'open' && this.transport === transport) this._hello();
    };
    this._resyncAsked = -1;
    this._hello();
  }

  _hello(): void {
    this._lastHello = this.now();
    this.transport && this.transport.send({
      t: 'hello',
      name: this.name,
      pubKey: this.identity.pubKey,
      lastRev: this.rev,
    });
  }

  _enqueue(msg: any): void {
    this._busy++;
    this._queue = this._queue
      .then(() => this._handle(msg))
      .catch(e => this._setFault('Internal error: ' + (e instanceof Error ? e.message : String(e))))
      .finally(() => { this._busy--; });
  }

  _setFault(reason: string): void {
    if (this.fault) return;
    this.fault = reason;
    this._notify({ fault: reason });
  }

  async _handle(msg: any): Promise<void> {
    if (this.fault) return;
    const err = checkMessage(msg);
    if (err) return;
    switch (msg.t) {
      case 'sync':
        return this._onSync(msg);
      case 'steps':
        return this._onSteps(msg.steps);
      case 'lobby':
        if (!this.started) {
          this.seats = msg.seats;
          this._notify({ lobby: true });
        }
        return undefined;
      case 'reject':
        this.pending.delete(msg.intentId);
        this.lastError = msg.error;
        this._notify({ error: msg.error });
        return undefined;
      case 'error':
        this.lastError = msg.error;
        this._notify({ error: msg.error });
        return undefined;
      default:
        return undefined;
    }
  }

  async _onSync(m: any): Promise<void> {
    if (m.hostPubKey !== this.hostPubKey) return this._setFault('Unexpected host key.');
    if (this.started && JSON.stringify(m.seats) !== JSON.stringify(this.seats)) {
      return this._setFault('The host changed the seat table.');
    }
    this.gid = m.gid;
    this.epoch = m.epoch;
    this.seats = m.seats;
    const mine = (m.seats as SeatInfo[]).find(s => s.pubKey === this.identity.pubKey);
    this.seat = mine ? mine.seat : null;
    if (!m.started) {
      this._notify({ lobby: true });
      return undefined;
    }
    if (!this.state || (m.fromRev === 0 && this.rev > 0)) {
      this.config = m.config;
      this.started = true;
      this.state = this.game.initial(m.config);
      this.digest = this.game.digest(this.state);
      this.rev = 0;
    }
    if (m.fromRev > this.rev) {
      this._askResync();
      return undefined;
    }
    this._notify({ started: true });
    return this._onSteps(m.steps);
  }

  _askResync(): void {
    if (this._resyncAsked === this.rev) return;
    this._resyncAsked = this.rev;
    this.transport && this.transport.send({ t: 'resync', lastRev: this.rev });
  }

  async _onSteps(steps: SignedStep[]): Promise<void> {
    let applied = 0;
    for (const step of steps) {
      if (step.rev <= this.rev) continue;
      if (step.rev !== this.rev + 1) {
        this._askResync();
        break;
      }
      if (!(await this._verifyAndApply(step))) return undefined;
      applied++;
    }
    // Always acknowledge, even for duplicates, so the host stops retransmitting.
    void applied;
    this._scheduleAck();
    return undefined;
  }

  /** One cumulative ack per burst of messages instead of one per message. */
  _scheduleAck(): void {
    if (this._ackScheduled) return;
    this._ackScheduled = true;
    this._busy++;
    setTimeout(() => {
      this._ackScheduled = false;
      this.transport && this.transport.send({ t: 'ack', rev: this.rev });
      this._busy--;
    }, 0);
  }

  async _verifyAndApply(s: SignedStep): Promise<boolean> {
    if (!(await verifySig(this.hostPubKey, stepPayload(s), s.sig))) {
      this._setFault(`Bad host signature at step ${s.rev}.`);
      return false;
    }
    if (s.epoch < this.epoch) {
      this._setFault(`Stale epoch at step ${s.rev}.`);
      return false;
    }
    if (s.prev !== this.digest) {
      this._setFault(`Digest chain broken at step ${s.rev}.`);
      return false;
    }
    const seat = this.seats ? this.seats[s.by] : undefined;
    const hostOrAi = s.by === 0 || s.by === -1 || (seat && seat.ai);
    if (!hostOrAi) {
      if (!seat || !(await verifySig(seat.pubKey, intentPayload(this.gid, s.intentId, s.action), s.isig))) {
        this._setFault(`Missing or invalid player signature at step ${s.rev}.`);
        return false;
      }
    }
    let next: any;
    try {
      next = this.game.apply(this.state, s.action, s.by);
    } catch (e) {
      this._setFault(`Illegal step ${s.rev}: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
    if (this.game.digest(next) !== s.digest) {
      this._setFault(`Desync at step ${s.rev}.`);
      return false;
    }
    this.state = next;
    this.digest = s.digest;
    this.rev = s.rev;
    this.epoch = s.epoch;
    if (s.by === this.seat) this.pending.delete(s.intentId);
    this._notify({ action: s.action, step: s });
    return true;
  }

  /** Session interface. Validates locally first, then signs and sends the intent. */
  dispatch(action: Record<string, any> & { by?: number }): DispatchResult {
    if (this.fault) return { ok: false, error: 'This game is frozen: ' + this.fault };
    if (!this.state || this.seat === null) return { ok: false, error: 'The game has not started.' };
    const { by, ...a } = action;
    if (by !== undefined && by !== this.seat) return { ok: false, error: 'You can only act for your own seat.' };
    const v = this.game.validate(this.state, a, this.seat);
    if (!v.ok) return v;
    const intentId = `${this.seat}:${++this._n}:${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
    this._busy++;
    this.identity
      .sign(intentPayload(this.gid, intentId, a))
      .then(sig => {
        const msg = { t: 'intent', intentId, action: a, sig };
        this.pending.set(intentId, { msg, sentAt: this.now() });
        this.transport && this.transport.send(msg);
      })
      .finally(() => { this._busy--; });
    return { ok: true, pending: true };
  }

  /** Call periodically: re-sends intents the host has not answered yet, and retries the handshake. */
  tick(): void {
    const t = this.now();
    if ((!this.started || this.seat === null) && this.transport && t - this._lastHello >= this.resendMs) {
      this._hello();
    }
    for (const p of this.pending.values()) {
      if (t - p.sentAt >= this.resendMs) {
        p.sentAt = t;
        this.transport && this.transport.send(p.msg);
      }
    }
  }
}
