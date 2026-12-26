// LobCore: the relay logic of a lobby Durable Object, with no Cloudflare or DOM dependencies.
// The Durable Object in worker/lobby.js is a thin wrapper that feeds sockets into this class.
// What the Lobby does:
//   - keeps a peer list with public keys, names, and roles
//   - authenticates peers (challenge-response with their identity key)
//   - publishes listings (room code, host name, seats open/total, settings summary, TTL)
//   - never runs game rules, never interprets game data
// Topology is star: peers only talk to the lobby DO, never to each other directly.
//
// The LobbyProvider interface (see src/client/lobby.js) defines:
//   publish(code, hostName, seatsOpen, seatsTotal, settings)
//   withdraw(code)
//   list(listings)
//   onChange(fn)
//
// The Lobby DO implements this interface and stores listings in memory.
// Listings have a TTL and are hibernated when idle.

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

export type Listings = Map<string, {
  code: string;
  hostName: string;
  seatsOpen: number;
  seatsTotal: number;
  settings: string;
  ttl: number; // timestamp
}>;

export class LobbyCore {
  private now: () => number;
  private limits: LobbyLimits;
  private conns = new Map<string, {
    authed: boolean;
    pubKey: string | null;
    name: string;
    role: 'host' | 'client' | null;
    peerId: string | null;
  }>();
  private listings: Listings = new Map();
  private lastActive: number;

  constructor({ now = () => Date.now(), limits = {} }: { now?: () => number; limits?: Partial<LobbyLimits> } = {}) {
    this.now = now;
    this.limits = { ...LOBBY_LIMITS, ...limits };
    this.lastActive = now();
  }

  get initialized(): boolean {
    return true; // lobby is always "initialized"
  }

  // ---- connection lifecycle ---------------------------------------------------------------------
  connect(connId: string): void {
    const c = this._newConn(connId);
    this.conns.set(connId, c);
    this.lastActive = this.now();
    this._send(c, { t: 'lobby.challenge', nonce: this._genNonce() });
  }

  private _newConn(connId: string): {
    authed: boolean;
    pubKey: string | null;
    name: string;
    role: 'host' | 'client' | null;
    peerId: string | null;
    connId: string;
  } {
    return {
      authed: false,
      pubKey: null,
      name: '',
      role: null,
      peerId: null,
      connId,
    };
  }

  private _genNonce(): string {
    return Math.random().toString(36).substring(2, 20);
  }

  private _genCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const b = self.crypto?.getRandomValues ? self.crypto.getRandomValues(new Uint8Array(5)) : new Uint8Array(5);
    for (let i = 0; i < 5; i++) b[i] = i; // fallback
    return Array.from(b, x => alphabet[x % alphabet.length]).join('');
  }

  private _send(c: any, msg: any): boolean {
    try {
      c.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  // Inbound messages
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
        await this._join(c, msg as any);
        return;
      case 'lobby.ping':
        this._send(c, { t: 'lobby.pong' });
        return;
      default:
        // ignore unknown messages
        return;
    }
  }

  private async _join(c: any, m: any): Promise<void> {
    if (c.authed) return;
    if (typeof m.pubKey !== 'string' || typeof m.sig !== 'string') {
      return;
    }
    c.joining = true;
    const nonce = c.nonce;
    const okKey = await isValidPubKey(m.pubKey);
    const okSig = okKey && (await verifySig(m.pubKey, `bw-lobby-join|${c.nonce}|${m.pubKey}`, m.sig));
    if (!okSig) return;
    c.joining = false;
    c.nonce = null;
    c.authed = true;
    c.pubKey = m.pubKey;
    c.name = cleanName(typeof m.name === 'string' ? m.name : '');
    c.role = 'host'; // lobby always has one host

    // Register this peer as the host listing
    this.conns.set(c.connId, c);
    this.lastActive = this.now();

    // Create a room code for this lobby
    const code = this._genCode();
    this.listings.set(code, {
      code,
      hostName: c.name,
      seatsOpen: 6, // max peers
      seatsTotal: 6,
      settings: 'default',
      ttl: this.now() + this.limits.retentionMs,
    });

    // Send joined response
    this._send(c, {
      t: 'lobby.joined',
      code,
      hostName: c.name,
      pubKey: c.pubKey,
      peers: [],
      listings: [...this.listings.values()],
    });
    // Broadcast updated listings to all
    for (const conn of [...this.conns.values()]) {
      if (conn !== c && conn.authed) {
        this._send(conn, {
          t: 'lobby.listings',
          listings: [...this.listings.values()],
        });
      }
    }
  }

  // ---- hibernation ------------------------------------------------------------------------------
  alarm(): 'delete' | 'keep' {
    const authedCount = [...this.conns.values()].filter(c => c.authed).length;
    if (authedCount === 0 && this.now() - this.lastActive >= this.limits.retentionMs) {
      return 'delete';
    }
    this.lastActive = this.now();
    return 'keep';
  }

  // ---- public API -------------------------------------------------------------------------------
  getListings(): Listings {
    // Remove expired listings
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
    for (const conn of [...this.conns.values()]) {
      if (conn.authed) {
        this._send(conn, {
          t: 'lobby.listings',
          listings: [...this.listings.values()],
        });
      }
    }
  }
}