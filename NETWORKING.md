# Networking plan (Milestone 2): host-authoritative, WebRTC first, WebSocket fallback

Aligned with `REFERENCE_checkers_MULTIPLAYER_ARCHITECTURE.md` (your checkers platform on Cloudflare). Section numbers below like "ref 5.5" point into that document.

**Decision recap**

- The **host's browser is the source of truth**. The server never runs game rules and is never authoritative.
- Transport is **WebRTC data channels first**, with a **WebSocket relay through the Room Durable Object as fallback** (this is your own ref 5.5 and ref 7 item 3, with the host as the authority instead of a server).
- Cloudflare provides identity, discovery, signalling, relay pipe, TURN credentials and retention. Nothing else.

---

## 1. What carries over from the checkers platform

| Checkers platform piece | Banner Wars decision |
|---|---|
| Ephemeral ECDSA/ECDH keys, server-signed certificate, HMAC session token (ref 5.3) | **Reuse as is** (optionally move to `jose` later). Player id = identity key. |
| Turnstile, per-IP/per-token rate limits, size caps, origin checks, TURN kill switch | **Reuse**; add a per-player concurrent room cap (ref 5.10). |
| `GameRoom` Durable Object: seats, signal mailbox (TTL 2 min, max 20), retention alarm, optional WebSocket notices | **Reuse, minus the rules.** It no longer replays or validates moves. It becomes seats (public keys), mailbox, relay pipe, optional log mirror. |
| End-to-end encrypted signalling through the mailbox (`GameRendezvous`) | **Reuse.** Extend from 1 peer pair to host<->each client. |
| Plain-JS `GameDefinition` contract (ref 2.1) | **Implemented**: `src/shared/gamedef.js` (`initial`, `validate`, `apply`, `outcome`, `serialize`, `digest`) plus `replay()`, covered by tests. |
| Opponent port (`kind`, `onTurnStart`, `onLocalMove`, `dispose`) | Banner Wars uses a **Session port** instead (`dispatch`, `subscribe`, `state`); equivalent role for N players. |
| `LogSync`: append-only log, outbox, ack, reconcile (ref 4, 5.4) | **Reuse the model**: log of steps, cumulative acks, resume from last rev. Single writer (host) removes divergence conflicts. |
| Local-first checkpoint before any network action (ref 3.1) | **Keep**: every peer checkpoints config + step log locally, which is also what enables host migration. |
| Gossip-mesh lobby (ref 5.1) | **Do not carry over initially** (see section 6). |
| Server replays and validates pushes (ref 5.2) | **Dropped by decision**: the host validates. |
| HMAC with shared seat secrets (ref 5.2) | **Replace with public-key signatures** (section 3). |

## 2. Topology and roles

```
                 Cloudflare Pages (static client)
                            |
   Worker (Hono routes, Zod schemas, session, TURN creds, rate limits)
        |                                   |
   Lobby DO (listings)                 Room DO (per game): seats, mailbox, relay pipe, retention
        ^ WebSocket                         ^ WebSocket (signalling + relay)
        |                                   |
      HOST <========= WebRTC (preferred) =========> Client B, C, D ...   (star; clients never link to each other)
   runs rules, owns the log
```

- **Host**: creates the room, runs `bannerWars.initial(config)` (host picks the seed), validates and applies every step, owns turn timer and AI seats, broadcasts steps.
- **Clients**: send intents, apply steps they receive (running the same deterministic rules), render.
- **Room DO**: knows seats and public keys, passes opaque messages, never interprets game data.

## 3. Log model, signatures and tamper evidence

Game state is derived from `config` plus an ordered **step log** (`replay(config, steps)`), exactly like your checkers log. The log is replicated on every peer.

```
intent  = { rev?, action }                       signed by the player's identity key (ECDSA)
step    = { epoch, rev, by, action, prevDigest } signed by the host key
```

