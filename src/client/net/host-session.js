// HostSession: the game authority (the host player's browser). It owns the state and the signed
// step log, validates every intent with the shared rules, stamps the acting seat from the
// connection identity, signs each step and streams it to every connected client.
//
// It exposes the same Session interface the UI already uses (state, dispatch, subscribe), so the
// host's own screen works exactly like a LocalSession. `dispatch` accepts `by` for the host's own
// seat (0) and for seats the host drives (AI seats, neutral forces = -1).

import { bannerWars, digest } from '../../shared/gamedef.js';
import { verifySig, isValidPubKey } from '../../shared/crypto.js';
import { checkMessage, intentPayload, stepPayload, cleanName } from '../../shared/protocol.js';

const CHUNK = 200;
const CHUNK_CHARS = 40000; // the relay refuses payloads over 64000 characters

export class HostSession {
  /**
   * @param identity   from createIdentity()
   * @param config     { players: [{name, ai}], seed?, winPct?, maxRounds? }; seat 0 is the host
   * @param now        injectable clock (ms) for resend timing
   */
  constructor({ identity, config, game = bannerWars, name = 'Host', now = () => Date.now(), resendMs = 1500, flushMs = 0, fillWithAi = true, _unsafeAcceptUnsigned = false }) {
    // HostSession implements LogSync (ordered, signed step log), which suits turn-based games.
    // Real-time games need a different sync strategy (TickSync): see docs/NETWORKING.md section 8.
    if (game.mode !== 'turn-based') throw new Error(`HostSession (LogSync) supports turn-based games, not "${game.mode}".`);
    this.game = game;
    this.identity = identity;
    this.base = config;
    this.now = now; this.resendMs = resendMs; this.flushMs = flushMs; this.fillWithAi = fillWithAi;
    this._pumpScheduled = false;
    this._unsafe = _unsafeAcceptUnsigned; // test-only: simulates a rogue host that skips intent checks
    this.seats = config.players.map((p, i) => ({ seat: i, name: cleanName(p.name) || `Player ${i + 1}`, ai: !!p.ai, pubKey: null }));
    this.seats[0].pubKey = identity.pubKey;
    this.seats[0].ai = false;
    this.seats[0].name = cleanName(name) || this.seats[0].name;
    this.conns = new Set();
    this.connBySeat = new Map();
    this.subs = new Set();
    this.started = false;
    this.state = null; this.digest = null; this.gid = null; this.finalConfig = null;
    this.steps = []; this.rev = 0; this.epoch = 1;
    this._signedRev = 0;
    this._queue = Promise.resolve();
    this._signChain = Promise.resolve();
    this._pending = 0;
    this._seen = new Map(); // seat -> Map(intentId -> true)
  }

  get busy() { return this._pending; }

