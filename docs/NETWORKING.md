# Networking plan (Milestone 2): host-authoritative, WebRTC first, WebSocket fallback

Aligned with `REFERENCE_checkers_MULTIPLAYER_ARCHITECTURE.md` (your checkers platform on Cloudflare). Section numbers below like "ref 5.5" point into that document.

This document combines implementation notes and future design proposals. Source files are TypeScript in `src/`; `.js` extensions in imports refer to emitted modules under `dist/`. Host/client log sessions, signed protocol, relay Room, encrypted signalling, WebRTC and relay fallback are implemented. Lobby discovery, server-side room guards, TURN credential minting, host migration, timers and real-time sync remain planned or partial. Treat topology sketches and future-step tables as proposals, not shipped features.

**Decision recap**

- The **host's browser is the source of truth**. The server never runs game rules and is never authoritative.
- Transport is **WebRTC data channels first**, with a **WebSocket relay through the Room Durable Object as fallback** (this is your own ref 5.5 and ref 7 item 3, with the host as the authority instead of a server).
- Cloudflare provides identity, discovery, signalling, relay pipe, TURN credentials and retention. Nothing else.
- **Discovery uses a Lobby Durable Object** (decided), behind a `LobbyProvider` interface. The gossip mesh from the checkers platform is not ported for now.

---

## 1. What carries over from the checkers platform

| Checkers platform piece | Banner Wars decision |
|---|---|
| Ephemeral ECDSA/ECDH keys, server-signed certificate, HMAC session token (ref 5.3) | **Reuse as is** (optionally move to `jose` later). Player id = identity key. |
| Turnstile, per-IP/per-token rate limits, size caps, origin checks, TURN kill switch | **Reuse**; add a per-player concurrent room cap (ref 5.10). |
| `GameRoom` Durable Object: seats, signal mailbox (TTL 2 min, max 20), retention alarm, optional WebSocket notices | **Reuse, minus the rules.** It no longer replays or validates moves. It becomes seats (public keys), mailbox, relay pipe, optional log mirror. |
| End-to-end encrypted signalling through the mailbox (`GameRendezvous`) | **Reuse.** Extend from 1 peer pair to host<->each client. |
| TypeScript `GameDefinition` contract (ref 2.1) | **Implemented**: `src/shared/gamedef.ts` (`initial`, `validate`, `apply`, `outcome`, `serialize`, `digest`) plus `replay()`, covered by tests. |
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

## 5. Messages (implemented in `src/shared/protocol.ts`, validated on both ends)

| From -> to | Message | Notes |
|---|---|---|
| client -> host | `hello {name, pubKey, lastRev}` | claims a seat, or reclaims it by key; also used as a handshake retry |
| host -> client | `sync {gid, epoch, hostPubKey, config, seats, started, fromRev, steps}` | first chunk of the log tail (200 steps max) |
| host -> all | `lobby {seats}` | before the game starts |
| client -> host | `intent {intentId, action, sig}` | `action` must **not** contain `by`; `sig` covers `{gid, intentId, action}` |
| host -> client | `steps {steps}` | signed steps, chunked, live and catch-up use the same message |
| client -> host | `ack {rev}` | cumulative; always sent, even for duplicates |
| client -> host | `resync {lastRev}` | sent when a gap is detected |
| host -> client | `reject {intentId, error}` | e.g. "It is not your turn.", "Bad signature." |
| both | `error {error}` | handshake failures ("The room is full.", "The game has already started.") |
| both | `ping` / `pong` | liveness (path degradation detection comes with the transports) |
| relay only (later) | `relay {to, enc(payload)}` | Room DO forwards payload untouched |

A step is `{epoch, rev, by, action, intentId, isig, prev, digest, sig}`: `isig` is the player's signature on the intent (null for host, AI and neutral steps), `prev`/`digest` chain the state digests, `sig` is the host's signature over all of that.

Step sizes are small (an action, plus an input log for mini-games), so the "quadratic full-log push" in ref 8 does not apply: the log is appended and only the tail is sent on resume.

