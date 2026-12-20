# Banner Wars: How to Build an Online HTML Strategy Game

An original, browser-based, turn-based conquest game for **2 to 6 players**. It mixes a Risk-like map, turn-based tactical battles, action mini-games, and random events.

> **Note on originality:** The game is inspired by the *genre* of classic map-conquest games, but all names, factions, art, music, and levels are original. Factions are neutral colored banners, so a historical or themed setting can be added later without changing the code.

---

## 1. Game Concept

Players each command a faction on a shared map of territories. On your turn you collect income, recruit, move armies, and attack. Combat is resolved on a small tactical grid. Taking a fortress or intercepting a supply train triggers an action mini-game. Between turns, random events shake things up.

**Win condition:** control a set percentage of territories (default 60%) or be the last faction standing.

---

## 2. Core Systems

### 2.1 Map and Territories
- The map is a graph: **nodes** are territories, **edges** are borders.
- Each territory has: `id`, `name`, `owner`, `income`, `maxGarrison`, `terrain` (plain, forest, hill, river), and optional `fortress` / `railway` flags.
- Territories are grouped into **regions**. Owning a whole region gives a bonus.
- Render as an SVG or canvas image with clickable polygons. Store the polygons in JSON so maps can be swapped.

```json
{
  "territories": [
    { "id": "t1", "name": "Ashford", "income": 2, "terrain": "plain",
      "fortress": false, "neighbors": ["t2", "t5"], "region": "north" }
  ],
  "regions": [{ "id": "north", "bonus": 3 }]
}
```

### 2.2 Turn Structure (Strategic Layer)
Each player's turn has these phases:
1. **Event phase:** a random event may trigger (see 2.5).
2. **Income:** sum territory income plus region bonuses.
3. **Recruit:** spend gold on units placed in owned territories.
4. **Move and attack:** move armies to adjacent territories. Moving into an enemy territory starts a battle.
5. **End turn:** the next faction plays.

Use a configurable turn timer (for example 90 seconds) to keep online games moving. An AFK player's turn is auto-skipped.

### 2.3 Armies and Units
Three unit types keep it simple and balanced (rock-paper-scissors):

| Unit | Strong vs | Weak vs | Notes |
|---|---|---|---|
| Infantry | Artillery | Cavalry | Cheap, holds ground |
| Cavalry | Infantry | Artillery | Fast, can move 2 tiles |
| Artillery | Cavalry | Infantry | Ranged, fragile |

### 2.4 Tactical Battles (Turn-Based)
Triggered when an army enters an enemy territory.
- A small grid (8x6) is generated from the territory's terrain.
- The attacker and defender alternate turns. Each unit can **move** and then **act** (attack or hold).
- Terrain modifiers: forest gives defense, hills give range, rivers block cavalry.
- Damage is deterministic plus a small seeded random variance, so the host can verify it.
- Win by eliminating the enemy or holding the center objective for 3 turns.
- A **retreat** option sends the loser back with a casualty penalty.
- Multiple attackers on one territory: resolve sequentially, with the defender keeping surviving units.

### 2.5 Action Mini-Games
Short (30 to 60 second) real-time challenges that grant a **bonus**, not an outright win, so skill matters without overriding strategy.

| Trigger | Mini-game | Gameplay | Reward |
|---|---|---|---|
| Attacking a territory with a fortress | **Citadel Raid** | Side-scrolling run across the walls, dodging obstacles and defeating guards | Start the tactical battle with the defender weakened, or capture the fort instantly on a perfect run |
| Moving through a railway territory | **Rail Dash** | Jump across moving train cars, avoid hazards, reach the cargo car | Steal gold from the train or block the owner's income for a turn |
| (Optional) Defending | **Hold the Line** | Simple reaction/timing defense | Reduces attacker bonus |

**Multiplayer handling:** the acting player plays the mini-game locally. See section 4.3 for how the host stays cheat-resistant.

### 2.6 Random Events
Rolled at the start of each round (not each turn) from a weighted table. Examples:
- **Raiders:** a neutral force attacks a random weakly held territory.
- **Bumper Harvest / Drought:** +/- income for a region.
- **Deserters:** the largest army loses 10%.
- **Traveling Merchant:** every player may buy one special unit at a discount.
- **Storm:** no cavalry moves this round.

