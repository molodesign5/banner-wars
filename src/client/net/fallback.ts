// Path selection: the relay is always available and carries traffic immediately; a WebRTC data
// channel is negotiated in the background and takes over when it opens. If it drops, traffic
// moves back to the relay without a handshake (both paths stay valid for the same session, and
// the protocol is idempotent, so a message sent on either path is safe).
//
//   FallbackClientTransport   client side (answerer)
//   FallbackPeerTransport     host side, one per client (offerer, owns retries with backoff)
//
// Both implement the Transport contract (send, onmessage, onstatus, close) plus:
//   path      'relay' | 'webrtc'
//   onpath    (path) => void

import { SignalSession, newSid } from './signal.ts';
import { WebRtcLink } from './webrtc.ts';

export type TransportPath = 'relay' | 'webrtc';

export interface Identity {
  pubKey: string;
  sign: (payload: any) => Promise<string>;
}

export interface RelayTransportLike {
  peerId?: string;
  hostOnline?: boolean;
  onmessage: ((msg: any) => void) | null;
  onsignal: ((payload: any) => void) | null;
  onstatus: ((status: string) => void) | null;
  send: (msg: any) => boolean;
  close?: () => void;
}

export interface FallbackClientOptions {
  relay: RelayTransportLike;
  identity: Identity;
  hostPubKey: string;
  rtc: any;
  iceServers?: RTCIceServer[];
  connectTimeoutMs?: number;
}

export interface FallbackPeerOptions {
  relay: RelayTransportLike;
  identity: Identity;
  peerPubKey: string;
  rtc: any;
  iceServers?: RTCIceServer[];
  connectTimeoutMs?: number;
  backoffMs?: number[];
  maxAttempts?: number;
  minWantGapMs?: number;
}

const DEFAULT_BACKOFF = [2000, 6000, 15000, 30000, 60000];

class PathBase {
  path: TransportPath;
  onpath: ((path: TransportPath) => void) | null;
  onmessage: ((msg: any) => void) | null;
  onstatus: ((status: string) => void) | null;
  kind: string;

  constructor() {
    this.path = 'relay';
    this.onpath = null;
    this.onmessage = null;
    this.onstatus = null;
    this.kind = 'fallback';
  }

  _setPath(p: TransportPath): void {
    if (this.path === p) return;
    this.path = p;
    this.onpath && this.onpath(p);
  }
}

export class FallbackClientTransport extends PathBase {
  relay: RelayTransportLike;
  identity: Identity;
  hostPubKey: string;
  rtc: any;
  iceServers: RTCIceServer[];
  connectTimeoutMs: number;
  link: WebRtcLink | null;
  session: SignalSession | null;
  sid: string | null;

  constructor({
    relay,
    identity,
    hostPubKey,
    rtc,
    iceServers = [],
    connectTimeoutMs = 8000,
  }: FallbackClientOptions) {
    super();
    this.relay = relay;
    this.identity = identity;
    this.hostPubKey = hostPubKey;
    this.rtc = rtc;
    this.iceServers = iceServers;
    this.connectTimeoutMs = connectTimeoutMs;
    this.link = null;
    this.session = null;
    this.sid = null;
    relay.onmessage = m => this.onmessage && this.onmessage(m);
    relay.onsignal = p => this._onSignal(p);
    relay.onstatus = s => {
      if (s === 'open') this._drop(); // the host came back: any old direct link belonged to its previous session
      if (s === 'closed') this._drop();
      this.onstatus && this.onstatus(s);
    };
  }

  get hostOnline(): boolean {
    return Boolean(this.relay.hostOnline);
  }

  send(msg: any): boolean {
    if (this.path === 'webrtc' && this.link && this.link.send(msg)) return true;
    return this.relay.send(msg);
  }

  close(): void {
    this._drop();
    this.relay.close && this.relay.close();
  }

  _drop(): void {
    const link = this.link;
    this.link = null;
    this.session = null;
    this.sid = null;
    if (link) {
      link.onclose = null;
      link.close();
    }
    this._setPath('relay');
  }

  _onSignal(p: any): void {
    if (!this.rtc || !p || typeof p.sid !== 'string') return;
    if (p.t === 'rtc.key' && p.sid !== this.sid) {
      if (this.link && this.path === 'webrtc') return; // already connected; ignore stray offers
      this._drop();
      this._begin(p.sid);
    }
    if (this.session && p.sid === this.sid) this.session.handle(p);
  }

  _begin(sid: string): void {
    this.sid = sid;
    const session = new SignalSession({
      sid,
      role: 'client',
      identity: this.identity,
      peerPubKey: this.hostPubKey,
      send: p => this.relay.send(p),
    });
    const link = new WebRtcLink({
      role: 'client',
      rtc: this.rtc,
      iceServers: this.iceServers,
      connectTimeoutMs: this.connectTimeoutMs,
      signal: (kind, data) => { session.send(kind, data).catch(() => {}); },
    });
    session.onsignal = (kind, data) => { link.handleSignal(kind, data); };
    link.onopen = () => {
      if (this.link === link) this._setPath('webrtc');
    };
    link.onmessage = m => {
      if (this.link === link && this.onmessage) this.onmessage(m);
    };
    link.onclose = () => {
      if (this.link !== link) return;
      this.link = null;
      this.session = null;
      this.sid = null;
      this._setPath('relay');
      this.relay.send({ t: 'rtc.want' }); // ask the host to try again
    };
    this.link = link;
    this.session = session;
    session.ready.catch(() => {
      if (this.link === link) link.close();
    });
  }
}