## 6. Lobby and discovery

Ref 5.1 describes a custom gossip mesh that is heavy and solves a scale you may not need. **Decision: use a Lobby Durable Object** for Banner Wars (rooms of 2 to 6, host-authoritative), behind your own `LobbyProvider` interface (`publish`, `withdraw`, `listings`, `onChange`):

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

## 8. Play modes: turn-based, real-time, "automatic"

Your reference doc (ref 4) names two sync strategies: **`LogSync`** (turn-based: an ordered log of moves) and **`TickSync`** (real-time: input streams with tick ids and snapshots). It does not define "automatic". Banner Wars should not be locked to one mode, so this section separates what is mode-independent from what is not, and lists the readings of "automatic" I am designing for. **Open question for you at the end.**

### 8.1 Layers: what is shared and what changes per mode

| Layer | Turn-based (today) | Real-time | "Automatic" | Shared? |
|---|---|---|---|---|
| Identity, signatures, Turnstile, rate limits | yes | yes | yes | **shared** |
| Lobby, rooms, invite links, presence, chat | yes | yes | yes | **shared** |
| Signalling, TURN, relay fallback, path selection | yes | yes | yes | **shared** (needs a second, unreliable channel for real-time) |
| Authority (who owns the truth) | host browser | host browser or headless host | host browser or headless host | **pluggable** |
| Sync strategy | `LogSync` (implemented) | `TickSync` (not built) | `LogSync` + a driver | **per game** |
| Step producers ("drivers") | humans, AI seats, neutrals | players' input streams | timers, AI takeover, auto-resolve | **per room policy** |

The key idea: **authority, sync strategy and drivers are three independent choices**, not three separate multiplayer stacks.

### 8.2 Reading "automatic" (design covers all three; tell me which you mean)

1. **Automatic progression** (a driver): the game moves on without a human acting. Turn timers that auto-end a turn, AI takeover for an absent or AFK seat, auto-resolved battles, neutral forces, idle/AI-only rooms. This fits the host-browser model and `LogSync` as is: the host is simply another producer of steps (it already drives AI and neutral seats via `runAi`). Needed pieces: a timer policy in `HostSession` (planned for build step 6) and AI takeover on timeout. Cheap.
2. **Asynchronous / persistent games**: turns may be hours or days apart and the game advances while nobody is online. A browser host that closes its tab cannot be the authority, so this needs an **always-on host**. The shared rules are isomorphic, so the same `HostSession` can run inside a Durable Object ("headless host") with its own signing key, alarms for timers, and the same signed, verifiable step log. This is a deliberate, opt-in exception to "the server is not the source of truth" for that room type, and is the largest architectural decision in this section.
3. **Automatic matchmaking / seat filling**: quick match, auto-fill with AI, auto-rematch. This is lobby logic (Lobby Durable Object, step 5), independent of sync.

### 8.3 Real-time (`TickSync`) sketch

What would change, and what already helps:

- **Unit of sync:** input events (signed, with tick number) to the authority; authoritative state snapshots or deltas back at a fixed rate (for example 20 to 30 Hz), plus reliable events for rare things.
- **Channels:** needs an **unordered, unreliable** data channel for inputs and snapshots (`ordered:false, maxRetransmits:0`) next to the reliable one. The relay (WebSocket/TCP) cannot provide that and adds head-of-line blocking, so real-time rooms should treat the relay as a degraded mode (lower tick rate, bigger input delay) and say so in the UI.
- **Authority:** deterministic lockstep (all peers simulate the same inputs; fits the existing deterministic-engine style) or host-authoritative snapshots. Both can run in a browser host for casual play; a competitive mode would use a headless host.
- **Host cost:** a browser host simulating and broadcasting for 6 players at 20 to 30 Hz is feasible for small games but is the weakest link (tab throttling, mobile). Headless host (Durable Object, single-threaded per room, fits tick loops) is the production answer.
- **Cheat resistance:** signed inputs plus host-authoritative simulation; the existing replay-verification idea carries over (the host re-simulates).
- **Reusable as is:** everything in the first three rows of the table above, `GameDefinition`, deterministic RNG, digests (used as periodic checksums), identity and signatures.
- **Needs replacing:** the ordered log with cumulative acks (`LogSync`), the full-log catch-up, the "one ordered channel per client" assumption in `WebRtcLink`.

