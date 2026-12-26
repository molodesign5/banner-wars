// LobbyCore: the relay logic of a lobby Durable Object, with no Cloudflare or DOM dependencies.
// The Durable Object in worker/lobby.js is a thin wrapper that feeds sockets into this class.
// RemoteLobbyProvider: browser-side LobbyProvider talking to the Cloudflare Worker over HTTP + WS.

import { verifySig, isValidPubKey } from '../shared/crypto.ts';
import { cleanName } from '../shared/protocol.ts';

export interface LobbyLimits {
  maxMessage: number;
  maxPayload: number;
  maxPeers: number;
  bucketCap: number;
  refillPerSec: number;
  strikesToClose: number;
  retentionMs: number;
}

export const LOBBY_LIMITS: LobbyLimits = {
  maxMessage: 30000,
  maxPayload: 16000,
  maxPeers: 6,
  bucketCap: 100,
  refillPerSec: 50,
  strikesToClose: 10,
  retentionMs: 30 * 60 * 1000, // 30 min
};

export type PeerInfo = {
  peerId: string;
  pubKey: string;
  name: string;
  role: 'host' | 'client';
};

export interface LobbyListing {
  code: string;
  hostName: string;
  seatsOpen: number;
  seatsTotal: number;
  settings: string;
  ttl: number;
}

export type Listings = Map<string, LobbyListing>;

export interface LobbyProvider {
  publish(
    code: string,
    hostName: string,
    seatsOpen: number,
    seatsTotal: number,
    settings: string
  ): void | Promise<string>;
  withdraw(code: string): void | Promise<void>;
  list(): LobbyListing[];
  selectRoom(code: string): LobbyListing | null;
  onChange(fn: (listings: LobbyListing[]) => void): () => void;
}

export interface RemoteLobbyOptions {
  baseUrl: string;
  pubKey?: string;
  wsCode?: string;
}

export class RemoteLobbyProvider implements LobbyProvider {
  private baseUrl: string;
  private pubKey: string;
  private wsCode: string;
  private listings: LobbyListing[] = [];
  private changeListeners = new Set<(listings: LobbyListing[]) => void>();
  private ws: WebSocket | null = null;
  selectedRoom: LobbyListing | null = null;

  constructor({ baseUrl, pubKey = '', wsCode = 'LOBBY' }: RemoteLobbyOptions) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.pubKey = pubKey;
    this.wsCode = wsCode.toUpperCase();
  }

  setPubKey(pubKey: string): void {
    this.pubKey = pubKey.trim();
  }

  async connect(): Promise<LobbyListing[]> {
    const res = await fetch(`${this.baseUrl}/api/lobbies`);
    if (res.ok) {
      const data = (await res.json()) as { listings?: LobbyListing[] };
      this._apply(Array.isArray(data.listings) ? data.listings : []);
    }
    this._openSocket();
    return this.listings;
  }

  disconnect(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private _openSocket(): void {
    this.disconnect();
    const wsBase = this.baseUrl.replace(/^http/i, 'ws');
    const ws = new WebSocket(`${wsBase}/ws/lobby/${this.wsCode}`);
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: { t?: string; listings?: LobbyListing[] };
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.t === 'lobby.listings' && Array.isArray(msg.listings)) {
        this._apply(msg.listings);
      }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
    };
  }

  private _apply(next: LobbyListing[]): void {
    this.listings = next;
    for (const fn of this.changeListeners) fn(this.listings);
  }

  async publish(
    code: string,
    hostName: string,
    seatsOpen: number,
    seatsTotal: number,
    settings: string
  ): Promise<string> {
    const cleanCode = code.trim().toUpperCase();
    const res = await fetch(`${this.baseUrl}/api/lobbies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: cleanCode,
        pubKey: this.pubKey,
        hostName: cleanName(hostName) || 'Host',
        seatsOpen,
        maxPeers: seatsTotal,
        settings,
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Failed to publish room (${res.status})`);
    }
    const data = (await res.json()) as { code?: string };
    return data.code || cleanCode;
  }

  async withdraw(code: string): Promise<void> {
    const cleanCode = code.trim().toUpperCase();
    await fetch(`${this.baseUrl}/api/lobbies/${encodeURIComponent(cleanCode)}`, {
      method: 'DELETE',
    });
  }

  list(): LobbyListing[] {
    return this.listings;
  }

  selectRoom(code: string): LobbyListing | null {
    const cleanCode = code.trim().toUpperCase();
    const found = this.listings.find(l => l.code === cleanCode) ?? null;
    this.selectedRoom = found;
    return found;
  }

  onChange(fn: (listings: LobbyListing[]) => void): () => void {
    this.changeListeners.add(fn);
    return () => {
      this.changeListeners.delete(fn);
    };
  }
}

interface LobbyConn {
  authed: boolean;
  joining: boolean;
  nonce: string | null;
  pubKey: string | null;
  name: string;
  role: 'host' | 'client' | null;
  peerId: string | null;
  connId: string;
  send?: (data: string) => void;
}

export class LobbyCore implements LobbyProvider {
  private now: () => number;
  private limits: LobbyLimits;
  private conns = new Map<string, LobbyConn>();
  private listings: Listings = new Map();
  private changeListeners = new Set<(listings: LobbyListing[]) => void>();
  private lastActive: number;
  selectedRoom: LobbyListing | null = null;

