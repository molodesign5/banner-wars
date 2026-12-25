// @ts-nocheck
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

export const ROOM_LIMITS = {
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
export const joinPayload = (code, nonce) => `bw-room-join|${code}|${nonce}`;

const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');

export class RoomCore {
  /**
   * hooks (all optional): saveMeta(meta), persistConn(connId, attachment), close(connId, code, reason),
   *                       setAlarm(timestampMs)
   */
  constructor({ now = () => Date.now(), hooks = {}, limits = {} } = {}) {
    this.now = now; this.hooks = hooks;
    this.limits = { ...ROOM_LIMITS, ...limits };
    this.meta = null;
    this.conns = new Map();
    this.lastActive = now();
    this.stats = { relayed: 0, dropped: 0, errors: 0 };
  }

  get initialized() { return !!this.meta; }

  /** Called once by the Worker when the room is created. Returns false if it already exists. */
  init({ code, hostPubKey, maxPeers }) {
    if (this.meta) return false;
    const n = Number.isInteger(maxPeers) ? maxPeers : this.limits.maxPeers;
    this.meta = { code, hostPubKey, maxPeers: Math.min(this.limits.maxPeers, Math.max(2, n)), createdAt: this.now() };
    this.hooks.saveMeta && this.hooks.saveMeta(this.meta);
    this.lastActive = this.now();
    this.hooks.setAlarm && this.hooks.setAlarm(this.now() + this.limits.retentionMs);
    return true;
  }

  restoreMeta(meta) { this.meta = meta; }

  // ---- connection lifecycle ---------------------------------------------------------------------
  connect(connId, send) {
    if (!this.meta) {
      send(JSON.stringify({ t: 'room.error', error: 'No such room.' }));
      this.hooks.close && this.hooks.close(connId, 4004, 'No such room');
      return;
    }
    const c = this._newConn(connId, send, { authed: false, nonce: hex(16), role: null, peerId: null, pubKey: null, name: '' });
    this.conns.set(connId, c);
    this._persist(c);
    this.lastActive = this.now();
    this._send(c, { t: 'room.challenge', code: this.meta.code, nonce: c.nonce });
  }

  /** After hibernation: rebuild a connection from its saved attachment. */
  restoreConn(connId, send, att) {
    this.conns.set(connId, this._newConn(connId, send, att));
  }

  _newConn(connId, send, att) {
    return {
      connId, send, authed: !!att.authed, nonce: att.nonce ?? null, role: att.role ?? null,
      peerId: att.peerId ?? null, pubKey: att.pubKey ?? null, name: att.name ?? '',
      tokens: this.limits.bucketCap, last: this.now(), strikes: 0, joining: false,
    };
  }

  _persist(c) {
    this.hooks.persistConn && this.hooks.persistConn(c.connId, {
      authed: c.authed, nonce: c.nonce, role: c.role, peerId: c.peerId, pubKey: c.pubKey, name: c.name,
    });
  }

  close(connId) {
    const c = this.conns.get(connId);
    if (!c) return;
    this.conns.delete(connId);
    this.lastActive = this.now();
    if (c.authed) this._broadcastPeers();
    if (!this._authedCount()) this.hooks.setAlarm && this.hooks.setAlarm(this.now() + this.limits.retentionMs);
  }

  _authedCount() { let n = 0; for (const c of this.conns.values()) if (c.authed) n++; return n; }

  /** Durable Object alarm: returns 'delete' when the room is idle and expired, otherwise 'keep'. */
  alarm() {
    if (this._authedCount() === 0 && this.now() - this.lastActive >= this.limits.retentionMs) return 'delete';
    this.hooks.setAlarm && this.hooks.setAlarm(this.now() + this.limits.retentionMs);
    return 'keep';
  }

  // ---- sending ----------------------------------------------------------------------------------
  _send(c, obj) {
    try { c.send(JSON.stringify(obj)); return true; } catch { return false; }
  }

  _err(c, error) {
    this.stats.errors++;
    this._send(c, { t: 'room.error', error });
  }

  _closeConn(c, code, reason) {
    this.hooks.close && this.hooks.close(c.connId, code, reason);
  }

  peersView() {
    const host = [...this.conns.values()].find(c => c.authed && c.role === 'host');
    const peers = [...this.conns.values()].filter(c => c.authed && c.role === 'client')
      .map(c => ({ peerId: c.peerId, pubKey: c.pubKey, name: c.name }));
    return { t: 'room.peers', hostOnline: !!host, hostPubKey: this.meta.hostPubKey, peers };
  }

  _broadcastPeers() {
    const v = this.peersView();
    for (const c of this.conns.values()) if (c.authed) this._send(c, v);
  }

  // ---- inbound ----------------------------------------------------------------------------------
  _take(c) {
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

  async message(connId, raw) {
    const c = this.conns.get(connId);
    if (!c) return;
    this.lastActive = this.now();
    if (typeof raw !== 'string' || raw.length > this.limits.maxMessage) { this._err(c, 'Message too large or not text.'); return; }
    if (!this._take(c)) {
      this.stats.dropped++;
      if (++c.strikes === 1 || c.strikes % 10 === 0) this._err(c, 'Rate limit exceeded.');
      if (c.strikes >= this.limits.strikesToClose) this._closeConn(c, 4008, 'Rate limit');
      return;
    }
    let m;
    try { m = JSON.parse(raw); } catch { this._err(c, 'Invalid JSON.'); return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') { this._err(c, 'Invalid message.'); return; }
    switch (m.t) {
      case 'room.join': await this._join(c, m); return;
      case 'relay': this._relay(c, m); return;
      case 'ping': this._send(c, { t: 'pong' }); return;
      default: this._err(c, 'Unknown message type.');
    }
  }

  async _join(c, m) {
    if (c.authed) { this._err(c, 'Already joined.'); return; }
    if (c.joining || !c.nonce) { this._err(c, 'No pending challenge.'); return; }
    c.joining = true;
    const nonce = c.nonce;
    const okKey = await isValidPubKey(m.pubKey);
    const okSig = okKey && await verifySig(m.pubKey, joinPayload(this.meta.code, nonce), m.sig);
    if (this.conns.get(c.connId) !== c) return; // closed while verifying
    c.joining = false;
    if (!okSig) { this._err(c, 'Bad signature.'); this._closeConn(c, 4003, 'Bad signature'); return; }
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
      const clients = [...this.conns.values()].filter(o => o.authed && o.role === 'client').length;
      if (clients >= this.meta.maxPeers - 1) { this._err(c, 'The room is full.'); this._closeConn(c, 4009, 'Room full'); return; }
    }
    c.authed = true; c.role = isHost ? 'host' : 'client';
    c.peerId = isHost ? 'host' : hex(4);
    c.pubKey = m.pubKey; c.name = cleanName(m.name);
    this._persist(c);
    const v = this.peersView();
    this._send(c, { t: 'room.joined', peerId: c.peerId, role: c.role, code: this.meta.code, hostOnline: v.hostOnline, hostPubKey: v.hostPubKey, peers: v.peers });
    this._broadcastPeers();
  }

  _relay(c, m) {
    if (!c.authed) { this._err(c, 'Join the room first.'); return; }
    if (typeof m.to !== 'string') { this._err(c, 'Missing target.'); return; }
    if (m.payload === undefined || m.payload === null) { this._err(c, 'Missing payload.'); return; }
    let size;
    try { size = JSON.stringify(m.payload).length; } catch { size = Infinity; }
    if (size > this.limits.maxPayload) { this._err(c, 'Payload too large.'); return; }

    let targets;
    if (c.role === 'client') {
      if (m.to !== 'host') { this._err(c, 'Clients can only send to the host.'); return; }
      targets = [...this.conns.values()].filter(o => o.authed && o.role === 'host');
    } else if (m.to === '*') {
      targets = [...this.conns.values()].filter(o => o.authed && o.role === 'client');
    } else {
      targets = [...this.conns.values()].filter(o => o.authed && o.role === 'client' && o.peerId === m.to);
    }
    if (!targets.length) { this._send(c, { t: 'room.undeliverable', to: m.to }); return; }
    const out = { t: 'relay', from: c.peerId, payload: m.payload };
    for (const o of targets) this._send(o, out);
    this.stats.relayed += targets.length;
  }
}