A practical first real-time feature that needs no new stack: **simultaneous mini-games**. Today a mini-game is one player's run, verified by replaying inputs. A live race where everyone runs Rail Dash at the same moment can stream each player's recorded inputs as "ghosts" over the existing channels, while the result is still verified by replay. That gives a real-time feel inside a turn-based game.

### 8.4 Seams already in the code (this step)

- **Game settings chosen at start travel in the config.** `battleMode` (`'manual' | 'auto'`, the "auto-resolved battles" choice) is part of the host's final config, so every peer replays the same game. In auto mode a battle is resolved inside the ATTACK step by the deterministic engine; no extra steps or messages are needed.

- `GameDefinition.mode` (`'turn-based' | 'real-time'`), now enforced: `HostSession` and `RemoteSession` take a `game` option (default Banner Wars) and **refuse** a mode they do not implement with a clear error, instead of misbehaving.
- The sessions no longer import Banner Wars. A second, unrelated game (race to 10) runs through the same signed host/client code in `npm run test:net`, which is the proof that the sync layer is game-agnostic.
- `GameDefinition.ai` is the hook for AI/neutral seats, so drivers are game-supplied rather than hard-coded.
- Clocks are injected (`now`) and retransmission is driven by `tick()`, so timers (turn timers, alarms in a Durable Object) can drive the same code.

### 8.5 Seams to add when each mode is built

| For | Add |
|---|---|
| Automatic progression | `HostSession` option `turnTimer: { ms, onTimeout: 'ai' \| 'skip' }`, using the injected clock; AFK seats flagged in the seat table (clients can verify the flag change is host-signed) |
| Async / persistent | `HeadlessHost` wrapper that runs `HostSession` in the Room Durable Object with an alarm-driven `tick()`, a DO-held signing key published at room creation, and persistence of config + step log in DO storage; clients then treat the DO's key as `hostPubKey` (no client changes) |
| Real-time | `channel` option on `Transport.send(msg, { channel: 'reliable' \| 'unreliable' })`; a second data channel in `WebRtcLink`; `TickHost` / `TickClient` implementing the same Session interface; snapshot/checkpoint messages using `digest` |

## 9. Mapping onto this repository

| File | Status and purpose |
|---|---|
| `src/shared/gamedef.ts` | Implemented: `GameDefinition` adapter, canonical JSON, digest, replay |
| `src/shared/protocol.ts` | Implemented: message validators and intent/step signing payloads |
| `src/shared/crypto.ts` | Implemented: ECDSA P-256 identity, sign, verify (WebCrypto) |
| `src/client/net/signal.ts` | Implemented: encrypted signalling with trickle ICE |
| `src/client/net/transport.ts` | Implemented: transport contract + in-memory loopback with loss, drop-link and tamper hooks |
| `src/client/net/relay.ts` | Implemented: `RoomClient`, `RelayClientTransport`, `RelayHostHub` |
| `src/shared/room-core.ts` | Implemented: relay room logic, challenge-response auth, routing, limits and retention |
| `src/shared/seal.ts` | Implemented: identity-bound ephemeral ECDH + AES-GCM encrypted signalling |
| `src/client/net/webrtc.ts` | Implemented: `WebRtcLink`, ordered data channel, trickle ICE and fragmentation |
| `src/client/net/fallback.ts` | Implemented: relay-first transport, WebRTC upgrade, fallback and retries |
| `src/client/net/host-session.ts` | Implemented: authority validates, signs, appends, broadcasts, retransmits and drives AI seats |
| `src/client/net/remote-session.ts` | Implemented: client signs intents, verifies steps and resumes by revision |
| `worker/` | Implemented: Worker entry + Room DO; lobby, guards and TURN minting are not implemented |

