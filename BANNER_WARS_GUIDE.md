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
- Damage is deterministic plus a small seeded random variance, so the server can verify it.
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

**Multiplayer handling:** the acting player plays the mini-game locally. See section 4.3 for how the server stays cheat-resistant.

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
| Client rendering | HTML5 **Canvas** (tactical battle, mini-games) + **SVG** (map) | No install, runs anywhere |
| Client code | **TypeScript** + Vite (or plain JS modules to keep it simple) | Fast dev loop |
| UI | Plain HTML/CSS overlays | Menus, lobby, HUD |
| Server | **Node.js** + **WebSocket** (`ws` or Socket.IO) | Real-time multiplayer |
| State | In memory per game room, optionally persisted to Redis or SQLite | Simple to start |
| Audio | Web Audio API with original, self-made or properly licensed tracks | Avoid copyright issues |
| Hosting | Any Node host (Fly.io, Render, a VPS) and static hosting for the client | Cheap |

---

## 4. Architecture

### 4.1 Authoritative Server
**Never trust the client.** The server owns the game state and validates every action:

```
Client --(action)--> Server --(validate, apply)--> new state --(broadcast)--> all Clients
```

- The client sends *intents* (`{type:"MOVE", from:"t1", to:"t2", units:5}`).
- The server checks turn order, adjacency, unit counts, and gold, then applies the change.
- The server broadcasts either the full state (simple, fine for this game size) or diffs.

### 4.2 Lobby and Rooms
- Create a room: get a 5-letter **room code**. Share the link.
- Players choose a banner color and name. The host sets: map, player count (2 to 6), turn timer, win condition, and whether AI fills empty slots.
- Reconnection: store a session token in `localStorage`, so players can rejoin a game after a refresh.

### 4.3 Mini-Game Anti-Cheat (Deterministic Replay)
Real-time mini-games run on the client, but the server must stay in control:
1. Server sends a **seed** and the mini-game ID.
2. The client runs the mini-game with a seeded RNG and a fixed timestep (e.g. 60 Hz).
3. The client uploads the **input log** (frame number plus key presses).
4. The server **replays the inputs** with the same simulation code (shared module) and computes the score.
5. The server applies the reward based on its own result.

This requires the mini-game logic to be a **pure, deterministic function** `simulate(seed, inputs) -> result`, shared between client and server.

### 4.4 Shared Code
Put game rules in a `/shared` package imported by both client and server:
- `rules.ts` (combat math, income, validation)
- `rng.ts` (seeded PRNG such as mulberry32)
- `minigames/` (deterministic simulations)

---

## 5. Suggested Project Structure

```
banner-wars/
├── shared/
│   ├── rules.ts
│   ├── rng.ts
│   ├── types.ts
│   └── minigames/
│       ├── citadelRaid.ts
│       └── railDash.ts
├── server/
│   ├── index.ts          # HTTP + WebSocket
│   ├── room.ts           # Room and turn state machine
│   ├── ai.ts             # Simple AI players
│   └── events.ts         # Random event engine
├── client/
│   ├── index.html
│   ├── main.ts
│   ├── ui/               # Lobby, HUD, dialogs
│   ├── map/              # SVG map rendering and input
│   ├── battle/           # Tactical grid renderer
│   ├── minigames/        # Canvas renderers and input
│   └── audio/
├── data/
│   ├── maps/world01.json
│   ├── events.json
│   └── units.json
└── README.md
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

**Milestone 2: Networking**
- Node server with WebSockets, rooms, and room codes.
- Move all rule validation to the server and sync state to clients.
- Turn timer and reconnection.

**Milestone 3: Tactical battles**
- Grid battle renderer and turn logic, terrain modifiers.
- Retreat and multi-attacker handling.

**Milestone 4: Mini-games**
- Build the deterministic Citadel Raid, then Rail Dash.
- Input recording and server replay verification.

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
- **Network tests:** simulate latency and disconnects.
- **Deploy:** build the client with Vite, serve it from the Node server (or a CDN), and run the server behind HTTPS (required for `wss://`).

---

## 11. Next Steps
1. Confirm the stack (TypeScript + Node + WebSocket is recommended).
2. Build **Milestone 1**: a playable hot-seat map prototype in one HTML file, which is a quick way to validate the feel.
3. Then add networking and move the logic to the server.

Ask for any milestone and I can generate the code, starting with a single-file HTML prototype of the strategic map.