Events are data-driven (JSON), so adding new ones needs no new code:

```json
{ "id": "raiders", "weight": 3, "effect": "spawnNeutralAttack", "params": { "strength": 4 } }
```

---

## 3. Technology Stack

| Layer | Choice | Why |
|---|---|---|
| Client rendering | HTML5 **Canvas** (map, tactical battle, mini-games) | No install, runs anywhere |
| Client code | Plain ES modules (TypeScript optional later) | No build step needed |
| UI | Plain HTML/CSS overlays | Menus, lobby, HUD |
| Game authority | **The host player's browser** runs the shared rules | No game server to run or trust |
| Transport | **WebRTC data channels** first, **WebSocket relay** fallback | Low latency, works behind strict networks |
| Signalling / discovery | **Cloudflare Worker + Durable Object** (room codes, signalling, relay pipe) | Cheap, no game logic or game state on the server |
| State | In the host's memory, local snapshot for resume | Server is never the source of truth |
| Audio | Web Audio API with original, self-made or properly licensed tracks | Avoid copyright issues |
| Hosting | Cloudflare Pages (static client) | Free, HTTPS (required for WebRTC) |

---

## 4. Architecture

### 4.1 Host-authoritative model
**The server is not the source of truth. The host is.** One player (the host) runs the game state and rules in their browser; everyone else is a client:

```
Client --(action)--> Host --(validate with rules.js, apply)--> new state --(broadcast)--> all Clients
```

- Clients send *intents* (`{type:"MOVE", from:"t1", to:"t2", units:{...}}`).
- The host stamps the acting player from the **connection identity** (never from the message), validates turn order, adjacency, unit counts and gold with the shared rules, applies the change and broadcasts the new state (a full snapshot is about 10 KB, so no diffing is needed at first).
- The host also runs the turn timer and AI seats, and verifies mini-game results by replay (see 4.3).
- Clients can run the same deterministic rules to double-check each transition and flag a tampering host.

### 4.2 Connectivity: WebRTC first, WebSocket fallback
- **Star topology:** clients connect only to the host.
- **Cloudflare Room (Durable Object)** per room code does only discovery and signalling (SDP/ICE) and holds no game state.
- Each client tries a **WebRTC data channel** to the host. If it does not open in a few seconds (or drops), that client falls back to a **WebSocket relay through the Room**, which forwards opaque messages to the host. The host is still the authority; only the transport changes. Clients retry WebRTC in the background and upgrade.
- A TURN service covers strict NATs.
- Create a room, get a 5-letter room code and share the link. The host sets map, player count (2 to 6), turn timer, win condition and AI fill.
- Reconnection: a session token in `localStorage` lets a player rejoin; the host maps the token back to the seat.
- If the host disconnects: pause and wait for them (resume from a local snapshot). Later: **host migration** to a designated successor who holds a recent snapshot.

See `NETWORKING.md` for the full plan, protocol and trust model. It is aligned with the existing checkers multiplayer architecture (identity, Room Durable Object, encrypted signalling, TURN), with the host instead of the server as the authority.

### 4.3 Mini-Game Anti-Cheat (Deterministic Replay)
Real-time mini-games run on the acting player's client, but the host stays in control:
1. The host's state carries a **seed** and the mini-game ID.
2. The client runs the mini-game with a seeded RNG and a fixed timestep (60 Hz).
3. The client sends the **input log** (frame number plus key presses).
4. The host **replays the inputs** with the same simulation code (shared module) and computes the score.
5. The host applies the reward from its own result.

This needs the mini-game to be a **pure, deterministic function** `simulate(seed, inputs) -> result`, shared by all peers.

### 4.4 Shared Code
Game rules live in a `/shared` package with no DOM, imported by every peer:
- `rules.js` (state machine, income, validation), `battle.js`, `ai.js`
- `rng.js` (seeded PRNG), `mapgen.js` (deterministic map shapes and adjacency)
- `minigames.js` (deterministic simulations)

---

## 5. Suggested Project Structure

