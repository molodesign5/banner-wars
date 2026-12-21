# Banner Wars (Milestone 1: hot-seat prototype)

An original turn-based conquest game for **2 to 6 players** in the browser: a Risk-style map, turn-based tactical battles, two action mini-games and random events. No build step, no dependencies.

## Run it

```
npm start            # or: node tools/serve.js   -> http://localhost:5173
npm test             # engine tests + network tests (npm run test:rules / test:net to run one)
```

Needs Node 18+ only for the dev server and tests. The game itself is static files, so any static host works (`python -m http.server`, Cloudflare Pages with no build command and output directory `/`, ...). ES modules do not load from `file://`, so open it through a server.

## How to play

- **Goal:** hold 15 of 24 territories (60%), or be the last banner standing. The game also ends after 80 rounds (most land wins).
- **Turn:** collect gold (territory income, +2 per fully owned region, +2 catch-up if you are far behind). Then recruit and move/attack in any order, then **End turn**.
- **Moving and attacking:** click one of your territories, then a highlighted neighbour. Gold dots on the map mark territories with troops that can still move. Troops that moved, arrived or were just recruited-and-moved are *locked* until your next turn, and one unit always stays behind.
- **Units:** Infantry (3g), Cavalry (5g, fast), Artillery (6g, range 3). Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.
- **Battles:** each unit type is a stack on an 8x6 grid. Move, then attack once per stack. Forest = takes less damage, hill = deals more, water blocks, fortress = defender takes less. Melee targets strike back. 8 rounds, then the attacker withdraws. You can retreat (10% losses) or auto-resolve.
- **Citadel Raid** (fortress targets): play it for a bonus. Perfect run = instant capture, finished = defenders -30%, failed = your troops -15%. Skipping costs nothing.
- **Rail Dash** (railway targets): play it to seize gold from the supply train (up to 8).
- **Events** (each new round, 60%): raiders, harvest, drought, deserters, travelling merchant, storm (no cavalry), volunteers.

Controls in mini-games: Space / Up to jump, X / Enter to attack, or the on-screen buttons on touch devices.

## Project layout

```
index.html, css/style.css
src/shared/      pure game logic, no DOM: runs in browser, Node, Cloudflare Workers
  rules.js         authoritative state machine: applyAction(state, action)
  battle.js        tactical battle engine + battle AI
  minigames.js     deterministic runner sim (client plays, authority replays inputs)
  ai.js            strategic AI (AI seats, neutral garrisons, tests)
  data.js          units, territories, regions, events, colours  <- re-theme here
  mapgen.js        territory shapes + adjacency, derived deterministically
  rng.js           seeded RNG and hashing
  gamedef.js       GameDefinition adapter: validate/apply/outcome/serialize/digest + replay
  crypto.js        ECDSA identities, sign/verify (WebCrypto)
  protocol.js      wire message validators, intent/step signing payloads
src/client/      browser only
  main.js          UI controller (setup, panels, dialogs, AI loop)
  session.js       LocalSession; the seam where online play plugs in
  net/             host-session.js (authority), remote-session.js (client), transport.js (loopback)
  mapView.js, battleView.js, minigameView.js
tools/           dev server and headless tests
docs/            BANNER_WARS_GUIDE.md (design), NETWORKING.md (host-authoritative WebRTC/WebSocket plan),
                 REFERENCE_checkers_MULTIPLAYER_ARCHITECTURE.md (your existing platform doc)
```

## Design choices worth knowing

- **Rules are separate from the UI.** The client only calls `session.dispatch(action)`. Online play = a `RemoteSession` with the same interface (see `docs/NETWORKING.md`).
- **Deterministic everything.** State carries its own RNG; the map is built with integer hashing (no `Math.sin`), so every peer derives identical adjacency. Mini-games are verified by replaying recorded inputs.
- **Factions are just colours.** Names, terrain, events and art live in `data.js` and the views, so a historical or other theme can be added later without touching the rules.

## Known limits of Milestone 1

- The browser UI is still hot-seat and AI only. The host/client sessions and signed protocol are built and tested over an in-memory transport, but no real transport (WebRTC, WebSocket relay) or lobby UI exists yet.
- One attacker per battle; cavalry has no double move on the map (it is faster in battles).
- Rail Dash rewards gold only (income blocking is not implemented).
- The AI is basic: it recruits on borders, attacks when clearly stronger and skips mini-games.
- Art is procedural canvas drawing and there is no sound yet.

## Next

Milestone 2 (networking), then polish: audio, animations, AI quality, spectators. See `docs/`.
