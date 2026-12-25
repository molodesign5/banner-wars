// @ts-nocheck
// Relay transport: game messages travel through the Room Durable Object over a WebSocket.
// The host stays the authority; the Room only forwards opaque payloads (see src/shared/room-core.js).
//
//   RoomClient          one authenticated WebSocket to a Room (challenge-response with the identity key)
//   RelayClientTransport  Transport a RemoteSession uses to talk to the host through the Room
//   RelayHostHub        gives a HostSession one Transport per connected peer
//
// `socket` is any WebSocket-like object: send(string), onmessage({data}), onclose(), close().

import { joinPayload } from '../../shared/room-core.js';
import { FallbackPeerTransport } from './fallback.js';

export class RoomClient {
  constructor({ socket, identity, name = '' }) {
    this.socket = socket; this.identity = identity; this.name = name;
    this.peerId = null; this.role = null; this.code = null;
    this.hostOnline = false; this.hostPubKey = null; this.peers = [];
    this.closed = false;
    this.onrelay = null; this.onpeers = null; this.onclose = null; this.onerror = null; this.onundeliverable = null;
    this.busy = 0;
    this._chain = Promise.resolve();
    this.ready = new Promise((res, rej) => { this._ready = { res, rej }; });
    this.ready.catch(() => {}); // avoid unhandled rejection noise when nobody awaits
    socket.onmessage = ev => this._enqueue(ev.data);
    socket.onclose = () => {
      this.closed = true;
      // run after any messages still being processed, so a final error message is not lost
      this.busy++;
      this._chain = this._chain.then(() => {
        this._ready.rej(new Error('Connection closed before joining.'));
        this.onclose && this.onclose();
      }).catch(() => {}).finally(() => { this.busy--; });
    };
  }

  _enqueue(raw) {
    this.busy++;
    this._chain = this._chain.then(() => this._handle(raw)).catch(() => {}).finally(() => { this.busy--; });
  }

  async _handle(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    switch (m.t) {
      case 'room.challenge': {
        const sig = await this.identity.sign(joinPayload(m.code, m.nonce));
        this.socket.send(JSON.stringify({ t: 'room.join', pubKey: this.identity.pubKey, name: this.name, sig }));
        break;
      }
      case 'room.joined':
        this.peerId = m.peerId; this.role = m.role; this.code = m.code;
        this.hostOnline = m.hostOnline; this.hostPubKey = m.hostPubKey; this.peers = m.peers;
        this._ready.res(this);
        this.onpeers && this.onpeers({ hostOnline: m.hostOnline, hostPubKey: m.hostPubKey, peers: m.peers, initial: true });
        break;
      case 'room.peers':
        this.hostOnline = m.hostOnline; this.peers = m.peers;
        this.onpeers && this.onpeers(m);
        break;
      case 'relay':
        this.onrelay && this.onrelay(m.from, m.payload);
        break;
      case 'room.undeliverable':
        this.onundeliverable && this.onundeliverable(m.to);
        break;
      case 'room.error':
        this._ready.rej(new Error(m.error));
        this.onerror && this.onerror(m.error);
        break;
      default: break;
    }
  }

  sendRelay(to, payload) {
    if (this.closed) return false;
    try { this.socket.send(JSON.stringify({ t: 'relay', to, payload })); return true; } catch { return false; }
  }

  close() { this.closed = true; try { this.socket.close(); } catch { /* already closed */ } }
}

/** Client -> host path. Pass it to RemoteSession.attach(). */
export class RelayClientTransport {
  constructor(room) {
    this.room = room;
    this.onmessage = null; this.onstatus = null;
    this.kind = 'relay';
    this.hostOnline = room.hostOnline;
    this.onsignal = null;
    room.onrelay = (from, payload) => {
      if (from !== 'host') return;
      if (payload && typeof payload.t === 'string' && payload.t.startsWith('rtc.')) { this.onsignal && this.onsignal(payload); return; }
      this.onmessage && this.onmessage(payload);
    };
    room.onpeers = v => {
      const was = this.hostOnline;
      this.hostOnline = v.hostOnline;
      // the host (re)appeared: let the session redo its handshake
      if (!was && v.hostOnline && this.onstatus) this.onstatus('open');
    };
    room.onclose = () => { this.onstatus && this.onstatus('closed'); };
  }

