# Banner Wars (Milestone 1: hot-seat prototype)

An original turn-based conquest game for **2 to 6 players** in the browser: a Risk-style map, turn-based tactical battles, two action mini-games and random events. The application and shared game logic are written in TypeScript and compiled to `dist/`.

## Run it

```
npm start            # serves the app at http://localhost:5173 (run npm run build first)
npm run build        # emit JavaScript modules to dist/
npm run typecheck    # strictness is currently incomplete; see known compiler errors
npm test             # engine, network and relay tests (test:rules / test:net / test:relay to run one)
npm run test:bench   # test bench, auto-resolve mode, mini-game rewards inside real games
npm run test:rtc     # WebRTC upgrade/fallback against a failure-injecting fake
npm run test:worker  # optional: real Worker + Durable Object in workerd (needs `npm install`)
npm run test:webrtc  # optional: same stack over a real WebRTC implementation (werift)
npm run test:ui      # optional: game page, views and sandbox page in jsdom (needs `npm install`)
```

Needs Node 18+ for the dev server and tests. Build with `npm run build` before serving or running an individual test. The game itself is static files, so any static host works with `dist/` included. ES modules do not load from `file://`, so open it through a server.

## How to play

- **Goal:** hold 15 of 24 territories (60%), or be the last banner standing. The game also ends after 80 rounds (most land wins).
- **Turn:** collect gold (territory income, +2 per fully owned region, +2 catch-up if you are far behind). Then recruit and move/attack in any order, then **End turn**.
- **Moving and attacking:** click one of your territories, then a highlighted neighbour. Gold dots on the map mark territories with troops that can still move. Troops that moved, arrived or were just recruited-and-moved are *locked* until your next turn, and one unit always stays behind.
- **Units:** Infantry (3g), Cavalry (5g, fast), Artillery (6g, range 3). Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.
- **Battles:** (played out, or auto-resolved if you chose that when starting the game) each unit type is a stack on an 8x6 grid. Move, then attack once per stack. Forest = takes less damage, hill = deals more, water blocks, fortress = defender takes less. Melee targets strike back. 8 rounds, then the attacker withdraws. You can retreat (10% losses) or auto-resolve.
- **Citadel Raid** (fortress targets): play it for a bonus. Perfect run = instant capture, finished = defenders -30%, failed = your troops -15%. Skipping costs nothing.
- **Rail Dash** (railway targets): play it to seize gold from the supply train (up to 8).
- **Events** (each new round, 60%): raiders, harvest, drought, deserters, travelling merchant, storm (no cavalry), volunteers.

Controls in mini-games: Space / Up to jump, X / Enter to attack, or the on-screen buttons on touch devices.

## Project layout

```
index.html, sandbox.html, css/style.css
src/shared/      pure game logic, no DOM: runs in browser, Node, Cloudflare Workers
  rules.ts         authoritative state machine: applyAction(state, action)
  battle.ts        tactical battle engine + battle AI
  minigames.ts     deterministic runner sim (client plays, authority replays inputs)
  ai.ts            strategic AI (AI seats, neutral garrisons, tests)
  data.ts          units, territories, regions, events, colours  <- re-theme here
  mapgen.ts        territory shapes + adjacency, derived deterministically
  rng.ts           seeded RNG and hashing
  testbench.ts     run battles / mini-games in isolation (used by sandbox, CLIs, tests)
  gamedef.ts       GameDefinition adapter: validate/apply/outcome/serialize/digest + replay
  crypto.ts        ECDSA identities, sign/verify (WebCrypto)
  protocol.ts      wire message validators, intent/step signing payloads
  room-core.ts     relay room logic (auth, routing, limits), used by the Durable Object
  seal.ts          ECDH + AES-GCM helpers
src/client/      browser only; TypeScript sources compile to dist/client/*.js
  main.ts          UI controller (setup, panels, dialogs, AI loop)
  session.ts       LocalSession; the seam where online play plugs in
  net/             host-session.ts (authority), remote-session.ts (client), transport.ts (loopback),
                   relay.ts (RoomClient + relay transports), signal.ts (encrypted signalling),
                   webrtc.ts (data channel link), fallback.ts (relay-first, WebRTC upgrade)
  mapView.ts, battleView.ts, minigameView.ts, overlays.ts
  sandbox.ts       sandbox page controller
worker/          Cloudflare Worker + Room Durable Object (relay only, no game rules); see worker/README.md
wrangler.toml    Worker config
tools/           dev server and headless tests (run against dist/)
docs/            BANNER_WARS_GUIDE.md (design), NETWORKING.md (host-authoritative WebRTC/WebSocket plan),
                 REFERENCE_checkers_MULTIPLAYER_ARCHITECTURE.md (your existing platform doc)
```

## Design choices worth knowing

- **Rules are separate from the UI.** The client only calls `session.dispatch(action)`. Online play = a `RemoteSession` with the same interface (see `docs/NETWORKING.md`).
- **Deterministic everything.** State carries its own RNG; the map is built with integer hashing (no `Math.sin`), so every peer derives identical adjacency. Mini-games are verified by replaying recorded inputs.
- **Factions are just colours.** Names, terrain, events and art live in `data.js` and the views, so a historical or other theme can be added later without touching the rules.

## Testing a battle or a mini-game on its own

Open **http://localhost:5173/sandbox.html** (after `npm start`) to run any battle or either mini-game in isolation, with the real views and engines: choose units, terrain, fortress, seed and who controls each side, play it, auto-resolve it, or run statistics over many seeds. Command-line equivalents: `npm run bench:battle`, `npm run bench:minigame`. Details in `docs/TESTING.md`.

## Auto-resolved battles

When you start a game you can pick **Auto-resolve every battle**. The engine plays the tactical battles for everyone (deterministically, so online games stay in sync); mini-game bonuses still apply.

## Play modes

The network layer is game-agnostic and mode-aware: `HostSession`/`RemoteSession` implement `LogSync` (turn-based) for any `GameDefinition`, and refuse other modes. Real-time and "automatic" (timers, AI takeover, async/persistent games) are designed in `docs/NETWORKING.md` section 8.

## TypeScript status

The TypeScript sources compile to JavaScript with `npm run build`, which currently uses `--noCheck` to emit runnable modules. `npm run typecheck` reports outstanding type errors in the refactor; this is tracked work, so the project is not yet fully typechecked. See [AGENTS.md](AGENTS.md) for repository conventions.

## Known limits of Milestone 1

- The browser UI is still hot-seat and AI only. Host/client sessions, the signed protocol, the Cloudflare relay Room and the WebRTC upgrade with relay fallback are built and tested, but there is no lobby UI yet and nothing is deployed.
- One attacker per battle; cavalry has no double move on the map (it is faster in battles).
- Rail Dash rewards gold only (income blocking is not implemented).
- The AI is basic: it recruits on borders, attacks when clearly stronger and skips mini-games.
- Art is procedural canvas drawing and there is no sound yet.

## Next

Milestone 2 (networking), then polish: audio, animations, AI quality, spectators. See `docs/`.