export class FallbackPeerTransport extends PathBase {
  relay: RelayTransportLike;
  identity: Identity;
  peerPubKey: string;
  peerId?: string;
  rtc: any;
  iceServers: RTCIceServer[];
  connectTimeoutMs: number;
  backoffMs: number[];
  maxAttempts: number;
  minWantGapMs: number;
  attempts: number;
  totalAttempts: number;
  lastAttemptAt: number;
  link: WebRtcLink | null;
  session: SignalSession | null;
  sid: string | null;
  _attemptTimer: ReturnType<typeof setTimeout> | null;
  _retryTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;

  constructor({
    relay,
    identity,
    peerPubKey,
    rtc,
    iceServers = [],
    connectTimeoutMs = 8000,
    backoffMs = DEFAULT_BACKOFF,
    maxAttempts = 5,
    minWantGapMs = 5000,
  }: FallbackPeerOptions) {
    super();
    this.relay = relay;
    this.identity = identity;
    this.peerPubKey = peerPubKey;
    this.peerId = relay.peerId;
    this.rtc = rtc;
    this.iceServers = iceServers;
    this.connectTimeoutMs = connectTimeoutMs;
    this.backoffMs = backoffMs;
    this.maxAttempts = maxAttempts;
    this.minWantGapMs = minWantGapMs;
    this.attempts = 0;
    this.totalAttempts = 0;
    this.lastAttemptAt = 0;
    this.link = null;
    this.session = null;
    this.sid = null;
    this._attemptTimer = null;
    this._retryTimer = null;
    this.closed = false;
    relay.onmessage = m => this.onmessage && this.onmessage(m);
    relay.onsignal = p => this._onSignal(p);
    relay.onstatus = s => {
      if (s === 'closed') this._shutdown();
      this.onstatus && this.onstatus(s);
    };
  }

  /** Begin negotiating a direct link in the background. Safe to call once the peer is known. */
  start(): void {
    if (this.rtc && !this.closed) this._attempt();
  }

  send(msg: any): boolean {
    if (this.path === 'webrtc' && this.link && this.link.send(msg)) return true;
    return this.relay.send(msg);
  }

  close(): void {
    this._shutdown();
    this.relay.close && this.relay.close();
  }

  _shutdown(): void {
    this.closed = true;
    if (this._attemptTimer !== null) clearTimeout(this._attemptTimer);
    if (this._retryTimer !== null) clearTimeout(this._retryTimer);
    this._teardown();
    this._setPath('relay');
  }

  _teardown(): void {
    const link = this.link;
    this.link = null;
    this.session = null;
    this.sid = null;
    if (link) {
      link.onclose = null;
      link.close();
    }
  }

  _onSignal(p: any): void {
    if (!p) return;
    if (p.t === 'rtc.want') {
      this._want();
      return;
    }
    if (this.session && p.sid === this.sid) this.session.handle(p);
  }

  _want(): void {
    if (this.closed || this.link || !this.rtc) return;
    if (Date.now() - this.lastAttemptAt < this.minWantGapMs) return;
    if (this._retryTimer !== null) clearTimeout(this._retryTimer);
    this._attempt();
  }

  async _attempt(): Promise<void> {
    if (this.closed || this.link || !this.rtc) return;
    this.attempts++;
    this.totalAttempts++;
    this.lastAttemptAt = Date.now();
    const sid = newSid();
    this.sid = sid;
    const session = new SignalSession({
      sid,
      role: 'host',
      identity: this.identity,
      peerPubKey: this.peerPubKey,
      send: p => this.relay.send(p),
    });
    const link = new WebRtcLink({
      role: 'host',
      rtc: this.rtc,
      iceServers: this.iceServers,
      connectTimeoutMs: 0,
      signal: (kind, data) => { session.send(kind, data).catch(() => {}); },
    });
    session.onsignal = (kind, data) => { link.handleSignal(kind, data); };
    link.onopen = () => {
      if (this.link !== link) return;
      if (this._attemptTimer !== null) clearTimeout(this._attemptTimer);
      this.attempts = 0;
      this._setPath('webrtc');
    };
    link.onmessage = m => {
      if (this.link === link && this.onmessage) this.onmessage(m);
    };
    link.onclose = () => {
      if (this.link !== link) return;
      this._teardown();
      this._setPath('relay');
      this._scheduleRetry();
    };
    this.link = link;
    this.session = session;
    // one deadline covers the key exchange and the ICE negotiation
    this._attemptTimer = setTimeout(() => {
      if (this.link === link && link.state !== 'open') link.close();
    }, this.connectTimeoutMs);
    try {
      await session.start();
      await session.ready;
      await link.start();
    } catch {
      if (this.link === link) link.close();
    }
  }

  _scheduleRetry(): void {
    if (this.closed || this.attempts >= this.maxAttempts) return;
    const delay = this.backoffMs[Math.min(this.attempts - 1 < 0 ? 0 : this.attempts - 1, this.backoffMs.length - 1)];
    if (this._retryTimer !== null) clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => this._attempt(), delay);
  }
}