- `rev` increases by 1 per accepted step; `epoch` increases whenever the host changes (section 7).
- The host sets `by` from the **connection's authenticated seat**, never from message content.
- Every **client verifies**: (1) the player's signature on the intent (the host cannot invent actions on behalf of others), (2) the host signature and rev continuity, (3) that `applyAction` accepts the step, (4) that `digest(state)` after the step matches `step.digest` (desync detection, ref 2.1 `digest`).
- The Room stores **public keys only** (no seat secrets), which also fixes ref 8 "server holds seat secrets in plaintext". Resume tokens become keys, not bearer secrets.
- What a malicious host can still do: refuse or reorder steps, delay, or end the game. It cannot forge another player's action. Clients can prove tampering from the signed log.
- Mini-game steps carry the input log (at most 3000 entries); every peer replays it with `simulate()` while applying the step, so nobody trusts a reported score.

## 4. Transport and reliability

**Per-client path selection** (state machine, ref 5.4 suggests XState):

```
idle -> signalling -> negotiating -> connected(webrtc)
                          |                 |  drop
                          v                 v
                     connected(relay) <- degraded -> reconnecting -> over
   (background: retry WebRTC while on relay; upgrade when it opens)
```

- **Signalling**: reuse the encrypted mailbox, but use **trickle ICE** over the room WebSocket instead of the 3 s non-trickle gather (ref 5.5, ref 8).
- **WebRTC**: one ordered, reliable channel `game` for steps/acks, one `chat`. Cloudflare TURN as the default provider.
- **Relay fallback**: if the data channel is not open within ~4 s, or drops and does not recover, the client switches to the Room WebSocket. Messages are `{t:'relay', to, payload}`; the Room forwards `payload` untouched. **Encrypt relay payloads** with a key derived from the existing ECDH identity keys so the Room cannot read game traffic. This also removes the need for the "Hide my IP" warning for relay users.
- Mixed paths are normal: some clients on WebRTC, others on relay, same game.
- **Reliability**: one sequence protocol for both paths: host sends steps with `rev`; each client sends cumulative `ack(rev)`; on (re)connect the client sends `hello{lastRev}` and the host replies with the tail. No separate resend/push/reconcile matrix, because there is one writer and one ordered channel per client.
- **Not carried over**: `MoveOutbox` P2P-resend-then-server-push logic. Client intents are idempotent (`intentId`), the host de-duplicates, so a client simply resends unacknowledged intents after reconnecting.

## 5. Messages (sketch, validate with Zod on both ends)

| From -> to | Message | Notes |
|---|---|---|
| client -> Worker | `POST /api/session` | cert + token (as today) |
| host -> Worker | `POST /api/rooms` | creates Room DO; settings, public/private, seat 0 = host key |
| client -> Room | `join {inviteSecret, pubKey, name}` | Room assigns a seat; no secrets stored |
| host <-> client via Room | `signal {to, enc(sdp/ice)}` | end-to-end encrypted |
| host -> client | `welcome {seat, config, steps?, digest}` | steps are the log tail for resume |
| client -> host | `intent {intentId, action, sig}` | |
| host -> all | `step {epoch, rev, by, action, digest, sig}` | |
| client -> host | `ack {rev}` | cumulative |
| host -> client | `reject {intentId, error}` | e.g. "It is not your turn." |
| host -> all | `lobby {seats, settings}` | settings, AI fill, kick |
| any path | `ping/pong` | drives `degraded` detection |
| relay only | `relay {to, enc(payload)}` | Room is a dumb pipe |

Step sizes are small (an action, plus an input log for mini-games), so the "quadratic full-log push" in ref 8 does not apply: the log is appended and only the tail is sent on resume.

## 6. Lobby and discovery

Ref 5.1 describes a custom gossip mesh that is heavy and solves a scale you may not need. For Banner Wars (rooms of 2 to 6, host-authoritative) I recommend **starting with a Lobby Durable Object** behind your own `LobbyProvider` interface (`publish`, `withdraw`, `listings`, `onChange`):

- Listings: room id, host name, seats open/total, settings summary, TTL. The seat is still claimed in the Room, as in your design.
- Hibernating WebSockets, sharded by region or mode if needed.
- No direct IP exposure to strangers before a game starts.
- The existing mesh can be wrapped as a second `LobbyProvider` later if a server-free lobby remains a product requirement.
- Quick match: oldest compatible listing first, then rating bands if you add ratings (ref 5.11).

## 7. Host leaves or drops: epochs and migration

