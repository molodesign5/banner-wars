# Cloudflare Worker: rooms, signalling and relay

This folder is the only server code. It never runs game rules and never stores game state; the host's browser is the authority (see `../docs/NETWORKING.md`).

| File | Purpose |
|---|---|
| `index.js` | Worker entry: `POST /api/session` issues a token, `POST /api/rooms` creates a room, `GET /ws/room/:code` upgrades to a WebSocket, `GET /api/ice` returns ICE servers |
| `auth.js` | HMAC session tokens |
| `lobby.js` | `Lobby` Durable Object: public list of rooms waiting for players |
| `room.js` | `Room` Durable Object: thin wrapper (hibernating WebSockets) around `src/shared/room-core.js` |
| `../wrangler.toml` | Durable Object binding `ROOM`, SQLite-backed migration, `ALLOWED_ORIGINS` var |

## What the Room does

1. **Authenticates** every connection with a challenge: it sends a one-time nonce, the peer signs `bw-room-join|<code>|<nonce>` with its identity key. The host is the connection whose key equals the key registered at room creation.
2. **Forwards** opaque `relay` payloads. Clients may only address the host; the host may address one client or `*`.
3. **Publishes** the authenticated peer list (`room.peers`) and whether the host is online.
4. **Limits**: 70 KB per frame, 64 KB per payload, 6 seats, per-connection token bucket (clients 100 msg/s, burst 200; host 1000 msg/s, burst 2000), same-key reconnects replace the old connection.
5. **Expires**: an empty room is deleted 10 minutes after its last activity (Durable Object alarm).

## Run locally

```
npm install
cp .dev.vars.example .dev.vars
npm run dev              # site + API on http://localhost:8787
npm run smoke            # in a second terminal
```

Changes in `src/` and `css/` rebuild automatically. Restart after editing `index.html` or `sandbox.html`.

## Deploy

```
npx wrangler login
npm run deploy
npx wrangler secret put SESSION_SECRET
npm run smoke -- https://banner-wars.<your-subdomain>.workers.dev
```

The one Worker serves the site and the API, so no Pages project or CORS setup is needed.
Optional secrets: `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`, and `METERED_DOMAIN` + `METERED_API_KEY`.

## Not covered yet

- Relay payloads for the game itself are not encrypted (WebRTC signalling is, end to end). The game has no hidden information and every step is signed, so the Room can neither forge nor alter play; it can see it. Add ECDH-derived encryption if you want confidentiality.
- Hibernation restore (`restoreConn`) is written but has not been exercised against a real eviction.
- A game lives in the host's tab: reloading or closing it ends the game. No turn timer or host migration yet.
