// Transport contract + an in-memory loopback used for tests and local development.
//
// A Transport is any object with:
//   send(msg) -> boolean     JSON-serialisable message; false when the link is down
//   onmessage = (msg) => {}
//   onstatus  = (status) => {}   'open' | 'closed'
//   close()
// WebRtcTransport, RelayTransport and FallbackTransport (Milestone 2, steps 3-4) implement the same shape.

import { rnd } from '../../shared/rng.js';

export type LinkDir = 'ab' | 'ba';
export type TamperFn = ((msg: any) => any) | null;

export interface LoopbackLink {
  down: boolean;
  drop: number;
  rng: { s: number };
  inFlight: number;
  stats: { sent: number; dropped: number };
  tamper: { ab: TamperFn; ba: TamperFn };
}

export class Endpoint {
  link: LoopbackLink;
  dir: LinkDir;
  peer: Endpoint | null;
  closed: boolean;
  onmessage: ((msg: any) => void) | null;
  onstatus: ((status: 'open' | 'closed') => void) | null;

  constructor(link: LoopbackLink, dir: LinkDir) {
    this.link = link;
    this.dir = dir;
    this.peer = null;
    this.closed = false;
    this.onmessage = null;
    this.onstatus = null;
  }

  send(msg: any): boolean {
    const link = this.link;
    if (this.closed || link.down) return false;
    link.stats.sent++;
    if (link.drop > 0 && rnd(link.rng) < link.drop) {
      link.stats.dropped++;
      return true;
    }
    let copy = JSON.parse(JSON.stringify(msg));
    const tamper = link.tamper[this.dir];
    if (tamper) copy = tamper(copy) ?? copy;
    link.inFlight++;
    queueMicrotask(() => {
      link.inFlight--;
      if (this.peer && !this.peer.closed && !link.down) {
        this.peer.onmessage && this.peer.onmessage(copy);
      }
    });
    return true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.onstatus && this.onstatus('closed');
    if (this.peer && !this.peer.closed) {
      this.peer.closed = true;
      this.peer.onstatus && this.peer.onstatus('closed');
    }
  }
}

/**
 * Creates two connected endpoints. `a` is conventionally the host end, `b` the client end.
 * link.down = true silently drops everything; link.drop = probability of losing a message;
 * link.tamper.ab / link.tamper.ba = functions that may modify a message in flight.
 */
export function createLoopbackPair({
  seed = 1,
  drop = 0,
}: {
  seed?: number;
  drop?: number;
} = {}): { a: Endpoint; b: Endpoint; link: LoopbackLink } {
  const link: LoopbackLink = {
    down: false,
    drop,
    rng: { s: seed },
    inFlight: 0,
    stats: { sent: 0, dropped: 0 },
    tamper: { ab: null, ba: null },
  };
  const a = new Endpoint(link, 'ab');
  const b = new Endpoint(link, 'ba');
  a.peer = b;
  b.peer = a;
  return { a, b, link };
}
