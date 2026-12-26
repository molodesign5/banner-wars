// Relay transport: game messages travel through the Room Durable Object over a WebSocket.
// The host stays the authority; the Room only forwards opaque payloads (see src/shared/room-core.js).
//
//   RoomClient          one authenticated WebSocket to a Room (challenge-response with the identity key)
//   RelayClientTransport  Transport a RemoteSession uses to talk to the host through the Room
//   RelayHostHub        gives a HostSession one Transport per connected peer
//
// `socket` is any WebSocket-like object: send(string), onmessage({data}), onclose(), close().

import { joinPayload } from '../../shared/room-core.ts';
import { FallbackPeerTransport } from './fallback.ts';

export interface Identity {
  pubKey: string;
  sign: (payload: any) => Promise<string>;
}

export interface SocketLike {
  send: (data: string) => void;
  onmessage: ((ev: { data: any }) => void) | null;
  onclose: (() => void) | null;
  onerror?: ((ev: any) => void) | null;
  onopen?: (() => void) | null;
  close: () => void;
}

export interface RoomPeer {
  peerId: string;
  pubKey: string;
  name?: string;
}

export interface PeersEvent {
  hostOnline: boolean;
  hostPubKey?: string | null;
  peers: RoomPeer[];
  initial?: boolean;
}

export interface BaseRelayTransport {
  kind: string;
  peerId: string;
  peerPubKey: string;
  path?: string;
  onmessage: ((msg: any) => void) | null;
  onstatus: ((status: string) => void) | null;
  onsignal: ((payload: any) => void) | null;
  send: (msg: any) => boolean;
  close: () => void;
  start?: () => void;
}

export interface RoomClientOptions {
  socket: SocketLike;
  identity: Identity;
  name?: string;
}

export interface RelayHostHubOptions {
  rtc?: any;
  iceServers?: RTCIceServer[];
  identity?: Identity;
  connectTimeoutMs?: number;
  backoffMs?: number[];
  maxAttempts?: number;
}

export class RoomClient {
  socket: SocketLike;
  identity: Identity;
  name: string;
  peerId: string | null;
  role: string | null;
  code: string | null;
  hostOnline: boolean;
  hostPubKey: string | null;
  peers: RoomPeer[];
  closed: boolean;
  onrelay: ((from: string, payload: any) => void) | null;
  onpeers: ((ev: PeersEvent) => void) | null;
  onclose: (() => void) | null;
  onerror: ((error: string) => void) | null;
  onundeliverable: ((to: string) => void) | null;
  busy: number;
  _chain: Promise<void>;
  _ready: { res: (value: RoomClient) => void; rej: (reason?: any) => void };
  ready: Promise<RoomClient>;

  constructor({ socket, identity, name = '' }: RoomClientOptions) {
    this.socket = socket;
    this.identity = identity;
    this.name = name;
    this.peerId = null;
    this.role = null;
    this.code = null;
    this.hostOnline = false;
    this.hostPubKey = null;
    this.peers = [];
    this.closed = false;
    this.onrelay = null;
    this.onpeers = null;
    this.onclose = null;
    this.onerror = null;
    this.onundeliverable = null;
    this.busy = 0;
    this._chain = Promise.resolve();
    this._ready = { res: () => {}, rej: () => {} };
    this.ready = new Promise<RoomClient>((res, rej) => {
      this._ready = { res, rej };
    });
    this.ready.catch(() => {}); // avoid unhandled rejection noise when nobody awaits
    socket.onmessage = ev => this._enqueue(ev.data);
    socket.onclose = () => {
      this.closed = true;
      // run after any messages still being processed, so a final error message is not lost
      this.busy++;
      this._chain = this._chain
        .then(() => {
          this._ready.rej(new Error('Connection closed before joining.'));
          this.onclose && this.onclose();
        })
        .catch(() => {})
        .finally(() => { this.busy--; });
    };
  }

  _enqueue(raw: any): void {
    this.busy++;
    this._chain = this._chain
      .then(() => this._handle(raw))
      .catch(() => {})
      .finally(() => { this.busy--; });
  }

  async _handle(raw: any): Promise<void> {
    let m: any;
    try { m = JSON.parse(raw); } catch { return; }
    switch (m.t) {
      case 'room.challenge': {
        const sig = await this.identity.sign(joinPayload(m.code, m.nonce));
        this.socket.send(JSON.stringify({ t: 'room.join', pubKey: this.identity.pubKey, name: this.name, sig }));
        break;
      }
      case 'room.joined':
        this.peerId = m.peerId;
        this.role = m.role;
        this.code = m.code;
        this.hostOnline = m.hostOnline;
        this.hostPubKey = m.hostPubKey;
        this.peers = m.peers;
        this._ready.res(this);
        this.onpeers && this.onpeers({ hostOnline: m.hostOnline, hostPubKey: m.hostPubKey, peers: m.peers, initial: true });
        break;
      case 'room.peers':
        this.hostOnline = m.hostOnline;
        this.peers = m.peers;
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
      default:
        break;
    }
  }

  sendRelay(to: string, payload: any): boolean {
    if (this.closed) return false;
    try {
      this.socket.send(JSON.stringify({ t: 'relay', to, payload }));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.closed = true;
    try { this.socket.close(); } catch { /* already closed */ }
  }
}

/** Client -> host path. Pass it to RemoteSession.attach(). */
export class RelayClientTransport {
  room: RoomClient;
  onmessage: ((msg: any) => void) | null;
  onstatus: ((status: string) => void) | null;
  kind: string;
  hostOnline: boolean;
  onsignal: ((payload: any) => void) | null;

