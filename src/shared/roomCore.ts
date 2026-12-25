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

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type PeerRole = 'host' | 'client';

export interface RoomLimits {
  maxMessage: number;
  maxPayload: number;
  maxPeers: number;
  bucketCap: number;
  refillPerSec: number;
  hostBucketCap: number;
  hostRefillPerSec: number;
  strikesToClose: number;
  retentionMs: number;
}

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

export interface RoomConnection extends ConnAttachment {
  connId: string;
  send: (raw: string) => void;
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

export interface PeerInfo {
  peerId: string | null;
  pubKey: string | null;
  name: string;
}

export interface PeersView {
  t: 'room.peers';
  hostOnline: boolean;
  hostPubKey: string;
  peers: PeerInfo[];
}

export type RoomOutboundMessage =
  | { t: 'room.challenge'; code: string; nonce: string | null }
  | {
      t: 'room.joined';
      peerId: string | null;
      role: PeerRole | null;
      code: string;
      hostOnline: boolean;
      hostPubKey: string;
      peers: PeerInfo[];
    }
  | PeersView
  | { t: 'room.error'; error: string }
  | { t: 'room.undeliverable'; to: string }
  | { t: 'relay'; from: string | null; payload: unknown }
  | { t: 'pong' };

// ------------------------------------------------------------------------------------------------
// Constants & Helpers
// ------------------------------------------------------------------------------------------------
export const ROOM_LIMITS: Readonly<RoomLimits> = {
  maxMessage: 70000,      // raw frame size (chars)
  maxPayload: 64000,      // JSON size of a relay payload
  maxPeers: 6,            // seats including the host
  bucketCap: 200,         // burst of messages per client connection
  refillPerSec: 100,      // sustained messages per second per client connection
  hostBucketCap: 2000,    // the host fans game state out to every client, so it gets a larger budget
  hostRefillPerSec: 1000,
  strikesToClose: 25,     // rate-limit violations before the socket is closed
  retentionMs: 10 * 60 * 1000,
};

/** Bytes a peer signs to prove it owns the key it claims. Bound to the room and a one-time nonce. */
export const joinPayload = (code: string, nonce: string): string =>
  `bw-room-join|${code}|${nonce}`;

const hex = (n: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');

// ------------------------------------------------------------------------------------------------
// RoomCore
// ------------------------------------------------------------------------------------------------
export class RoomCore {
  private readonly now: () => number;
  private readonly hooks: RoomHooks;
  private readonly limits: RoomLimits;
  private meta: RoomMeta | null = null;
  private readonly conns = new Map<string, RoomConnection>();
  private lastActive: number;
  readonly stats = { relayed: 0, dropped: 0, errors: 0 };

  constructor({ now = () => Date.now(), hooks = {}, limits = {} }: RoomCoreOptions = {}) {
    this.now = now;
    this.hooks = hooks;
    this.limits = { ...ROOM_LIMITS, ...limits };
    this.lastActive = now();
  }

  get initialized(): boolean {
    return Boolean(this.meta);
  }

  /** Called once by the Worker when the room is created. Returns false if it already exists. */
  init({ code, hostPubKey, maxPeers }: { code: string; hostPubKey: string; maxPeers?: number }): boolean {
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
  connect(connId: string, send: (raw: string) => void): void {
    if (!this.meta) {
      send(JSON.stringify({ t: 'room.error', error: 'No such room.' }));
      this.hooks.close?.(connId, 4004, 'No such room');
      return;
    }

    const c = this._newConn(connId, send, {
      authed: false,
      nonce: hex(16),
      role: null,
      peerId: null,
      pubKey: null,
      name: '',
    });
    this.conns.set(connId, c);
    this._persist(c);
    this.lastActive = this.now();
    this._send(c, { t: 'room.challenge', code: this.meta.code, nonce: c.nonce });
  }

  /** After hibernation: rebuild a connection from its saved attachment. */
  restoreConn(connId: string, send: (raw: string) => void, att: ConnAttachment): void {
    this.conns.set(connId, this._newConn(connId, send, att));
  }

  private _newConn(connId: string, send: (raw: string) => void, att: ConnAttachment): RoomConnection {
    return {
      connId,
      send,
      authed: Boolean(att.authed),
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

  private _persist(c: RoomConnection): void {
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
    for (const c of this.conns.values()) {
      if (c.authed) n++;
    }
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
  private _send(c: RoomConnection, obj: RoomOutboundMessage): boolean {
    try {
      c.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  private _err(c: RoomConnection, error: string): void {
    this.stats.errors++;
    this._send(c, { t: 'room.error', error });
  }

  private _closeConn(c: RoomConnection, code: number, reason: string): void {
    this.hooks.close?.(c.connId, code, reason);
  }

  peersView(): PeersView {
    const host = [...this.conns.values()].find(c => c.authed && c.role === 'host');
    const peers = [...this.conns.values()]
      .filter(c => c.authed && c.role === 'client')
      .map(c => ({ peerId: c.peerId, pubKey: c.pubKey, name: c.name }));
    return {
      t: 'room.peers',
      hostOnline: Boolean(host),
      hostPubKey: this.meta?.hostPubKey ?? '',
      peers,
    };
  }

  private _broadcastPeers(): void {
    const v = this.peersView();
    for (const c of this.conns.values()) {
      if (c.authed) this._send(c, v);
    }
  }

  // ---- inbound ----------------------------------------------------------------------------------
  private _take(c: RoomConnection): boolean {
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

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this._err(c, 'Invalid JSON.');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { t?: unknown }).t !== 'string') {
      this._err(c, 'Invalid message.');
      return;
    }

    const m = parsed as Record<string, unknown> & { t: string };
    switch (m.t) {
      case 'room.join':
        await this._join(c, m);
        return;
      case 'relay':
        this._relay(c, m);
        return;
      case 'ping':
        this._send(c, { t: 'pong' });
        return;
      default:
        this._err(c, 'Unknown message type.');
    }
  }

  private async _join(c: RoomConnection, m: Record<string, unknown>): Promise<void> {
    if (!this.meta) return;
    if (c.authed) {
      this._err(c, 'Already joined.');
      return;
    }
    if (c.joining || !c.nonce) {
      this._err(c, 'No pending challenge.');
      return;
    }

    c.joining = true;
    const nonce = c.nonce;
    const okKey = await isValidPubKey(m.pubKey);
    const okSig =
      okKey &&
      typeof m.pubKey === 'string' &&
      (await verifySig(m.pubKey, joinPayload(this.meta.code, nonce), m.sig));

    if (this.conns.get(c.connId) !== c) return; // closed while verifying
    c.joining = false;

    if (!okSig || typeof m.pubKey !== 'string') {
      this._err(c, 'Bad signature.');
      this._closeConn(c, 4003, 'Bad signature');
      return;
    }

    c.nonce = null; // a challenge is single-use
    const pubKey = m.pubKey;
    const isHost = pubKey === this.meta.hostPubKey;

    // a newer connection with the same key replaces the older one (reconnect)
    for (const o of [...this.conns.values()]) {
      if (o !== c && o.authed && o.pubKey === pubKey) {
        this.conns.delete(o.connId);
        this._err(o, 'Replaced by a newer connection.');
        this._closeConn(o, 4001, 'Replaced');
      }
    }

    if (!isHost) {
      const clients = [...this.conns.values()].filter(o => o.authed && o.role === 'client').length;
      if (clients >= this.meta.maxPeers - 1) {
        this._err(c, 'The room is full.');
        this._closeConn(c, 4009, 'Room full');
        return;
      }
    }

    c.authed = true;
    c.role = isHost ? 'host' : 'client';
    c.peerId = isHost ? 'host' : hex(4);
    c.pubKey = pubKey;
    c.name = cleanName(m.name);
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

  private _relay(c: RoomConnection, m: Record<string, unknown>): void {
    if (!c.authed) {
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

    let targets: RoomConnection[];
    if (c.role === 'client') {
      if (m.to !== 'host') {
        this._err(c, 'Clients can only send to the host.');
        return;
      }
      targets = [...this.conns.values()].filter(o => o.authed && o.role === 'host');
    } else if (m.to === '*') {
      targets = [...this.conns.values()].filter(o => o.authed && o.role === 'client');
    } else {
      targets = [...this.conns.values()].filter(
        o => o.authed && o.role === 'client' && o.peerId === m.to
      );
    }

    if (!targets.length) {
      this._send(c, { t: 'room.undeliverable', to: m.to });
      return;
    }

    const out: RoomOutboundMessage = { t: 'relay', from: c.peerId, payload: m.payload };
    for (const o of targets) {
      this._send(o, out);
    }
    this.stats.relayed += targets.length;
  }
}
