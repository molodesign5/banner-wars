// worker/lobby.js: Durable Object backing env.LOBBY ('lobby').
import { DurableObject } from 'cloudflare:workers';
import { LobbyCore } from '../dist/client/lobby.js';

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const allowOrigin =
    allowed.length === 0 ? '*' : allowed.includes(origin) ? origin : allowed[0];

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new LobbyCore();
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS listings (
        code TEXT PRIMARY KEY,
        host_name TEXT NOT NULL,
        seats_open INTEGER NOT NULL,
        seats_total INTEGER NOT NULL,
        settings TEXT NOT NULL,
        ttl INTEGER NOT NULL
      )
    `);
    for (const row of this.ctx.storage.sql.exec('SELECT * FROM listings')) {
      this.core.publish(row.code, row.host_name, row.seats_open, row.seats_total, row.settings);
    }
  }

  saveAndBroadcast() {
    const listings = this.core.list();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec('DELETE FROM listings');
      for (const l of listings) {
        this.ctx.storage.sql.exec(
          'INSERT INTO listings (code, host_name, seats_open, seats_total, settings, ttl) VALUES (?, ?, ?, ?, ?, ?)',
          l.code,
          l.hostName,
          l.seatsOpen,
          l.seatsTotal,
          l.settings,
          l.ttl
        );
      }
    });
    const payload = JSON.stringify({ t: 'lobby.listings', listings });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        // ignore closed socket
      }
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const headers = corsHeaders(request, this.env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ t: 'lobby.listings', listings: this.core.list() }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/init' && request.method === 'POST') {
      const b = await request.json();
      const maxPeers = Number(b.maxPeers) || 6;
      this.core.publish(
        String(b.code ?? ''),
        String(b.hostName || 'Host'),
        maxPeers,
        maxPeers,
        String(b.settings || 'default')
      );
      this.saveAndBroadcast();
      return Response.json({ ok: true, code: b.code }, { headers });
    }

    if (url.pathname === '/api/lobbies' && request.method === 'GET') {
      return Response.json({ listings: this.core.list() }, { headers });
    }

    if (url.pathname.startsWith('/api/lobbies/') && request.method === 'DELETE') {
      const code = url.pathname.slice('/api/lobbies/'.length);
      if (code) {
        this.core.withdraw(code);
        this.saveAndBroadcast();
      }
      return Response.json({ ok: true }, { headers });
    }

    return new Response('Not found', { status: 404, headers });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string') return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.t === 'lobby.publish') {
      this.core.publish(
        String(msg.code ?? ''),
        String(msg.hostName || 'Host'),
        Number(msg.seatsOpen ?? 1),
        Number(msg.seatsTotal ?? 6),
        String(msg.settings || 'default')
      );
      this.saveAndBroadcast();
    } else if (msg.t === 'lobby.withdraw' && msg.code) {
      this.core.withdraw(String(msg.code));
      this.saveAndBroadcast();
    } else if (msg.t === 'lobby.list') {
      ws.send(JSON.stringify({ t: 'lobby.listings', listings: this.core.list() }));
    }
  }
}