Because every client holds the full signed log, recovery is straightforward:

1. **Detect**: clients see ping timeout on the host path and the Room reports host presence loss.
2. **Grace period** (about 30 to 60 s) for the host to reconnect; the game shows "Host disconnected".
3. **Migration**: the Room (which only knows seats and presence) announces the successor: the highest-`rev` human seat, ties by seat order. Clients send the successor their `lastRev`/digest. The successor verifies its log, starts a `HostSession` with `epoch + 1`, and clients re-handshake with it.
4. Steps with an older epoch are rejected; an intent lost in flight is simply resent.
5. **Optional**: the host periodically uploads an encrypted, host-signed snapshot to the Room (a convenience for a fully offline reload, never an authority).

Edge: if no human peer holds the log (everyone else left), the game ends or resumes from a local checkpoint when the host returns (section 1: local-first checkpoint).

## 8. Real-time? Not needed here

Mini-games are single-player runs verified by replay, so Banner Wars stays entirely in the turn-based `LogSync` model (ref 4). Cursor/hover sharing or live spectating of a mini-game can use unreliable channels later without changing the rules.

## 9. Mapping onto this repository

| New file | Purpose |
|---|---|
| `src/shared/gamedef.js` (**done**) | `GameDefinition` adapter, canonical JSON, digest, replay |
| `src/shared/protocol.js` | message schemas (Zod, or hand-rolled until a bundler is adopted) |
| `src/client/net/identity.js` | keys, certificate, session token (port from checkers) |
| `src/client/net/signal.js` | encrypted mailbox rendezvous with trickle ICE (port) |
| `src/client/net/webrtc.js`, `relay.js`, `fallback.js` | transports and path selection state machine |
| `src/client/net/host-session.js` | authority: validates, signs, appends, broadcasts, timer, AI |
| `src/client/net/remote-session.js` | client: intents, verifies steps, resume, same `Session` interface |
| `src/client/net/lobby.js` | `LobbyProvider` interface plus Lobby DO client |
| `worker/` | Hono routes, Room DO (seats, mailbox, relay, retention), Lobby DO |

`session.js` already defines the seam: the UI only uses `state`, `dispatch`, `subscribe`.

## 10. Tooling choices (from ref 5.9 and 6)

- Milestone 1 is plain ES modules with no build step. Adopt **Vite + TypeScript** when the `net/` and `worker/` code lands, so protocol types and Zod schemas are shared between client and Worker.
- **Hono + Zod** in the Worker; **jose** if you want standard tokens; **XState** for the connection lifecycle; **idb** for the local log checkpoint (IndexedDB instead of `localStorage`).
- **vitest-pool-workers** for Room/Lobby DO tests; keep in-memory fakes for fast unit tests; add `fast-check` replay-equivalence properties on top of the existing `npm test`.
- Instrument early (Analytics Engine): WebRTC success rate, relay share, migrations, desync/digest mismatches (ref 5.10).

## 11. Build order

1. **Done:** `GameDefinition` adapter, replay and digest tests.
2. `HostSession` / `RemoteSession` over an in-memory loopback transport, with step signing and digest checks (no network yet).
3. Room DO as dumb relay: `RelayTransport` end to end. This alone gives working online play on every network.
4. Encrypted signalling with trickle ICE, `WebRtcTransport`, then `FallbackTransport` with upgrade retry.
5. Lobby DO and lobby UI (create, public list, invite link, quick match, seats, AI fill).
6. Reconnect and resume (`hello{lastRev}`), turn timer, host-drop pause.
7. Host migration with epochs; optional encrypted snapshot.
8. Analytics, ratings, spectators.

## 12. Risks and open questions

- **Host tab throttling**: background tabs throttle timers; run timers from timestamps and warn the host. A mobile host is the weakest case, which is why migration matters.
- **Host trust**: signed intents and a signed log give tamper evidence, not prevention. Acceptable for friends/casual play; revisit if ranked play is planned.
- **Identity**: anonymous keys per browser mean seat reclaim after clearing storage is impossible; the account upgrade path (ref 5.3) would fix this.
- **Open decision**: Lobby DO (recommended) versus keeping your gossip mesh for discovery.
