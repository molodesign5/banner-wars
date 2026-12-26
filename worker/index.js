// Worker entry: creates rooms/lobbies and routes requests to Room and Lobby Durable Objects.
//
//   POST /api/rooms           { pubKey, maxPeers? }             ->  { code }
//   GET  /ws/room/:code       WebSocket upgrade                 ->  Room DO
//   GET  /api/lobbies                                           ->  { listings }
//   POST /api/lobbies         { pubKey, hostName?, maxPeers? }  ->  { code }
//   GET  /ws/lobby/:code      WebSocket upgrade                 ->  Lobby DO
//
// Integrate your existing Turnstile / rate-limit / session code in `guard()` below.

import { isValidPubKey } from '../dist/shared/crypto.js';
export { Room } from './room.js';
export { Lobby } from './lobby.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;

function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(b, x => ALPHABET[x % ALPHABET.length]).join('');
}

function corsHeaders(request, env) {
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const origin = request.headers.get('Origin') || '';
  const allowOrigin =
    origins.length === 0 ? '*' : origins.includes(origin) ? origin : origins[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

const json = (obj, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });

/** Return a Response to block the request (Turnstile, per-IP limits, session token ...), or null to allow. */
async function guard(request, env, kind) {
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const origin = request.headers.get('Origin');
  if (origins.length && origin && !origins.includes(origin)) return new Response('Forbidden origin', { status: 403 });
  // TODO: verify Turnstile token for kind === 'create', apply your rate limits and session checks.
  return null;
}

/**
 * ICE servers handed to browsers. Public STUN works for most home networks; strict NATs need TURN.
 * Replace this with your existing TURN credential minting (short-lived username/credential).
 */
async function getIceServers(env) {
  return [{ urls: ['stun:cloudflare.com'] }];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/api/ice' && request.method === 'GET') {
      const blocked = await guard(request, env, 'ice');
      if (blocked) return blocked;
      return json({ iceServers: await getIceServers(env) }, 200, cors);
    }

    if (url.pathname === '/api/lobbies' && request.method === 'GET') {
      const blocked = await guard(request, env, 'lobby list');
      if (blocked) return blocked;
      const lobby = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
      return lobby.fetch(request);
    }

    if (url.pathname === '/api/lobbies' && request.method === 'POST') {
      const blocked = await guard(request, env, 'lobby create');
      if (blocked) return blocked;
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400, cors); }
      if (!(await isValidPubKey(body.pubKey))) return json({ error: 'Invalid public key.' }, 400, cors);
      const code = newCode();
      const stub = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
      const res = await stub.fetch('https://lobby/init', {
        method: 'POST',
        body: JSON.stringify({
          code,
          hostPubKey: body.pubKey,
          hostName: body.hostName,
          maxPeers: body.maxPeers,
          settings: body.settings,
        }),
      });
      if (res.status === 200) return json({ code }, 200, cors);
      return json({ error: 'Could not allocate a lobby.' }, 503, cors);
    }

    if (url.pathname.startsWith('/api/lobbies/') && request.method === 'DELETE') {
      const blocked = await guard(request, env, 'lobby withdraw');
      if (blocked) return blocked;
      return env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(request);
    }

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const blocked = await guard(request, env, 'create');
      if (blocked) return blocked;
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400, cors); }
      if (!(await isValidPubKey(body.pubKey))) return json({ error: 'Invalid public key.' }, 400, cors);
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = newCode();
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const res = await stub.fetch('https://room/init', {
          method: 'POST',
          body: JSON.stringify({ code, hostPubKey: body.pubKey, maxPeers: body.maxPeers }),
        });
        if (res.status === 200) return json({ code }, 200, cors);
      }
      return json({ error: 'Could not allocate a room code.' }, 503, cors);
    }

    const m = url.pathname.match(/^\/ws\/room\/([A-Za-z0-9]{5})$/);
    if (m) {
      const code = m[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response('Bad room code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade.', { status: 426 });
      const blocked = await guard(request, env, 'join');
      if (blocked) return blocked;
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(request);
    }

    const n = url.pathname.match(/^\/ws\/lobby\/([A-Za-z0-9]{5})$/);
    if (n) {
      const code = n[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response('Bad lobby code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade.', { status: 426 });
      const blocked = await guard(request, env, 'lobby join');
      if (blocked) return blocked;
      return env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(request);
    }

    return new Response('Not found', { status: 404, headers: cors });
  },
};