  constructor(room: RoomClient) {
    this.room = room;
    this.onmessage = null;
    this.onstatus = null;
    this.kind = 'relay';
    this.hostOnline = room.hostOnline;
    this.onsignal = null;
    room.onrelay = (from, payload) => {
      if (from !== 'host') return;
      if (payload && typeof payload.t === 'string' && payload.t.startsWith('rtc.')) {
        this.onsignal && this.onsignal(payload);
        return;
      }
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

  send(msg: any): boolean {
    return this.hostOnline ? this.room.sendRelay('host', msg) : false;
  }

  close(): void {
    this.room.close();
  }
}

/**
 * Host side: one Transport per peer, created lazily from Room-authenticated peer ids.
 * With `rtc` (an object exposing RTCPeerConnection) every peer also gets a background WebRTC
 * upgrade; without it, peers use the relay only.
 */
export class RelayHostHub {
  room: RoomClient;
  host: { addPeer: (transport: any) => any };
  opts: {
    rtc: any;
    iceServers: RTCIceServer[];
    identity: Identity;
    connectTimeoutMs: number;
    backoffMs?: number[];
    maxAttempts?: number;
  };
  bases: Map<string, BaseRelayTransport>;
  transports: Map<string, BaseRelayTransport | FallbackPeerTransport>;
  known: Map<string, RoomPeer>;

  constructor(
    room: RoomClient,
    host: { addPeer: (transport: any) => any },
    {
      rtc = null,
      iceServers = [],
      identity = room.identity,
      connectTimeoutMs = 8000,
      backoffMs,
      maxAttempts,
    }: RelayHostHubOptions = {},
  ) {
    this.room = room;
    this.host = host;
    this.opts = { rtc, iceServers, identity, connectTimeoutMs, backoffMs, maxAttempts };
    this.bases = new Map();       // peerId -> base relay transport
    this.transports = new Map();  // peerId -> transport handed to the HostSession
    this.known = new Map(room.peers.map(p => [p.peerId, p]));
    room.onpeers = v => this._onPeers(v);
    room.onrelay = (from, payload) => this._onRelay(from, payload);
    room.onclose = () => this._closeAll();
  }

  _onPeers(v: PeersEvent): void {
    this.known = new Map(v.peers.map(p => [p.peerId, p]));
    for (const [id, base] of [...this.bases]) {
      if (!this.known.has(id)) {
        this.bases.delete(id);
        this.transports.delete(id);
        base.onstatus && base.onstatus('closed');
      }
    }
  }

  _onRelay(from: string, payload: any): void {
    let base = this.bases.get(from);
    const isSignal = payload && typeof payload.t === 'string' && payload.t.startsWith('rtc.');
    if (!base) {
      if (isSignal) return; // signalling only makes sense for a peer that already said hello
      const info = this.known.get(from);
      if (!info) return; // not an authenticated peer of this room
      base = this._make(from, info);
      this.bases.set(from, base);
      let t: BaseRelayTransport | FallbackPeerTransport = base;
      if (this.opts.rtc) {
        t = new FallbackPeerTransport({
          relay: base,
          identity: this.opts.identity,
          peerPubKey: info.pubKey,
          rtc: this.opts.rtc,
          iceServers: this.opts.iceServers,
          connectTimeoutMs: this.opts.connectTimeoutMs,
          backoffMs: this.opts.backoffMs,
          maxAttempts: this.opts.maxAttempts,
        });
      }
      this.transports.set(from, t);
      this.host.addPeer(t);
      if ('start' in t && typeof t.start === 'function') t.start();
    }
    if (isSignal) {
      base.onsignal && base.onsignal(payload);
      return;
    }
    base.onmessage && base.onmessage(payload);
  }

  _make(peerId: string, info: RoomPeer): BaseRelayTransport {
    const room = this.room;
    return {
      kind: 'relay',
      peerId,
      peerPubKey: info.pubKey,
      onmessage: null,
      onstatus: null,
      onsignal: null,
      send: msg => room.sendRelay(peerId, msg),
      close: () => {
        this.bases.delete(peerId);
        this.transports.delete(peerId);
      },
    };
  }

  _closeAll(): void {
    for (const base of this.bases.values()) base.onstatus && base.onstatus('closed');
    this.bases.clear();
    this.transports.clear();
  }

  /** peerId -> 'relay' | 'webrtc' (for UI and tests) */
  paths(): Map<string, string> {
    return new Map([...this.transports].map(([id, t]) => [id, t.path || 'relay']));
  }
}

/** Browser helper: open a WebSocket and resolve once it is open. */
export function openSocket(url: string, WS: new (url: string) => any = globalThis.WebSocket): Promise<SocketLike> {
  return new Promise((resolve, reject) => {
    const ws = new WS(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('Could not reach the room server.'));
  });
}

export async function joinRoom({
  url = '',
  identity,
  name,
  socket,
}: {
  url?: string;
  identity: Identity;
  name?: string;
  socket?: SocketLike;
}): Promise<RoomClient> {
  const sock = socket || await openSocket(url);
  const room = new RoomClient({ socket: sock, identity, name });
  await room.ready;
  return room;
}

/** Fetches ICE servers from the Worker (STUN, plus TURN credentials once you wire them in). */
export async function fetchIceServers(
  url: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<RTCIceServer[]> {
  try {
    const r = await fetchImpl(url);
    const j = await r.json();
    return Array.isArray(j.iceServers) ? j.iceServers : [];
  } catch {
    return [];
  }
}
