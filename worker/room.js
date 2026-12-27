// Room Durable Object: a thin Cloudflare wrapper around RoomCore (src/shared/room-core.js).
// Uses the WebSocket Hibernation API, so an idle room costs nothing. Connection state survives
// hibernation through WebSocket attachments; the room's meta is stored in Durable Object storage.
// The Room never runs game rules and never stores game state.

import { DurableObject } from 'cloudflare:workers';
import { RoomCore } from '../src/shared/room-core.js';

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sockets = new Map(); // connId -> WebSocket
    this.core = new RoomCore({
      hooks: {
        saveMeta: meta => { ctx.waitUntil(ctx.storage.put('meta', meta)); },
        persistConn: (connId, att) => {
          const ws = this.sockets.get(connId);
          if (ws) ws.serializeAttachment({ connId, ...att });
        },
        close: (connId, code, reason) => {
          const ws = this.sockets.get(connId);
          this.sockets.delete(connId);
          try { ws && ws.close(code, reason); } catch { /* already closed */ }
        },
        setAlarm: when => { ctx.waitUntil(ctx.storage.setAlarm(when)); },
      },
    });
    ctx.blockConcurrencyWhile(async () => {
      const meta = await ctx.storage.get('meta');
      if (meta) this.core.restoreMeta(meta);
      for (const ws of ctx.getWebSockets()) {
        const att = ws.deserializeAttachment();
        if (!att || !att.connId) continue;
        this.sockets.set(att.connId, ws);
        this.core.restoreConn(att.connId, raw => ws.send(raw), att);
      }
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/init' && request.method === 'POST') {
      const body = await request.json();
      return this.core.init(body) ? new Response('ok') : new Response('exists', { status: 409 });
    }
    if (url.pathname === '/info') { // internal only: the public route forwards /ws/room/... paths
      return this.core.initialized ? Response.json({ hostPubKey: this.core.meta.hostPubKey }) : new Response('No such room.', { status: 404 });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade.', { status: 426 });
    if (!this.core.initialized) return new Response('No such room.', { status: 404 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const connId = crypto.randomUUID();
    this.ctx.acceptWebSocket(server);
    this.sockets.set(connId, server);
    this.core.connect(connId, raw => server.send(raw));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const att = ws.deserializeAttachment();
    if (att && att.connId) await this.core.message(att.connId, message);
  }

  async webSocketClose(ws, code) {
    this._drop(ws);
    try { ws.close(code === 1005 ? 1000 : code, 'closing'); } catch { /* already closed */ }
  }

  async webSocketError(ws) { this._drop(ws); }

  _drop(ws) {
    const att = ws.deserializeAttachment();
    if (att && att.connId) { this.sockets.delete(att.connId); this.core.close(att.connId); }
  }

  async alarm() {
    if (this.core.alarm() === 'delete') await this.ctx.storage.deleteAll();
  }
}
