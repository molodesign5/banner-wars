// RoomCore: the relay logic of a game room, with no Cloudflare or DOM dependencies.
// The Durable Object in worker/room.js is a thin wrapper that feeds sockets into this class,
// and the tests drive it with in-memory sockets.
//
// What the Room does:    authenticates peers (challenge-response with their identity key),
//                        keeps a peer list, forwards opaque payloads, rate-limits, expires.
// What it never does:    run game rules, store game state, or interpret relay payloads.
//
// Topology is a star: clients may only address the host; the host may address one client
// (by peerId) or everybody ('*').

import { verifySig, isValidPubKey } from './crypto.js';
import { cleanName } from './protocol.js';

export interface RoomLimits {
  maxMessage: number;      // raw frame size (chars)
  maxPayload: number;      // JSON size of a relay payload
  maxPeers: number;        // seats including the host
  bucketCap: number;       // burst of messages per client connection
  refillPerSec: number;    // sustained messages per second per client connection
  hostBucketCap: number;   // the host fans game state out to every client, so it gets a larger budget
  hostRefillPerSec: number;
  strikesToClose: number;  // rate-limit violations before the socket is closed
  retentionMs: number;
}

export const ROOM_LIMITS: RoomLimits = {
  maxMessage: 70000,
  maxPayload: 64000,
  maxPeers: 6,
  bucketCap: 200,
  refillPerSec: 100,
  hostBucketCap: 2000,
  hostRefillPerSec: 1000,
  strikesToClose: 25,
  retentionMs: 10 * 60 * 1000,
};

export type PeerRole = 'host' | 'client';
export type SendFn = (data: string) => void;

export interface RoomMeta {
  code: string;
  hostPubKey: string;
  maxPeers: number;
  createdAt: number;
}

export interface ConnAttachment {
  authed: boolean;
  nonce: string | null;
  role: PeerRole | null;
  peerId: string | null;
  pubKey: string | null;
  name: string;
}

interface ConnState extends ConnAttachment {
  connId: string;
  send: SendFn;
  tokens: number;
  last: number;
  strikes: number;
  joining: boolean;
}

export interface RoomHooks {
  saveMeta?: (meta: RoomMeta) => void;
  persistConn?: (connId: string, attachment: ConnAttachment) => void;
  close?: (connId: string, code: number, reason: string) => void;
  setAlarm?: (timestampMs: number) => void;
}

export interface RoomCoreOptions {
  now?: () => number;
  hooks?: RoomHooks;
  limits?: Partial<RoomLimits>;
}

export interface RoomInitParams {
  code: string;
  hostPubKey: string;
  maxPeers?: number;
}

export interface PeerInfo {
  peerId: string;
  pubKey: string;
  name: string;
}

export interface PeersView {
  t: 'room.peers';
  hostOnline: boolean;
  hostPubKey: string;
  peers: PeerInfo[];
}

export interface RoomStats {
  relayed: number;
  dropped: number;
  errors: number;
}

// Inbound messages (validated at runtime)
interface InboundJoinMessage {
  t: 'room.join';
  pubKey?: unknown;
  sig?: unknown;
  name?: unknown;
}

interface InboundRelayMessage {
  t: 'relay';
  to?: unknown;
  payload?: unknown;
}

// Outbound messages
export type OutboundMessage =
  | { t: 'room.error'; error: string }
  | { t: 'room.challenge'; code: string; nonce: string }
  | { t: 'room.joined'; peerId: string; role: PeerRole; code: string; hostOnline: boolean; hostPubKey: string; peers: PeerInfo[] }
  | PeersView
  | { t: 'room.undeliverable'; to: string }
  | { t: 'relay'; from: string; payload: unknown }
  | { t: 'pong' };

/** Bytes a peer signs to prove it owns the key it claims. Bound to the room and a one-time nonce. */
export const joinPayload = (code: string, nonce: string): string => `bw-room-join|${code}|${nonce}`;

