# Cloudflare Worker: rooms, signalling and relay

This folder is the only server code. It never runs game rules and never stores game state; the host's browser is the authority (see `../docs/NETWORKING.md`).

| File | Purpose |
|---|---|
| `index.js` | Worker entry: `POST /api/rooms` creates a room, `GET /ws/room/:code` upgrades to a WebSocket, `GET /api/ice` returns ICE servers |
| `room.js` | `Room` Durable Object: thin wrapper (hibernating WebSockets) around `src/shared/room-core.ts` |
| `../wrangler.toml` | Durable Object binding `ROOM`, SQLite-backed migration, `ALLOWED_ORIGINS` var |

## What the Room does

1. **Authenticates** every connection with a challenge: it sends a one-time nonce, the peer signs `bw-room-join|<code>|<nonce>` with its identity key. The host is the connection whose key equals the key registered at room creation.
2. **Forwards** opaque `relay` payloads. Clients may only address the host; the host may address one client or `*`.
3. **Publishes** the authenticated peer list (`room.peers`) and whether the host is online.
4. **Limits**: 70 KB per frame, 64 KB per payload, 6 seats, per-connection token bucket (clients 100 msg/s, burst 200; host 1000 msg/s, burst 2000), same-key reconnects replace the old connection.
5. **Expires**: an empty room is deleted 10 minutes after its last activity (Durable Object alarm).

## Run and deploy

```
npm install
npm run build          # emits shared modules imported by the Worker into dist/
npm run dev:worker       # wrangler dev (local workerd)
npm run deploy:worker    # wrangler deploy
npm run test:worker      # real Worker + Durable Object inside workerd via Miniflare
```

Build before running or deploying the Worker because its shared imports resolve from `dist/`. Serve the static client from Cloudflare Pages with the generated `dist/` folder included and route `/api/*` and `/ws/*` to this Worker (or call it on its own `workers.dev` hostname and set `ALLOWED_ORIGINS`).

## Where your existing platform code plugs in

- `guard()` in `index.js`: Turnstile verification for room creation, per-IP / per-token rate limits, session-token checks, origin policy. It runs for both room creation and WebSocket joins.
- `getIceServers()` in `index.js`: returns public STUN only. Add your TURN credential minting (short-lived username/credential, kill switch) so peers behind strict NATs can still connect directly; without it they simply stay on the relay.
- The Room currently identifies peers by the identity key only (challenge-response). If you want your server-signed certificates, verify them in `RoomCore._join` before `authed = true`.

## Not covered yet

- Relay payloads for the game itself are not encrypted (WebRTC signalling is, end to end). The game has no hidden information and every step is signed, so the Room can neither forge nor alter play; it can see it. Add ECDH-derived encryption if you want confidentiality.
- Hibernation restore (`restoreConn`) is written but has not been exercised against a real eviction.
- No lobby listing yet (the Lobby Durable Object is the next step after WebRTC).