  constructor({
    now = () => Date.now(),
    limits = {},
  }: { now?: () => number; limits?: Partial<LobbyLimits> } = {}) {
    this.now = now;
    this.limits = { ...LOBBY_LIMITS, ...limits };
    this.lastActive = now();
  }

  get initialized(): boolean {
    return true;
  }

  connect(connId: string, send?: (data: string) => void): void {
    const c = this._newConn(connId, send);
    this.conns.set(connId, c);
    this.lastActive = this.now();
    this._send(c, { t: 'lobby.challenge', nonce: c.nonce });
  }

  private _newConn(connId: string, send?: (data: string) => void): LobbyConn {
    return {
      authed: false,
      joining: false,
      nonce: this._genNonce(),
      pubKey: null,
      name: '',
      role: null,
      peerId: null,
      connId,
      send,
    };
  }

  private _genNonce(): string {
    return Math.random().toString(36).substring(2, 20);
  }

  private _genCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const b = new Uint8Array(5);
    if (globalThis.crypto?.getRandomValues) {
      globalThis.crypto.getRandomValues(b);
    } else {
      for (let i = 0; i < 5; i++) b[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(b, x => alphabet[x % alphabet.length]).join('');
  }

  private _send(c: LobbyConn, msg: unknown): boolean {
    if (!c.send) return false;
    try {
      c.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  async message(connId: string, raw: unknown): Promise<void> {
    const c = this.conns.get(connId);
    if (!c) return;
    this.lastActive = this.now();
    if (typeof raw !== 'string' || raw.length > this.limits.maxMessage) {
      return;
    }
    let m: unknown;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') {
      return;
    }
    const msg = m as { t: string };
    switch (msg.t) {
      case 'lobby.join':
        await this._join(c, msg as Record<string, unknown>);
        return;
      case 'lobby.ping':
        this._send(c, { t: 'lobby.pong' });
        return;
      default:
        return;
    }
  }

  private async _join(c: LobbyConn, m: Record<string, unknown>): Promise<void> {
    if (c.authed || !c.nonce) return;
    if (typeof m.pubKey !== 'string' || typeof m.sig !== 'string') {
      return;
    }
    c.joining = true;
    const nonce = c.nonce;
    const okKey = await isValidPubKey(m.pubKey);
    const okSig = okKey && (await verifySig(m.pubKey, `bw-lobby-join|${nonce}|${m.pubKey}`, m.sig));
    if (!okSig) {
      c.joining = false;
      return;
    }
    c.joining = false;
    c.nonce = null;
    c.authed = true;
    c.pubKey = m.pubKey;
    c.name = cleanName(typeof m.name === 'string' ? m.name : '');
    c.role = 'host';

    this.conns.set(c.connId, c);
    this.lastActive = this.now();

    const code = this._genCode();
    this.listings.set(code, {
      code,
      hostName: c.name,
      seatsOpen: 6,
      seatsTotal: 6,
      settings: 'default',
      ttl: this.now() + this.limits.retentionMs,
    });

    const snapshot = this.list();
    this._send(c, {
      t: 'lobby.joined',
      code,
      hostName: c.name,
      pubKey: c.pubKey,
      peers: [],
      listings: snapshot,
    });
    for (const fn of this.changeListeners) fn(snapshot);
    for (const conn of [...this.conns.values()]) {
      if (conn !== c && conn.authed) {
        this._send(conn, {
          t: 'lobby.listings',
          listings: snapshot,
        });
      }
    }
  }

  alarm(): 'delete' | 'keep' {
    const authedCount = [...this.conns.values()].filter(c => c.authed).length;
    if (authedCount === 0 && this.now() - this.lastActive >= this.limits.retentionMs) {
      return 'delete';
    }
    this.lastActive = this.now();
    return 'keep';
  }

  publish(
    code: string,
    hostName: string,
    seatsOpen: number,
    seatsTotal: number,
    settings: string
  ): void {
    const cleanCode = code.trim().toUpperCase() || this._genCode();
    this.listings.set(cleanCode, {
      code: cleanCode,
      hostName: cleanName(hostName) || 'Host',
      seatsOpen,
      seatsTotal,
      settings,
      ttl: this.now() + this.limits.retentionMs,
    });
    this._emitListings();
  }

  withdraw(code: string): void {
    if (this.listings.delete(code.trim().toUpperCase())) {
      this._emitListings();
    }
  }

  list(): LobbyListing[] {
    return [...this.getListings().values()];
  }

  selectRoom(code: string): LobbyListing | null {
    const cleanCode = code.trim().toUpperCase();
    const listing = this.getListings().get(cleanCode) ?? null;
    this.selectedRoom = listing;
    this.lastActive = this.now();
    return listing;
  }

  onChange(fn: (listings: LobbyListing[]) => void): () => void {
    this.changeListeners.add(fn);
    return () => {
      this.changeListeners.delete(fn);
    };
  }

  getListings(): Listings {
    const now = this.now();
    for (const [code, listing] of this.listings) {
      if (listing.ttl < now) {
        this.listings.delete(code);
      }
    }
    return this.listings;
  }

  refreshListings(): void {
    this.lastActive = this.now();
    const snapshot = this.list();
    for (const conn of [...this.conns.values()]) {
      if (conn.authed) {
        this._send(conn, {
          t: 'lobby.listings',
          listings: snapshot,
        });
      }
    }
  }

  private _emitListings(): void {
    const snapshot = this.list();
    for (const fn of this.changeListeners) fn(snapshot);
    this.refreshListings();
  }
}
