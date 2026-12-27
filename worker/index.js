// Worker entry: creates rooms and routes WebSocket upgrades to the right Room Durable Object.
//
//   GET  /api/config          ->  { turnstileSiteKey }
//   POST /api/session         { pubKey, turnstile? }  ->  { token, exp }
//   GET  /api/ice             (Bearer token)  ->  { iceServers }
//   GET  /api/lobby           ->  { listings }   public rooms waiting for players
//   POST|DELETE /api/lobby    (Bearer token, room host only)  publish or withdraw a listing
//   POST /api/rooms           (Bearer token) { maxPeers? }  ->  { code }   (the token's key becomes the host)
//   GET  /ws/room/:code       WebSocket upgrade       ->  Room DO
// Everything else is served from dist/ by the assets binding (see wrangler.toml).

import { issue, verifyRequest } from './auth.js';
import { cleanName } from '../src/shared/protocol.js';
export { Room } from './room.js';
export { Lobby } from './lobby.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;

function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(b, x => ALPHABET[x % ALPHABET.length]).join('');
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const STUN = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

function originAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin || origin === new URL(request.url).origin) return true; // no Origin: not a browser page
  return (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).includes(origin);
}

async function validTurnstile(request, env, token) {
  const { TURNSTILE_SITE_KEY: site, TURNSTILE_SECRET_KEY: secret } = env;
  if (!site && !secret) return true;
  if (!site || !secret || typeof token !== 'string' || token.length > 2048) return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token, remoteip: request.headers.get('CF-Connecting-IP') || undefined }),
    });
    const res = await r.json();
    return res.success === true && res.action === 'session' && res.hostname === new URL(request.url).hostname;
  } catch { return false; }
}

async function getIceServers(env) {
  if (env.METERED_DOMAIN && env.METERED_API_KEY) {
    try {
      const r = await fetch(`https://${env.METERED_DOMAIN}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`);
      if (r.ok) { const v = await r.json(); if (Array.isArray(v) && v.length) return v; }
    } catch { /* fall back to STUN */ }
  }
  return STUN;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/');
    if (isApi && !originAllowed(request, env)) return new Response('Forbidden origin', { status: 403 });

    if (url.pathname === '/api/config' && request.method === 'GET') {
      return json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY || null });
    }
    if (isApi && url.pathname.startsWith('/api/') && !env.SESSION_SECRET) {
      return json({ error: 'SESSION_SECRET is not set.' }, 500);
    }

    if (url.pathname === '/api/session' && request.method === 'POST') {
      if (env.SESSION_LIMITER) {
        const { success } = await env.SESSION_LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || '?' });
        if (!success) return json({ error: 'Too many requests.' }, 429);
      }
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400); }
      if (!(await validTurnstile(request, env, body?.turnstile))) return json({ error: 'Challenge failed.' }, 403);
      const session = await issue(env, body?.pubKey);
      return session ? json(session) : json({ error: 'Invalid public key.' }, 400);
    }

    if (url.pathname === '/api/ice' && request.method === 'GET') {
      if (!(await verifyRequest(request, env))) return json({ error: 'Unauthorized.' }, 401);
      return json({ iceServers: await getIceServers(env) });
    }

    if (url.pathname === '/api/lobby') {
      const lobby = env.LOBBY.get(env.LOBBY.idFromName('main'));
      if (request.method === 'GET') return lobby.fetch('https://lobby/');
      if (request.method !== 'POST' && request.method !== 'DELETE') return json({ error: 'Method not allowed.' }, 405);
      const player = await verifyRequest(request, env);
      if (!player) return json({ error: 'Unauthorized.' }, 401);
      let listing = null;
      if (request.method === 'POST') {
        let b;
        try { b = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400); }
        const code = String(b?.code || '');
        if (!CODE_RE.test(code)) return json({ error: 'Bad room code.' }, 400);
        const info = await env.ROOM.get(env.ROOM.idFromName(code)).fetch('https://room/info');
        if (!info.ok || (await info.json()).hostPubKey !== player.pubKey) return json({ error: 'Only the host can list a room.' }, 403);
        const int = n => Math.min(6, Math.max(0, Math.floor(Number(n)) || 0));
        listing = {
          code, name: cleanName(b.name) || 'Host', open: int(b.open), total: int(b.total),
          battleMode: b.battleMode === 'auto' ? 'auto' : 'manual', mapMode: b.mapMode === 'hex' ? 'hex' : 'classic',
        };
      }
      return lobby.fetch('https://lobby/', { method: request.method, body: JSON.stringify({ owner: player.pubKey, listing }) });
    }

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const player = await verifyRequest(request, env);
      if (!player) return json({ error: 'Unauthorized.' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: 'Invalid JSON.' }, 400); }
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = newCode();
        const stub = env.ROOM.get(env.ROOM.idFromName(code));
        const res = await stub.fetch('https://room/init', {
          method: 'POST',
          body: JSON.stringify({ code, hostPubKey: player.pubKey, maxPeers: body?.maxPeers }),
        });
        if (res.status === 200) return json({ code });
      }
      return json({ error: 'Could not allocate a room code.' }, 503);
    }

    const m = url.pathname.match(/^\/ws\/room\/([A-Za-z0-9]{5})$/);
    if (m) {
      const code = m[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response('Bad room code', { status: 400 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket upgrade.', { status: 426 });
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },
};