`session.js` already defines the seam: the UI only uses `state`, `dispatch`, `subscribe`.

## 10. Tooling choices (from ref 5.9 and 6)

- The repository now uses TypeScript source and emits ES modules to `dist/` with `tsc`. The current build uses `--noCheck`; compiler errors remain and are visible with `npm run typecheck`.
- **Hono + Zod** in the Worker; **jose** if you want standard tokens; **XState** for the connection lifecycle; **idb** for the local log checkpoint (IndexedDB instead of `localStorage`).
- **vitest-pool-workers** for Room/Lobby DO tests; keep in-memory fakes for fast unit tests; add `fast-check` replay-equivalence properties on top of the existing `npm test`.
- Instrument early (Analytics Engine): WebRTC success rate, relay share, migrations, desync/digest mismatches (ref 5.10).

## 11. Build order

1. **Done:** `GameDefinition` adapter, replay and digest tests.
2. **Done:** `HostSession` / `RemoteSession` over the in-memory loopback transport, with intent and step signing, digest chain checks, retransmission, reconnect by key and tamper detection (`npm run test:net`).
3. **Done:** Room DO as dumb relay (`worker/`, `room-core.js`, `relay.js`). Tested in memory and inside workerd. This alone gives working online play on every network.
4. **Done:** encrypted signalling with trickle ICE (`signal.js`, `seal.js`), `WebRtcLink` (`webrtc.js`), and the relay-first path selection with background upgrade, seamless fallback and retry with backoff (`fallback.js`). Tested with a failure-injecting fake (`npm run test:rtc`) and with a real WebRTC stack (`npm run test:webrtc`).
5. Lobby DO (decided) and lobby UI: create, public list, invite link, quick match, seats, AI fill.
6. Reconnect and resume (`hello{lastRev}`), turn timer, host-drop pause.
7. Host migration with epochs; optional encrypted snapshot.
8. Analytics, ratings, spectators.

## 12. What step 2 proved (and what it deliberately leaves open)

Covered by `tools/net-test.mjs`:

- A full multi-seat game (host plus two remote players plus an AI seat and neutral garrisons) runs to the end; every peer finishes on the same digest and rev; every step carries the host's signature, and remote-player steps carry the player's own.
- Rejections: wrong-turn intent, spoofed `by`, bad signature, replayed intent (applied once), stranger joining a started game, room full.
- Tamper evidence: a step altered in transit fails the host signature; a rogue host that applies an unsigned "player" action is caught by the other clients. A faulted client freezes and refuses to act.
- 25% packet loss in both directions: retransmission (host `tick`, client `tick`) converges to identical state.
- Reconnect: a client that was offline catches up from its last rev over a new transport and reclaims its seat by key.

Known gaps, by design for this step:

- **Seat key attestation:** a client learns other players' public keys from the host's seat table. A malicious host could substitute keys at join time. The Room DO should attest the seat table (it sees each player's authenticated join). The client already freezes if the seat table changes after the game starts.
- **Epoch / host migration** exists in the data model (`epoch`) but not yet in behaviour (step 7).
- **Turn timer** and host-drop pause are not implemented yet (step 6).
- **Large logs:** sync sends 200 steps per chunk; a full game is around 1,000 to 2,000 steps, which is fine, but snapshots with a digest checkpoint would shorten late joins.
- **Performance:** about 5 to 6 ms per signed and verified step across three peers in Node; a full 1,100-step game took ~6 s of crypto in tests. Real play issues far fewer steps per second, but AI-heavy turns (many steps in a burst) should be batched or signed in bulk later.

## 13. What step 3 added

- **Room-authenticated identity.** Each WebSocket proves its key with a one-time challenge; the Room publishes the authenticated peer list. `RelayHostHub` passes each peer's authenticated key to the host transport, and `HostSession` refuses a `hello` whose key differs from it. This closes the "someone claims another player's key" gap on the relay path.
- **Star routing enforced by the Room**: clients can only address the host; the host can address one client or everyone.
- **Presence**: clients are told when the host goes offline or returns and re-handshake automatically; the host sees peers leave and rejoin (same key, new peer id, seat reclaimed).
- **Traffic shaping**: the host coalesces signed steps into fewer messages, clients coalesce acks, and the Room gives the host a larger rate budget than clients because it fans state out to everyone.
- **Tested** in memory (auth, routing, full games, reconnect, host drop, retention) and in the real Workers runtime via Miniflare (room creation, auth, relay both ways, capacity, impostor host key, host-offline notice).
- **Not yet covered**: hibernation restore against a real eviction, `wrangler deploy` against a live account, payload encryption (optional, see `worker/README.md`), seat-table attestation by the Room (the peer list gives the raw material).

## 14. What step 4 added

**Design: relay first, WebRTC as an upgrade.** A joining client is playing within one round trip over the relay; the host (always the offerer) negotiates a direct channel in the background. Both paths stay valid for the same session: the protocol is idempotent (revision numbers, intent ids, cumulative acks), so sending on either path is safe and switching needs no handshake.

- **Encrypted signalling.** Each negotiation (`sid`) does an ephemeral ECDH exchange where each side signs its ephemeral key with its long-term identity key, bound to the `sid` and the intended peer. The Room cannot substitute a key without failing verification. SDP and ICE candidates (which reveal IP addresses) then travel as AES-GCM boxes; the Room sees only opaque payloads.
- **Trickle ICE** over the relay, so there is no gathering wait. The host starts offering as soon as a peer says hello.
- **Fallback and recovery.** If the direct channel fails or drops, traffic moves to the relay immediately and the host retries with backoff (default 2 s, 6 s, 15 s, 30 s, 60 s, up to 5 attempts); the client can also ask for a retry (`rtc.want`). A host that returns to the Room causes clients to drop their old direct link and rebuild it.
- **Mixed paths** work: each client has its own path in the same game. `host.paths()` and `session.path` expose them for UI.
- **Message size.** Data channels get fragmentation (15 KB frames, up to ~1.8 MB per logical message) so late-join syncs and big mini-game logs cross every browser's SCTP limit. Absurd messages are refused.
- **ICE servers** come from `GET /api/ice` on the Worker (public STUN today; plug in your TURN credential minting there). `fetchIceServers(url)` is the client helper.

Tests: encrypted-box properties; the man-in-the-middle and wrong-identity cases; fragmentation; full games on WebRTC, on a blocked network (relay only, with retries), across a mid-game drop and recovery, with mixed paths, junk signalling, and a host that returns. The real-stack test (werift) opened genuine ICE/DTLS/SCTP channels in about 0.2 s on localhost and carried 150 turns with zero relay traffic.

Not yet covered: behaviour in real browsers and across real NATs (needs TURN credentials and a deployed Worker), mobile/background-tab throttling, bandwidth back-pressure on slow links, and ICE restart for network changes (today a dead channel falls back to the relay and re-negotiates from scratch).

## 15. Risks and open questions

- **"Automatic" is not yet pinned down** (section 8.2): progression driver, async/persistent play, or matchmaking. The answer decides whether a headless host (Durable Object authority) is needed.

- **Host tab throttling**: background tabs throttle timers; run timers from timestamps and warn the host. A mobile host is the weakest case, which is why migration matters.
- **Host trust**: signed intents and a signed log give tamper evidence, not prevention. Acceptable for friends/casual play; revisit if ranked play is planned.
- **Identity**: anonymous keys per browser mean seat reclaim after clearing storage is impossible; the account upgrade path (ref 5.3) would fix this.
- **Open decision**: none right now. Lobby Durable Object, lobby UI and join links remain future work; the current browser UI is still hot-seat and AI only.
