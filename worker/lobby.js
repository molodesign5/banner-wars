// Lobby Durable Object: the public list of open rooms. Listings are soft state: the host
// republishes while waiting, and an entry disappears if it stops. Seats are claimed in the Room.
import { DurableObject } from 'cloudflare:workers';

const TTL_MS = 45000, MAX_LISTINGS = 100;

export class Lobby extends DurableObject {
  async live() {
    const now = Date.now(), out = new Map();
    for (const [key, v] of await this.ctx.storage.list()) {
      if (v.expires < now) await this.ctx.storage.delete(key);
      else out.set(key, v);
    }
    return out;
  }

  async fetch(request) {
    const all = await this.live();
    if (request.method === 'GET') {
      return Response.json({ listings: [...all.values()].map(({ expires, ...v }) => v) });
    }
    const { owner, listing } = await request.json(); // owner is verified by the Worker
    if (request.method === 'DELETE') await this.ctx.storage.delete(owner);
    else if (all.has(owner) || all.size < MAX_LISTINGS) await this.ctx.storage.put(owner, { ...listing, expires: Date.now() + TTL_MS });
    return Response.json({ ok: true });
  }
}