  /** seat -> 'relay' | 'webrtc' | 'direct' for connected peers (diagnostics / UI). */
  paths() {
    const out = {};
    for (const [seat, c] of this.connBySeat) out[seat] = c.transport.path || c.transport.kind || 'direct';
    return out;
  }
  idle() { return this._queue; }

  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn); }
  _notify(meta) { for (const fn of [...this.subs]) fn(this.state, meta); }

  publicSeats() { return this.seats.map(s => ({ seat: s.seat, name: s.name, ai: s.ai, pubKey: s.pubKey })); }

  setSeatAi(seatIndex, ai) {
    if (this.started) return { ok: false, error: 'The game has already started.' };
    const seat = this.seats[seatIndex];
    if (!seat || seat.seat === 0) return { ok: false, error: 'Invalid seat.' };
    if (seat.pubKey) return { ok: false, error: 'That seat is already taken.' };
    seat.ai = !!ai;
    seat.name = seat.ai ? `Computer ${seat.seat}` : `Player ${seat.seat + 1}`;
    this._broadcastLobby();
    this._notify({ lobby: true });
    return { ok: true };
  }

  // ---- connections -----------------------------------------------------------------------
  addPeer(transport) {
    const conn = { transport, seat: null, acked: 0, sentRev: 0, lastSend: 0, synced: false };
    this.conns.add(conn);
    transport.onmessage = msg => this._enqueue(conn, msg);
    transport.onstatus = s => {
      if (s === 'closed') {
        conn.synced = false;
        this.conns.delete(conn);
        if (conn.seat !== null && this.connBySeat.get(conn.seat) === conn) {
          this.connBySeat.delete(conn.seat);
          if (!this.started) { // leaving the waiting room frees the seat
            const seat = this.seats[conn.seat];
            seat.pubKey = null;
            seat.name = `Player ${seat.seat + 1}`;
            this._broadcastLobby();
            this._notify({ lobby: true });
          }
        }
      }
    };
    return conn;
  }

  _send(conn, msg) { return conn.transport.send(msg); }

  _enqueue(conn, msg) {
    this._pending++;
    this._queue = this._queue
      .then(() => this._handle(conn, msg))
      .catch(e => { console.warn('HostSession error:', e); })
      .finally(() => { this._pending--; });
  }

  async _handle(conn, msg) {
    const err = checkMessage(msg);
    if (err) { this._send(conn, { t: 'error', error: err }); return; }
    switch (msg.t) {
      case 'hello': return this._onHello(conn, msg);
      case 'intent': return this._onIntent(conn, msg);
      case 'ack':
        conn.acked = Math.min(Math.max(conn.acked, msg.rev), this._signedRev);
        conn.sentRev = Math.max(conn.sentRev, conn.acked);
        return this._pump(conn);
      case 'resync':
        conn.acked = Math.min(msg.lastRev ?? msg.rev ?? 0, this._signedRev);
        conn.sentRev = conn.acked;
        return this._pump(conn);
      case 'ping': this._send(conn, { t: 'pong' }); return undefined;
      default: return undefined;
    }
  }

  async _onHello(conn, msg) {
    if (!(await isValidPubKey(msg.pubKey))) { this._send(conn, { t: 'error', error: 'Invalid public key.' }); return; }
    // Transports that authenticate peers (the relay Room) tell us who is really on the other end.
    if (conn.transport.peerPubKey && conn.transport.peerPubKey !== msg.pubKey) {
      this._send(conn, { t: 'error', error: 'Key mismatch.' });
      return;
    }
    let seat = this.seats.find(s => s.pubKey === msg.pubKey);
    if (!seat) {
      if (this.started) { this._send(conn, { t: 'error', error: 'The game has already started.' }); return; }
      seat = this.seats.find(s => !s.ai && !s.pubKey);
      if (!seat) { this._send(conn, { t: 'error', error: 'The room is full.' }); return; }
      seat.pubKey = msg.pubKey;
      seat.name = cleanName(msg.name) || seat.name;
    }
    const old = this.connBySeat.get(seat.seat);
    if (old && old !== conn) { old.seat = null; old.synced = false; }
    conn.seat = seat.seat;
    this.connBySeat.set(seat.seat, conn);
    this._sendSync(conn, msg.lastRev ?? 0);
    if (!this.started) { this._broadcastLobby(); this._notify({ lobby: true }); }
  }

  _sendSync(conn, fromRev) {
    if (fromRev > this._signedRev) fromRev = 0; // client claims to be ahead of us: send everything
    const steps = this._chunk(fromRev);
    conn.acked = fromRev;
    conn.sentRev = fromRev + steps.length;
    conn.lastSend = this.now();
    conn.synced = true;
    this._send(conn, {
      t: 'sync', gid: this.gid, epoch: this.epoch, hostPubKey: this.identity.pubKey,
      config: this.finalConfig, seats: this.publicSeats(), started: this.started, fromRev, steps,
    });
  }

  /** Signed steps after `from`, limited by count and by message size (always at least one). */
  _chunk(from) {
    const out = [];
    let size = 0;
    for (let i = from; i < Math.min(this._signedRev, from + CHUNK); i++) {
      size += JSON.stringify(this.steps[i]).length;
      if (out.length && size > CHUNK_CHARS) break;
      out.push(this.steps[i]);
    }
    return out;
  }

  _broadcastLobby() {
    for (const c of this.conns) if (c.seat !== null) this._send(c, { t: 'lobby', seats: this.publicSeats() });
  }

  /** Sends whatever signed steps this connection has not been sent yet (chunked). */
  _pump(conn) {
    if (!conn.synced || conn.seat === null) return;
    const from = Math.max(conn.sentRev, conn.acked);
    if (from >= this._signedRev) return;
    const steps = this._chunk(from);
    conn.sentRev = from + steps.length;
    conn.lastSend = this.now();
    this._send(conn, { t: 'steps', steps });
  }

  /** Several steps signed in the same moment go out as one message per client. */
  _schedulePump() {
    if (this._pumpScheduled) return;
    this._pumpScheduled = true;
    this._pending++;
    setTimeout(() => {
      this._pumpScheduled = false;
      for (const c of this.conns) this._pump(c);
      this._pending--;
    }, this.flushMs);
  }

  /** Call periodically (e.g. every second): re-sends steps a client has not acknowledged. */
  tick() {
    const t = this.now();
    for (const c of this.conns) {
      if (c.synced && c.acked < c.sentRev && t - c.lastSend >= this.resendMs) {
        c.sentRev = c.acked;
        this._pump(c);
      }
    }
  }

  // ---- game ------------------------------------------------------------------------------
  /** Locks the seats, picks the seed, creates the game and tells every client. */
  start() {
    if (this.started) return { ok: false, error: 'Already started.' };
    const open = this.seats.filter(s => !s.ai && !s.pubKey);
    if (open.length && !this.fillWithAi) return { ok: false, error: 'Some seats are still empty.' };
    for (const s of open) s.ai = true;
    const seed = this.base.seed ?? (crypto.getRandomValues(new Uint32Array(1))[0] >>> 1);
    this.finalConfig = {
      players: this.seats.map(s => ({ name: s.name, ai: s.ai })),
      seed, ...(this.game.pack ? { pack: this.game.pack(this.base.pack) } : {}), winPct: this.base.winPct, maxRounds: this.base.maxRounds, battleMode: this.base.battleMode, diceSplitMode: this.base.diceSplitMode, mapMode: this.base.mapMode, buildMap: this.base.buildMap === 'players' ? 'players' : 'auto', placeUnits: this.base.placeUnits === 'players' ? 'players' : 'auto',
    };
    this.gid = digest(this.finalConfig);
    this.state = this.game.initial(this.finalConfig);
    this.digest = this.game.digest(this.state);
    this.started = true;
    for (const c of this.conns) if (c.seat !== null) this._sendSync(c, 0);
    this._notify({ started: true });
    return { ok: true };
  }

  outcome() { return this.state ? this.game.outcome(this.state) : null; }

  /** Project authoritative state for a viewer seat, applying fogOfWar without mutating st.
   *  Note: simultaneous orders are redacted in projection only; this is not commit-reveal secrecy. */
  projectState(state, viewerSeat) {
    let st = state ? structuredClone(state) : null;
    if (!st) return st;
    st = projectPending(st, viewerSeat);
    const R = packFor(st);
    const co = R?.data?.flow?.classicOptions || R?.flow?.classicOptions || {};
    const fog = co?.fogOfWar || 'none';
    if (fog === 'none') return st;
    const adj = st.adj || {};
    const isVisible = (id, t) => {
      if (t?.owner === viewerSeat) return true;
      const neighbors = (adj[id] || []);
      return neighbors.some(nid => st.territories?.[nid]?.owner === viewerSeat);
    };
    for (const [id, t] of Object.entries(st.territories || {})) {
      if (!t) continue;
      if (isVisible(id, t)) continue;
      if (fog === 'counts_hidden') {
        for (const k of ['i','c','a']) if (t.units) t.units[k] = null;
        t.fogMasked = 'counts';
      } else if (fog === 'unexplored') {
        for (const k of ['i','c','a']) if (t.units) t.units[k] = null;
        t.owner = null;
        t.terrain = 'unknown';
        t.name = '?';
        t.fortress = false;
        t.railway = false;
        t.fogMasked = 'unexplored';
      }
    }
    return st;
  }

  /** Host UI entry point. `by` defaults to the host seat; the host may also drive AI seats and neutrals. */
  dispatch(action) {
    if (!this.started) return { ok: false, error: 'The game has not started.' };
    const { by = 0, ...a } = action;
    const driven = by === 0 || by === -1 || (this.seats[by] && this.seats[by].ai);
    if (!driven) return { ok: false, error: 'You can only act for your own seat.' };
    const r = this._commit(by, a, `h:${this.rev + 1}`, null);
    return r.ok ? { ok: true, state: this.state } : r;
  }

  /** Plays every AI / neutral move until a human must act. Returns the number of steps taken. */
  runAi(max = 20000) {
    let n = 0;
    while (this.started && n < max && !this.outcome()) {
      let who = this.game.actor(this.state);
      const st = this.state;
      const R = this.game.rulesFor ? this.game.rulesFor(st) : null;
      const phase = st?.cursor?.section === 'mapTurn' ? R?.flow?.mapTurn?.phases?.[st.cursor.phaseIndex] : null;
      if (phase?.cadence === 'simultaneous') {
        const aiSeat = (st.cursor.seats || []).find(id => st.cursor.alive?.[id] !== false && !st.cursor.readySeats?.includes(id) && this.seats[id]?.ai);
        if (aiSeat === undefined) break;
        who = aiSeat;
      }
      if (!(who === -1 || (this.seats[who] && this.seats[who].ai))) break;
      // temporarily set current? game.ai uses actor. For simultaneous, force by passing? ai() doesn't take seat. We'll set state.current? Instead call with a cloned state? Simpler: set st.current=who before ai
      const prevCurrent = st.current;
      st.current = who;
      const act = this.game.ai && this.game.ai(st, who);
      st.current = prevCurrent;
      if (!act) break;
      const a = { ...act, by: who };
      if (!this.dispatch(a).ok) break;
      n++;
    }
    return n;
  }

  async _onIntent(conn, msg) {
    const reject = error => this._send(conn, { t: 'reject', intentId: msg.intentId, error });
    if (conn.seat === null || !this.started) return reject('Join the game first.');
    if ('by' in msg.action) return reject('Intents must not carry "by".');
    const seat = this.seats[conn.seat];
    if (!this._unsafe && !(await verifySig(seat.pubKey, intentPayload(this.gid, msg.intentId, msg.action), msg.sig))) {
      return reject('Bad signature.');
    }
    let seen = this._seen.get(seat.seat);
    if (!seen) { seen = new Map(); this._seen.set(seat.seat, seen); }
    if (seen.has(msg.intentId)) return undefined; // duplicate (client resend): already applied or rejected
    seen.set(msg.intentId, true);
    if (seen.size > 2000) seen.delete(seen.keys().next().value);
    const r = this._commit(seat.seat, msg.action, msg.intentId, msg.sig);
    return r.ok ? undefined : reject(r.error);
  }

  _commit(by, action, intentId, isig) {
    let next;
    try { next = this.game.apply(this.state, action, by); } catch (e) { return { ok: false, error: e.message }; }
    const step = {
      epoch: this.epoch, rev: this.rev + 1, by, action, intentId, isig: isig || null,
      prev: this.digest, digest: this.game.digest(next), sig: null,
    };
    this.state = next; this.digest = step.digest; this.rev = step.rev;
    this.steps.push(step);
    this._notify({ action, step });
    this._pending++;
    this._signChain = this._signChain.then(async () => {
      step.sig = await this.identity.sign(stepPayload(step));
      this._signedRev = step.rev;
      this._schedulePump();
    }).catch(e => console.warn('sign error', e)).finally(() => { this._pending--; });
    return { ok: true };
  }
}