const hex = (n: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

export class RoomCore {
  private now: () => number;
  private hooks: RoomHooks;
  public readonly limits: RoomLimits;
  public meta: RoomMeta | null = null;
  private conns = new Map<string, ConnState>();
  private lastActive: number;
  public readonly stats: RoomStats = { relayed: 0, dropped: 0, errors: 0 };

  /**
   * hooks (all optional): saveMeta(meta), persistConn(connId, attachment), close(connId, code, reason),
   *                       setAlarm(timestampMs)
   */
  constructor({ now = () => Date.now(), hooks = {}, limits = {} }: RoomCoreOptions = {}) {
    this.now = now;
    this.hooks = hooks;
    this.limits = { ...ROOM_LIMITS, ...limits };
    this.lastActive = now();
  }

  get initialized(): boolean {
    return !!this.meta;
  }

  /** Called once by the Worker when the room is created. Returns false if it already exists. */
  init({ code, hostPubKey, maxPeers }: RoomInitParams): boolean {
    if (this.meta) return false;
    const n = typeof maxPeers === 'number' && Number.isInteger(maxPeers) ? maxPeers : this.limits.maxPeers;
    this.meta = {
      code,
      hostPubKey,
      maxPeers: Math.min(this.limits.maxPeers, Math.max(2, n)),
      createdAt: this.now(),
    };
    this.hooks.saveMeta?.(this.meta);
    this.lastActive = this.now();
    this.hooks.setAlarm?.(this.now() + this.limits.retentionMs);
    return true;
  }

  restoreMeta(meta: RoomMeta): void {
    this.meta = meta;
  }

  // ---- connection lifecycle ---------------------------------------------------------------------
  connect(connId: string, send: SendFn): void {
    if (!this.meta) {
      send(JSON.stringify({ t: 'room.error', error: 'No such room.' } satisfies OutboundMessage));
      this.hooks.close?.(connId, 4004, 'No such room');
      return;
    }
    const nonce = hex(16);
    const c = this._newConn(connId, send, {
      authed: false,
      nonce,
      role: null,
      peerId: null,
      pubKey: null,
      name: '',
    });
    this.conns.set(connId, c);
    this._persist(c);
    this.lastActive = this.now();
    this._send(c, { t: 'room.challenge', code: this.meta.code, nonce });
  }

  /** After hibernation: rebuild a connection from its saved attachment. */
  restoreConn(connId: string, send: SendFn, att: Partial<ConnAttachment>): void {
    this.conns.set(connId, this._newConn(connId, send, att));
  }

  private _newConn(connId: string, send: SendFn, att: Partial<ConnAttachment>): ConnState {
    return {
      connId,
      send,
      authed: !!att.authed,
      nonce: att.nonce ?? null,
      role: att.role ?? null,
      peerId: att.peerId ?? null,
      pubKey: att.pubKey ?? null,
      name: att.name ?? '',
      tokens: this.limits.bucketCap,
      last: this.now(),
      strikes: 0,
      joining: false,
    };
  }

  private _persist(c: ConnState): void {
    this.hooks.persistConn?.(c.connId, {
      authed: c.authed,
      nonce: c.nonce,
      role: c.role,
      peerId: c.peerId,
      pubKey: c.pubKey,
      name: c.name,
    });
  }

  close(connId: string): void {
    const c = this.conns.get(connId);
    if (!c) return;
    this.conns.delete(connId);
    this.lastActive = this.now();
    if (c.authed) this._broadcastPeers();
    if (!this._authedCount()) {
      this.hooks.setAlarm?.(this.now() + this.limits.retentionMs);
    }
  }

  private _authedCount(): number {
    let n = 0;
    for (const c of this.conns.values()) if (c.authed) n++;
    return n;
  }

  /** Durable Object alarm: returns 'delete' when the room is idle and expired, otherwise 'keep'. */
  alarm(): 'delete' | 'keep' {
    if (this._authedCount() === 0 && this.now() - this.lastActive >= this.limits.retentionMs) {
      return 'delete';
    }
    this.hooks.setAlarm?.(this.now() + this.limits.retentionMs);
    return 'keep';
  }

  // ---- sending ----------------------------------------------------------------------------------
  private _send(c: ConnState, obj: OutboundMessage): boolean {
    try {
      c.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  private _err(c: ConnState, error: string): void {
    this.stats.errors++;
    this._send(c, { t: 'room.error', error });
  }

  private _closeConn(c: ConnState, code: number, reason: string): void {
    this.hooks.close?.(c.connId, code, reason);
  }

  peersView(): PeersView {
    if (!this.meta) throw new Error('Room not initialized');
    const host = [...this.conns.values()].find((c) => c.authed && c.role === 'host');
    const peers: PeerInfo[] = [...this.conns.values()]
      .filter((c): c is ConnState & { peerId: string; pubKey: string } =>
        c.authed && c.role === 'client' && c.peerId !== null && c.pubKey !== null
      )
      .map((c) => ({ peerId: c.peerId, pubKey: c.pubKey, name: c.name }));
    return { t: 'room.peers', hostOnline: !!host, hostPubKey: this.meta.hostPubKey, peers };
  }

  private _broadcastPeers(): void {
    const v = this.peersView();
    for (const c of this.conns.values()) if (c.authed) this._send(c, v);
  }

  // ---- inbound ----------------------------------------------------------------------------------
  private _take(c: ConnState): boolean {
    const t = this.now();
    const host = c.role === 'host';
    const cap = host ? this.limits.hostBucketCap : this.limits.bucketCap;
    const refill = host ? this.limits.hostRefillPerSec : this.limits.refillPerSec;
    c.tokens = Math.min(cap, c.tokens + ((t - c.last) / 1000) * refill);
    c.last = t;
    if (c.tokens < 1) return false;
    c.tokens -= 1;
    return true;
  }

  async message(connId: string, raw: unknown): Promise<void> {
    const c = this.conns.get(connId);
    if (!c) return;
    this.lastActive = this.now();
    if (typeof raw !== 'string' || raw.length > this.limits.maxMessage) {
      this._err(c, 'Message too large or not text.');
      return;
    }
    if (!this._take(c)) {
      this.stats.dropped++;
      if (++c.strikes === 1 || c.strikes % 10 === 0) this._err(c, 'Rate limit exceeded.');
      if (c.strikes >= this.limits.strikesToClose) this._closeConn(c, 4008, 'Rate limit');
      return;
    }
    let m: unknown;
    try {
      m = JSON.parse(raw);
    } catch {
      this._err(c, 'Invalid JSON.');
      return;
    }
    if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') {
      this._err(c, 'Invalid message.');
      return;
    }
    const msg = m as { t: string };
    switch (msg.t) {
      case 'room.join':
        await this._join(c, msg as InboundJoinMessage);
        return;
      case 'relay':
        this._relay(c, msg as InboundRelayMessage);
        return;
      case 'ping':
        this._send(c, { t: 'pong' });
        return;
      default:
        this._err(c, 'Unknown message type.');
    }
  }

  private async _join(c: ConnState, m: InboundJoinMessage): Promise<void> {
    if (!this.meta) return;
    if (c.authed) {
      this._err(c, 'Already joined.');
      return;
    }
    if (c.joining || !c.nonce) {
      this._err(c, 'No pending challenge.');
      return;
    }
    if (typeof m.pubKey !== 'string' || typeof m.sig !== 'string') {
      this._err(c, 'Bad signature.');
      this._closeConn(c, 4003, 'Bad signature');
      return;
    }

    c.joining = true;
    const nonce = c.nonce;
    const okKey = await isValidPubKey(m.pubKey);
    const okSig = okKey && (await verifySig(m.pubKey, joinPayload(this.meta.code, nonce), m.sig));
    if (this.conns.get(c.connId) !== c) return; // closed while verifying
    c.joining = false;
    if (!okSig) {
      this._err(c, 'Bad signature.');
      this._closeConn(c, 4003, 'Bad signature');
      return;
    }
    c.nonce = null; // a challenge is single-use

    const isHost = m.pubKey === this.meta.hostPubKey;
    // a newer connection with the same key replaces the older one (reconnect)
    for (const o of [...this.conns.values()]) {
      if (o !== c && o.authed && o.pubKey === m.pubKey) {
        this.conns.delete(o.connId);
        this._err(o, 'Replaced by a newer connection.');
        this._closeConn(o, 4001, 'Replaced');
      }
    }
    if (!isHost) {
      const clients = [...this.conns.values()].filter((o) => o.authed && o.role === 'client').length;
      if (clients >= this.meta.maxPeers - 1) {
        this._err(c, 'The room is full.');
        this._closeConn(c, 4009, 'Room full');
        return;
      }
    }
    c.authed = true;
    c.role = isHost ? 'host' : 'client';
    c.peerId = isHost ? 'host' : hex(4);
    c.pubKey = m.pubKey;
    c.name = cleanName(typeof m.name === 'string' ? m.name : '');
    this._persist(c);
    const v = this.peersView();
    this._send(c, {
      t: 'room.joined',
      peerId: c.peerId,
      role: c.role,
      code: this.meta.code,
      hostOnline: v.hostOnline,
      hostPubKey: v.hostPubKey,
      peers: v.peers,
    });
    this._broadcastPeers();
  }

  private _relay(c: ConnState, m: InboundRelayMessage): void {
    if (!c.authed || !c.peerId) {
      this._err(c, 'Join the room first.');
      return;
    }
    if (typeof m.to !== 'string') {
      this._err(c, 'Missing target.');
      return;
    }
    if (m.payload === undefined || m.payload === null) {
      this._err(c, 'Missing payload.');
      return;
    }
    let size: number;
    try {
      size = JSON.stringify(m.payload).length;
    } catch {
      size = Infinity;
    }
    if (size > this.limits.maxPayload) {
      this._err(c, 'Payload too large.');
      return;
    }

    let targets: ConnState[];
    if (c.role === 'client') {
      if (m.to !== 'host') {
        this._err(c, 'Clients can only send to the host.');
        return;
      }
      targets = [...this.conns.values()].filter((o) => o.authed && o.role === 'host');
    } else if (m.to === '*') {
      targets = [...this.conns.values()].filter((o) => o.authed && o.role === 'client');
    } else {
      targets = [...this.conns.values()].filter(
        (o) => o.authed && o.role === 'client' && o.peerId === m.to
      );
    }
    if (!targets.length) {
      this._send(c, { t: 'room.undeliverable', to: m.to });
      return;
    }
    const out: OutboundMessage = { t: 'relay', from: c.peerId, payload: m.payload };
    for (const o of targets) this._send(o, out);
    this.stats.relayed += targets.length;
  }
}
