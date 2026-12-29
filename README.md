# Banner Wars (Milestone 1: hot-seat prototype)

An original turn-based conquest game for **2 to 6 players** in the browser: a Risk-style map, turn-based tactical battles, two action mini-games and random events. No build step, no dependencies.

## Run it

```
npm start            # or: node tools/serve.js   -> http://localhost:5173
npm test             # engine, network and relay tests (test:rules / test:net / test:relay to run one)
npm run test:bench   # test bench, auto-resolve mode, mini-game rewards inside real games
npm run test:rtc     # WebRTC upgrade/fallback against a failure-injecting fake
npm run test:worker  # optional: real Worker + Durable Object in workerd (needs `npm install`)
npm run test:webrtc  # optional: same stack over a real WebRTC implementation (werift)
npm run test:ui      # optional: game page, views and sandbox page in jsdom (needs `npm install`)
```

Needs Node 18+ only for the dev server and tests. The game itself is static files, so any static host works (`python -m http.server`, Cloudflare Pages with no build command and output directory `/`, ...). ES modules do not load from `file://`, so open it through a server.

## Type checking

`jsconfig.json` enables `checkJs`/`allowJs` for `src/`. Editors (and `npx tsc --noEmit -p jsconfig.json`) use the JSDoc on packs and their direct dependencies for type feedback. See `agent.md` for the repository guide.

## Deploy
    npx wrangler secret put SESSION_SECRET
    npx wrangler secret put METERED_API_KEY
    npm run deploy

## Local or online

The first page offers a local game (this screen, with computer players) or an online game (create a room, public list, invite link, quick match). Online play needs the Worker: `npm run dev` (see `worker/README.md`). `npm start` serves local games only.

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
  rules.js         authoritative state machine: applyAction(state, action)
  battle.js        tactical battle engine + battle AI
  minigames.js     deterministic runner sim (client plays, authority replays inputs)
  ai.js            strategic AI (AI seats, neutral garrisons, tests)
  packs/           rules packs: units, combat, terrain, events, map  <- variants go here (docs/VARIANTS.md)
  data.js          classic pack data as used by the browser UI
  mapgen.js        territory shapes + adjacency, derived deterministically
  rng.js           seeded RNG and hashing
  testbench.js     run battles / mini-games in isolation (used by sandbox, CLIs, tests)
  gamedef.js       GameDefinition adapter: validate/apply/outcome/serialize/digest + replay
  crypto.js        ECDSA identities, sign/verify (WebCrypto)
  protocol.js      wire message validators, intent/step signing payloads
  room-core.js     relay room logic (auth, routing, limits), used by the Durable Object
  seal.js          ECDH + AES-GCM helpers
src/client/      browser only
  main.js          UI controller (setup, panels, dialogs, AI loop)
  session.js       LocalSession; the seam where online play plugs in
  net/             host-session.js (authority), remote-session.js (client), transport.js (loopback),
                   relay.js (RoomClient + relay transports), signal.js (encrypted signalling),
                   webrtc.js (data channel link), fallback.js (relay-first, WebRTC upgrade)
  mapView.js, battleView.js, minigameView.js, overlays.js
  sandbox.js       sandbox page controller
worker/          Cloudflare Worker + Room Durable Object (relay only, no game rules); see worker/README.md
wrangler.toml    Worker config
tools/           dev server and headless tests
docs/            BANNER_WARS_GUIDE.md (design), NETWORKING.md (host-authoritative WebRTC/WebSocket plan),
                 REFERENCE_checkers_MULTIPLAYER_ARCHITECTURE.md (your existing platform doc)
```

## Design choices worth knowing

- **Rules are separate from the UI.** The client only calls `session.dispatch(action)`. Online play = a `RemoteSession` with the same interface (see `docs/NETWORKING.md`).
- **Deterministic everything.** State carries its own RNG; the map is built with integer hashing (no `Math.sin`), so every peer derives identical adjacency. Mini-games are verified by replaying recorded inputs.
- **Factions are just colours.** Names, terrain and events live in `packs/`, art in the views, so a historical or other theme can be added later without touching the rules.

## Testing a battle or a mini-game on its own

Open **http://localhost:5173/sandbox.html** (after `npm start`) to run any battle or either mini-game in isolation, with the real views and engines: choose units, terrain, fortress, seed and who controls each side, play it, auto-resolve it, or run statistics over many seeds. Command-line equivalents: `npm run bench:battle`, `npm run bench:minigame`. Details in `docs/TESTING.md`.

## Auto-resolved battles

When you start a game you can pick **Auto-resolve every battle**. The engine plays the tactical battles for everyone (deterministically, so online games stay in sync); mini-game bonuses still apply.

## Play modes

The network layer is game-agnostic and mode-aware: `HostSession`/`RemoteSession` implement `LogSync` (turn-based) for any `GameDefinition`, and refuse other modes. Real-time and "automatic" (timers, AI takeover, async/persistent games) are designed in `docs/NETWORKING.md` section 8.

## Known limits of Milestone 1

- The browser UI is still hot-seat and AI only. Host/client sessions, the signed protocol, the Cloudflare relay Room and the WebRTC upgrade with relay fallback are built and tested, but there is no lobby UI yet and nothing is deployed.
- One attacker per battle; cavalry has no double move on the map (it is faster in battles).
- Rail Dash rewards gold only (income blocking is not implemented).
- The AI is basic: it recruits on borders, attacks when clearly stronger and skips mini-games.
- Art is procedural canvas drawing and there is no sound yet.

## Next

Milestone 2 (networking), then polish: audio, animations, AI quality, spectators. See `docs/`.
