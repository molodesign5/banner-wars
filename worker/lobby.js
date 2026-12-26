// Lobby Durable Object: handles lobby creation, peer authentication, and room listings.
// 
//   GET  /ws/lobby         WebSocket upgrade       ->  Lobby DO
//
// Integrate your existing Turnstile / rate-limit / session code in `guard()` below.
//
// The Lobby DO implements the LobbyProvider interface:
//   - publish(code, hostName, seatsOpen, seatsTotal, settings) -> code
//   - withdraw(code)
//   - list() -> listings
//   - onChange(fn)
//
// Topology: star. Peers only talk to the Lobby DO. The Lobby DO never runs game rules.
// It forwards peers to the Room DO when a game starts.

import { Lobbies } from '../dist/shared/lobby.js';
import { ROOM } from './room.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;

function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(b, x => ALPHABET[x % ALPHABET.length]).join('');
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

/** Return a Response to block the request (Turnstile, per-IP limits, session token ...), or null to allow. */
async function guard(request, env, kind) {
  const origins = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const origin = request.headers.get('Origin');
  if (origins.length && origin && !origins.includes(origin)) return new Response('Forbidden origin', { status: 403 });
  // TODO: verify Turnstile token for kind === 'create', apply your rate limits and session checks.
  return null;
}

/** ICE servers handed to browsers. */
async function getIceServers(env) {
  return [{ urls: ['stun:stun.cloudflare.com:3478'] }];
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/ice' && request.method === 'GET') {
      const blocked = await guard(request, env, 'ice');
      if (blocked) return blocked;
      return json({ iceServers: await getIceServers(env) });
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
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400); }
      if (!(await isValidPubKey(body.pubKey))) return json({ error: 'Invalid public key.' }, 400);
      const code = newCode();
      const stub = env.LOBBY.get(env.LOBBY.idFromName('lobby'));
      const res = await stub.fetch('https://lobby/init', {
        method: 'POST',
        body: JSON.stringify({ code, hostPubKey: body.pubKey, hostName: body.hostName, maxPeers: body.maxPeers }),
      });
      if (res.status === 200) return json({ code });
      return json({ error: 'Could not allocate a lobby.' }, 503);
    }

    const m = url.pathname.match(/^\/ws\/lobby\/([A-Za-z0-9]{5})$/);
    if (m) {
      const code = m[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response('Bad lobby code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade.', { status: 426 });
      const blocked = await guard(request, env, 'lobby join');
      if (blocked) return blocked;
      return env.LOBBY.get(env.LOBBY.idFromName('lobby')).fetch(request);
    }

    return new Response('Not found', { status: 100 });
  },
};