  send(msg) { return this.hostOnline ? this.room.sendRelay('host', msg) : false; }
  close() { this.room.close(); }
}

/**
 * Host side: one Transport per peer, created lazily from Room-authenticated peer ids.
 * With `rtc` (an object exposing RTCPeerConnection) every peer also gets a background WebRTC
 * upgrade; without it, peers use the relay only.
 */
export class RelayHostHub {
  constructor(room, host, { rtc = null, iceServers = [], identity = room.identity, connectTimeoutMs = 8000, backoffMs, maxAttempts } = {}) {
    this.room = room; this.host = host;
    this.opts = { rtc, iceServers, identity, connectTimeoutMs, backoffMs, maxAttempts };
    this.bases = new Map();       // peerId -> base relay transport
    this.transports = new Map();  // peerId -> transport handed to the HostSession
    this.known = new Map(room.peers.map(p => [p.peerId, p]));
    room.onpeers = v => this._onPeers(v);
    room.onrelay = (from, payload) => this._onRelay(from, payload);
    room.onclose = () => this._closeAll();
  }

  _onPeers(v) {
    this.known = new Map(v.peers.map(p => [p.peerId, p]));
    for (const [id, base] of [...this.bases]) {
      if (!this.known.has(id)) { this.bases.delete(id); this.transports.delete(id); base.onstatus && base.onstatus('closed'); }
    }
  }

  _onRelay(from, payload) {
    let base = this.bases.get(from);
    const isSignal = payload && typeof payload.t === 'string' && payload.t.startsWith('rtc.');
    if (!base) {
      if (isSignal) return; // signalling only makes sense for a peer that already said hello
      const info = this.known.get(from);
      if (!info) return; // not an authenticated peer of this room
      base = this._make(from, info);
      this.bases.set(from, base);
      let t = base;
      if (this.opts.rtc) {
        t = new FallbackPeerTransport({
          relay: base, identity: this.opts.identity, peerPubKey: info.pubKey, rtc: this.opts.rtc,
          iceServers: this.opts.iceServers, connectTimeoutMs: this.opts.connectTimeoutMs,
          backoffMs: this.opts.backoffMs, maxAttempts: this.opts.maxAttempts,
        });
      }
      this.transports.set(from, t);
      this.host.addPeer(t);
      if (t.start) t.start();
    }
    if (isSignal) { base.onsignal && base.onsignal(payload); return; }
    base.onmessage && base.onmessage(payload);
  }

  _make(peerId, info) {
    const room = this.room;
    return {
      kind: 'relay', peerId, peerPubKey: info.pubKey,
      onmessage: null, onstatus: null, onsignal: null,
      send: msg => room.sendRelay(peerId, msg),
      close: () => { this.bases.delete(peerId); this.transports.delete(peerId); },
    };
  }

  _closeAll() {
    for (const base of this.bases.values()) base.onstatus && base.onstatus('closed');
    this.bases.clear(); this.transports.clear();
  }

  /** peerId -> 'relay' | 'webrtc' (for UI and tests) */
  paths() { return new Map([...this.transports].map(([id, t]) => [id, t.path || 'relay'])); }
}

/** Browser helper: open a WebSocket and resolve once it is open. */
export function openSocket(url, WS = globalThis.WebSocket) {
  return new Promise((resolve, reject) => {
    const ws = new WS(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('Could not reach the room server.'));
  });
}

export async function joinRoom({ url, identity, name, socket }) {
  const sock = socket || await openSocket(url);
  const room = new RoomClient({ socket: sock, identity, name });
  await room.ready;
  return room;
}

/** Fetches ICE servers from the Worker (STUN, plus TURN credentials once you wire them in). */
export async function fetchIceServers(url, fetchImpl = globalThis.fetch) {
  try {
    const r = await fetchImpl(url);
    const j = await r.json();
    return Array.isArray(j.iceServers) ? j.iceServers : [];
  } catch { return []; }
}