```
banner-wars/
├── src/
│   ├── shared/              # pure logic, runs on host and clients
│   │   ├── rules.js  battle.js  ai.js  minigames.js
│   │   ├── data.js  mapgen.js  rng.js
│   ├── client/
│   │   ├── main.js  session.js          # LocalSession / HostSession / RemoteSession
│   │   ├── mapView.js  battleView.js  minigameView.js
│   │   └── net/                         # (Milestone 2) transports
│   │       ├── webrtc.js  relay.js  fallback.js  signalling.js
├── worker/                  # (Milestone 2) Cloudflare Worker + Room Durable Object:
│   └── room.js              #   signalling, discovery, relay only; no game rules
├── tools/                   # dev server, headless tests
├── docs/
└── index.html, css/
```

---

## 6. Game State Model

```ts
type GameState = {
  id: string;
  phase: "lobby" | "event" | "recruit" | "move" | "battle" | "minigame" | "ended";
  round: number;
  activePlayer: string;
  players: Record<string, { name: string; color: string; gold: number; alive: boolean }>;
  territories: Record<string, { owner: string | null; units: Units }>;
  pendingBattle?: Battle;
  pendingMinigame?: { type: string; seed: number; player: string };
  log: string[];
};
```

Use an explicit **state machine** (`phase`) so invalid actions are rejected cleanly.

---

## 7. Development Roadmap

**Milestone 1: Local prototype (no network)**
- Load the map JSON, render it, select territories.
- Implement income, recruiting, movement, and *instant* combat (dice or simple formula).
- Hot-seat play for 2 to 6 players on one screen.

**Milestone 2: Networking (host-authoritative)**
- `HostSession` (runs the rules and broadcasts state) and `RemoteSession` (client), tested over an in-memory loopback transport.
- Cloudflare Room Durable Object: room codes, signalling and WebSocket relay only.
- WebRTC data channel per client with automatic WebSocket relay fallback.
- Lobby UI, seat assignment, reconnect tokens, turn timer, AI fill, pause when the host drops.

**Milestone 3: Tactical battles**
- Grid battle renderer and turn logic, terrain modifiers.
- Retreat and multi-attacker handling.

**Milestone 4: Mini-games**
- Build the deterministic Citadel Raid, then Rail Dash.
- Input recording and host replay verification.

**Milestone 5: Events and polish**
- Event engine and data table.
- Sound, animations, victory screen, game log.

**Milestone 6: Extras**
- AI players to fill empty slots.
- Alliances and diplomacy (optional).
- Theming system: faction names, art, and flavor text swapped via a JSON "theme pack" (this is where a historical or other setting can be added later).
- Spectator mode, replays, accounts and rankings.

---

## 8. Balancing Tips for More Than 2 Players
- **Snowballing:** give a catch-up income bonus to players with fewer than half of the average territories.
- **Dogpiling:** a "recently attacked" shield, or allow a defender to refuse a second battle in the same round.
- **Elimination:** let eliminated players spectate (or play a role such as controlling raiders).
- **Turn length:** with 6 players, keep tactical battles short, and let uninvolved players watch.
- **Randomized turn order** each round to reduce first-player advantage.

---

## 9. Art and Audio (Original Assets)
- Create your own flat-style or pixel-art sprites (Aseprite, Piskel, or Inkscape).
- Use CC0 libraries (Kenney.nl, OpenGameArt with compatible licenses) and **keep a credits file**.
- Compose or generate original music, or use properly licensed tracks. Don't imitate existing game soundtracks.

---

## 10. Testing and Deployment
- **Unit-test** `/shared` rules (combat, income, validation) with Vitest or Jest.
- **Simulation tests:** run thousands of AI-vs-AI games to find balance problems.
- **Network tests:** simulate latency, disconnects and WebRTC-to-relay fallback over loopback transports.
- **Deploy:** serve the static client from Cloudflare Pages (HTTPS is required for WebRTC) and deploy the Worker with the Room Durable Object for signalling and relay.

---

## 11. Next Steps
1. Confirm the stack (plain ES modules, host-authoritative WebRTC with WebSocket relay fallback on Cloudflare).
2. Build **Milestone 1**: a playable hot-seat map prototype in one HTML file, which is a quick way to validate the feel.
3. Then add networking: the host runs the shared rules and clients connect over WebRTC with a WebSocket relay fallback.

Ask for any milestone and I can generate the code, starting with a single-file HTML prototype of the strategic map.
