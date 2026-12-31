# Banner Wars: Pack-Configurable Board-Game Flow Specification

Architecture and AI-ready implementation plan for turning **Banner Wars** (`molodesign5/banner-wars`) into a configurable board-game flow engine covering turn phases, per-turn action cadence (on both `mapView` and `battleView`), Catan-style pre-game map building and unit placement, classic board-game mechanics, and end-game scoring.

---

## 1. Design Principles & Complexity vs. Reusability Trade-Offs

Keep the state machine declarative and deterministic so every peer, replay log, and headless test computes identical digests from `state.rng` and plain JSON state.

| Concern | Put in Pack JSON (`data.flow`) | Put in Pack Rules (`rules/*.js`) | Keep Fixed in Engine (`src/shared/engine/`) | Why (Trade-Off) |
| --- | --- | --- | --- | --- |
| Turn phase order & names | Yes (`phases[]` array) | Optional `canEnter` / `onExit` hook | Generic phase cursor & phase-advance barrier | Data-driven ordering covers 90% of board games without writing new state machines. |
| Turn cadence (`all` vs `single` vs `simultaneous`) | Yes (`cadence` per phase) | No | Action counter, seat rotation, commit barrier | Keeps networking (`HostSession` / `RemoteSession`) and replay validation uniform. |
| Pre-game setup steps (hex drafting + placement) | Yes (`setupSteps[]` array) | Tile adjacency / legality rules | Draft pool, snake/round-robin turn order | Avoids hardcoding Catan setup while keeping map topology deterministic. |
| Classic mechanics (trading, fog, upkeep, dice/cards) | Feature flags & numeric tables | Custom resolver hooks | Deterministic RNG & ledger mutations | Simple numeric toggles stay easy to edit in `rules.html`; complex logic stays readable JS. |
| End-game triggers & tie-breakers | Yes (`endConditions[]`, `scoring[]`) | Optional custom victory predicate | Game termination & digest finalization | Lets packs mix territory cap, victory points, elimination, and round limits cleanly. |

### Hard Invariants
1. **Plain JSON state only:** Never store functions, class instances, `Map`, or `Set` on `st` (map state) or `b` (battle state).
2. **Pack split preserved:** Keep `registerPack(data, rules)` separated so `structuredClone` and pack hashing operate strictly on plain JSON `data` plus `rulesVersion` (hashed across `rules/*.js`).
3. **Zero hidden randomness:** Every shuffle, draft pool draw, event roll, and combat variance call uses `st.rng` or `b.rng` (integer hashing only, no `Math.sin` or `Math.random`).
4. **Network compatibility:** Simultaneous phases (`cadence: 'simultaneous'`) commit actions into a pending map keyed by seat ID and reveal/apply in canonical seat order once all active seats submit `END_PHASE` (keeping `LogSync` deterministic).

---

## 2. Pre-Requisites (Before Starting Milestones)

Complete these baseline conditions first so phase changes do not tangle with legacy hardcoded code:

1. **Pack separation complete:** `registerPack(data, rules)` accepts JSON `data` and JS `rules` separately, with a test verifying `rulesVersion` bumps whenever `packs/<id>/rules/*.js` changes.
2. **Single UI data lookup:** `main.js`, `mapView.js`, `battleView.js`, and `sandbox.js` read pack config through `packFor(state).data` instead of importing hardcoded `classic` constants.
3. **Single hex adjacency source:** Both `setup.js` and `mapView.js` share the same deterministic hex coordinate helper (`src/shared/engine/hex.js`).
4. **SVG sprite overrides active:** `src/client/sprites.js` keeps built-in inline SVG defaults and loads pack `.svg` overrides via `store.loadOverrides(pack.data.visuals?.svgs)`.
5. **Baseline test harness green:** `npm test` and `npm run test:bench` pass, with a default `base` pack flow configuration that reproduces existing Milestone 1 behavior (freeform recruit + move/attack in any order, `all` actions per seat, auto-generated 24-territory map, 15/24 territory cap or 80 rounds).

---

## 3. Declarative Pack Flow Schema (`data.flow`)

Add a `flow` block inside each pack's JSON configuration (merged with `base` defaults when a child pack uses `extends: 'base'`).

```json
{
  "flow": {
    "setupSteps": [
      {
        "id": "build_map",
        "view": "map",
        "order": "snake",
        "allowedActions": ["PLACE_HEX"],
        "quotaPerTurn": 1,
        "pool": {
          "plain": 7,
          "forest": 5,
          "hill": 4,
          "river": 3,
          "railway": 3,
          "fortress": 2
        }
      },
      {
        "id": "place_units",
        "view": "map",
        "order": "snake",
        "allowedActions": ["PLACE_INITIAL_UNIT"],
        "quotaPerTurn": 1,
        "unitsPerPlayer": { "infantry": 4, "cavalry": 1 }
      }
    ],
    "mapTurn": {
      "seatOrder": "round_robin",
      "phases": [
        {
          "id": "buy",
          "label": "Recruitment",
          "cadence": "simultaneous",
          "actionBudget": null,
          "allowedActions": ["RECRUIT", "BUILD", "TRADE_BANK"]
        },
        {
          "id": "move",
          "label": "Maneuver",
          "cadence": "round_robin",
          "actionBudget": 1,
          "allowedActions": ["MOVE"]
        },
        {
          "id": "combat",
          "label": "Assault",
          "cadence": "round_robin",
          "actionBudget": "all",
          "allowedActions": ["ATTACK", "PLAY_MINIGAME", "SKIP_MINIGAME"],
          "deferredResolution": true
        }
      ]
    },
    "battleTurn": {
      "seatOrder": "alternating",
      "maxRounds": 8,
      "phases": [
        {
          "id": "battle_move",
          "label": "Positioning",
          "cadence": "alternating",
          "actionBudget": 1,
          "allowedActions": ["BATTLE_MOVE", "BATTLE_PASS", "BATTLE_RETREAT"]
        },
        {
          "id": "battle_strike",
          "label": "Engagement",
          "cadence": "alternating",
          "actionBudget": "all",
          "allowedActions": ["BATTLE_ATTACK", "BATTLE_ABILITY", "BATTLE_PASS", "BATTLE_RETREAT"]
        }
      ]
    },
    "classicOptions": {
      "turnOrderBid": false,
      "upkeepPerUnit": { "infantry": 0, "cavalry": 0, "artillery": 0 },
      "bankTradeRatio": 0,
      "playerTrading": false,
      "fogOfWar": "none",
      "eventCardsDeck": false,
      "reinforceBonusMode": "region_majority"
    },
    "endGame": {
      "conditions": [
        { "type": "territory_ratio", "ratio": 0.6 },
        { "type": "last_standing" },
        { "type": "max_rounds", "rounds": 80 },
        { "type": "victory_points", "target": 0 }
      ],
      "scoring": [
        { "metric": "territories", "weight": 1 },
        { "metric": "fortresses", "weight": 2 },
        { "metric": "buildings", "weight": 1 },
        { "metric": "gold_per", "divisor": 10, "weight": 1 }
      ],
      "tieBreakers": ["victory_points", "territories", "total_units", "gold"]
    }
  }
}
```

### Configuration Field Reference

1. **`cadence` values (shared across `mapTurn` and `battleTurn`):**
   - `'all_in_turn'`: Active seat completes every phase in `phases[]` before the next seat starts phase 0 (classic Risk turn).
   - `'round_robin'`: All seats execute phase `i` one seat at a time before advancing to phase `i + 1`.
   - `'simultaneous'`: All active seats submit actions for phase `i` at the same time; once every seat emits `END_PHASE`, queued orders resolve deterministically in seat order (or via `rules.turn.resolveSimultaneous`).
   - `'alternating'`: Used inside `battleTurn` so attacker and defender interleave actions cleanly.
2. **`actionBudget` values:**
   - `'all'` or `null`: Unlimited legal actions until the player sends `END_PHASE`.
   - Positive integer `N` (e.g. `1`): Player performs up to `N` actions, then the engine automatically advances to the next seat (or next phase when all seats have acted). Players can still send `END_PHASE` early to pass.
3. **`order` values in `setupSteps[]`:**
   - `'round_robin'`: `0, 1, 2, 0, 1, 2, ...`
   - `'snake'`: `0, 1, 2, 2, 1, 0, 0, 1, 2, ...` (standard Catan fairness so the last seat places twice in a row).
   - `'simultaneous'`: Every seat picks at once; collisions resolve deterministically using `st.rng`.

### Runtime State Cursor (`st.cursor` and `b.cursor`)

```json
{
  "stage": "setup | main | battle | minigame | gameover",
  "stepIndex": 0,
  "phaseIndex": 0,
  "round": 1,
  "activeSeat": 0,
  "actionsUsed": 0,
  "snakeDir": 1,
  "readySeats": [],
  "pendingOrders": {}
}
```

Keep `b.cursor` in the exact same shape (without `setup` / `minigame` stages) so one helper module `src/shared/engine/flowCursor.js` advances both `mapView` and `battleView`.

---

## 4. Detailed Feature Specifications

### 4.1 Multi-Phase Turns on Map & Battle Views
- **Simultaneous buying (`buy` phase):** Deduct gold immediately from the submitting seat's draft budget inside `st.cursor.pendingOrders[seatId]` so a seat cannot overspend, while hiding unrevealed orders from opponents until all seats send `END_PHASE`. On barrier completion, apply recruits and buildings in ascending seat order and emit a single phase-transition event.
- **Deferred combat (`deferredResolution: true`):** During `combat`, players declare `ATTACK` orders targeting adjacent hexes. When the phase closes, resolve declared attacks in pack-defined priority order (`rules.battle.attackOrder`, defaulting to seat order then territory ID). If two players attack each other across the same edge, optionally trigger a meeting engagement in the middle.
- **Battle phases:** Inside `battleView`, configuring `battle_move` (`actionBudget: 1`) followed by `battle_strike` (`actionBudget: 'all'`) lets players maneuver one stack per turn (chess/skirmish pace) instead of moving and attacking with every stack at once.

### 4.2 Per-Turn Action Budget (`all` vs. `1` Action Then Pass)
- `applyAction` checks `phase.allowedActions.includes(action.type)` before calling the pack handler.
- Meta-actions (`END_PHASE`, `BATTLE_PASS`, `BATTLE_RETREAT`, `SKIP_MINIGAME`) are always permitted during their corresponding stage so a player can never soft-lock when no legal move exists.
- When `actionBudget` is a positive integer and `st.cursor.actionsUsed >= phase.actionBudget`, `flowCursor.advance(state, flowSection)` automatically moves to the next eligible seat (skipping eliminated seats or seats with zero legal actions when `autoSkipEmpty: true`).

### 4.3 Pre-Game Setup: Hex Map Building + Unit Placement
1. **Step 1 (`build_map`):**
   - Initialize `st.setupPool` from `step.pool` (terrain counts matching total hex slots).
   - Valid target coordinates come from `rules.movement.validHexSlots(st)` (default: connected axial hex ring around `(0, 0)` where every new hex touches at least one already-placed hex after the first tile).
   - Action `PLACE_HEX { q, r, terrain, rotation }` decrements `st.setupPool[terrain]`, writes the hex into `st.territories`, updates deterministic adjacency via `hex.js`, and rotates `activeSeat` using `step.order` (`snake` by default).
   - Optional pack rule: forbid adjacent `fortress` or `river` hexes unless connected along matching `rotation` edges.
2. **Step 2 (`place_units`):**
   - Initialize `st.setupUnits[seatId]` from `step.unitsPerPlayer`.
   - Action `PLACE_INITIAL_UNIT { territoryId, unitType, count }` claims an unowned hex (or reinforces an already-owned hex once all claimable hexes are taken), decrements `st.setupUnits[seatId][unitType]`, and advances `activeSeat` in `snake` order.
   - Once all setup pools reach zero, transition `st.cursor.stage` from `'setup'` to `'main'`, run `rules.turn.onGameStart(st)`, and enter phase `0` of round `1`.

### 4.4 Classic Board-Game Options (Optional Pack Toggles)
Keep every item opt-in (`false` / `0` / `'none'` in `base`) so existing rules remain uncluttered:
- **Turn-order bidding / initiative track (`turnOrderBid`):** Players spend gold or pick initiative tokens at round start to determine who acts first in `round_robin` phases.
- **Unit upkeep (`upkeepPerUnit`):** Deduct per-unit gold at round start; shortfall triggers deterministic disbanding via `rules.turn.onUpkeepShortfall`.
- **Bank & port trading (`bankTradeRatio`, `playerTrading`):** Exchange surplus resources or gold with the bank (e.g. `4:1` default, `3:1` on `railway` hexes, `2:1` on matching specialty hexes) or post deterministic trade offers during `buy`.
- **Event card deck (`eventCardsDeck`):** Replace independent 60% round rolls with a shuffled finite deck stored in `st.eventDeck` (reshuffled via `st.rng` when empty) for classic board-game card counting.
- **Fog of war (`fogOfWar`):** `'none'`, `'counts_hidden'` (show owner color, mask exact enemy stacks beyond adjacent hexes), or `'unexplored'` (mask non-adjacent tiles). Filter state per viewer in session projection without mutating authoritative `st`.
- **Supply line / region majority (`reinforceBonusMode`):** `'full_region'` (current rule: own every hex in region), `'region_majority'` (hold strictly more than half), or `'connected_capital'` (units recruit only on hexes linked to a owned `fortress`).

### 4.5 End-Game Conditions & Victory-Point Scoring
- Evaluate `flow.endGame.conditions` after every state-changing action (and at round end for `max_rounds`). The first condition returning true ends the game and records `st.outcome.reason`.
- Supported condition types:
  - `territory_ratio`: Seat owns `>= Math.ceil(totalTerritories * ratio)`.
  - `last_standing`: Only one seat retains at least one territory.
  - `max_rounds`: `st.cursor.round > rounds`.
  - `victory_points`: Seat reaches `score >= target` (when `target > 0`), e.g. Catan-style race to 10 VP combining hexes, fortresses, buildings, and longest railway/river network.
  - `custom`: Calls `pack.rules.turn.checkEndGame(st)` if defined.
- Compute final standings with `flow.endGame.scoring`, then sort ties strictly along `flow.endGame.tieBreakers` (falling back to seat index only if every tie-breaker matches).

---

## 5. Implementation Milestones (AI Pickup Plan)

Execute one milestone per commit. Keep `npm test` green after every milestone.

### Milestone 1: Shared Flow Cursor & Schema Validation
- **Files:** `src/shared/engine/flowCursor.js` (new), `src/shared/packs/base/data.js`, `src/shared/validate.js`.
- **Tasks:**
  1. Add `flow` schema defaults to `base` reproducing current Milestone 1 behavior (`setupSteps: []`, single freeform `main` phase with `cadence: 'all_in_turn'`, `actionBudget: 'all'`).
  2. Implement `createCursor`, `canRunAction`, `recordAction`, and `advanceCursor` supporting `'all_in_turn'`, `'round_robin'`, `'simultaneous'`, `'alternating'`, and `'snake'`.
  3. Validate `data.flow` on pack registration (non-empty `phases`, valid `cadence`, positive integer or `'all'` for `actionBudget`, known action names).
- **Acceptance criteria:** Unit tests cover `all` vs `1` action budgets, snake order (`0,1,2,2,1,0`), empty-seat skipping, and unchanged `base` baseline digests.

### Milestone 2: Map Turn Phases & Simultaneous Barrier
- **Files:** `src/shared/engine/actions.js`, `src/shared/packs/base/rules/turn.js`, `src/shared/net/host-session.js`, `src/client/main.js`, `src/client/mapView.js`.
- **Tasks:**
  1. Gate `applyAction` through `flowCursor.canRunAction` and advance automatically when `actionBudget` is exhausted.
  2. Implement `pendingOrders` staging and deterministic flush on `END_PHASE` barrier for `cadence: 'simultaneous'` (including redacting unrevealed opponent orders in client view projection).
  3. Update HUD banner in `main.js` to display current phase label, remaining action budget (`1 / 1` or `Unlimited`), and waiting seats during simultaneous phases.
- **Acceptance criteria:** Headless test runs a 3-player game with `buy` (`simultaneous`) -> `move` (`round_robin`, budget `1`) -> `combat` (`round_robin`, budget `'all'`) over loopback `HostSession` + `RemoteSession` with identical final digests.

### Milestone 3: Battle View Phases & Action Cadence
- **Files:** `src/shared/engine/battleCore.js`, `src/shared/packs/base/rules/battle.js`, `src/client/battleView.js`, `src/client/sandbox.js`.
- **Tasks:**
  1. Attach `b.cursor` driven by `flow.battleTurn` using `flowCursor.js`.
  2. Enforce `battleTurn.phases` and `actionBudget` (`1` vs `'all'`) inside tactical combat and battle AI (`ai.js`).
  3. Expose phase and action-budget selectors in `sandbox.html` so custom battle flows can be tested in isolation.
- **Acceptance criteria:** `npm run test:bench` passes for both default `base` battles and a split `battle_move` (budget `1`) + `battle_strike` (budget `'all'`) test pack.

### Milestone 4: Pre-Game Map Building & Unit Placement

Implementation contract (keep base `setupSteps: []` and all existing base digests unchanged).

#### Test Pack Config (`setupTest`, extends `base`)
```json
{
  "id": "setupTest",
  "extends": "base",
  "flow": {
    "setupSteps": [
      { "id": "build_map", "view": "map", "order": "snake", "allowedActions": ["PLACE_HEX"], "quotaPerTurn": 1, "pool": { "plain": 7, "forest": 5, "hill": 4, "river": 3, "railway": 3, "fortress": 2 } },
      { "id": "place_units", "view": "map", "order": "snake", "allowedActions": ["PLACE_INITIAL_UNIT"], "quotaPerTurn": 1, "unitsPerPlayer": { "infantry": 4, "cavalry": 1 } }
    ]
  }
}
```

#### Action Payloads
- `PLACE_HEX`: `{ type, seat, q, r, terrain, rotation? }`. First hex at `(0,0)`; later hexes must be unoccupied axial neighbors of a placed hex with `max(|q|,|r|,|q+r|) <= 3`. `terrain` key in `st.setupPool` with count > 0 (decrement). `rotation` optional 0..5 (default 0). Reject without mutation if seat mismatch, wrong stage, action not allowed, slot occupied/out of range, or pool count <= 0.
- `PLACE_INITIAL_UNIT`: `{ type, seat, territoryId, unitType, count? }`. `territoryId` = `hex_${q}_${r}`. `count` defaults 1 and must be 1 when `quotaPerTurn === 1`. While any placed hex has `owner == null`, target must be unowned (claims it for seat + places units). Once all placed hexes owned, target must already be owned by seat (reinforce). All placed hexes claimable unless pack excludes terrain. No per-hex cap beyond remaining `st.setupUnits[seat][unitType]`. Reject without mutation on seat mismatch, disallowed action, or insufficient remaining count.

#### Turn & Cursor Transitions
- Initial: stage `setup`, stepIndex 0, round 1, activeSeat 0, snakeDir 1, actionsUsed 0, sum pool 24, setupUnits for seats 0..3 (5 each).
- build_map: 24 actions, activeSeat snake `[0,1,2,3,3,2,1,0,...]` (6 per seat).
- After action 24: advance stepIndex 0→1, reset activeSeat 0, snakeDir 1, actionsUsed 0.
- place_units: 20 actions, snake `[0,1,2,3,3,2,1,0,...]` (5 per seat; 20 owned hexes, 4 unowned).
- After action 44: set setupPool/setupUnits null, cursor stage `main`, stepIndex 0, phaseIndex 0, round 1, activeSeat 0, actionsUsed 0, then call `rules.turn.onGameStart(st)`.

#### Digest Tests (4e)
1. Fixed seed + 44-action log twice → identical digest + JSON round-trip equality.
2. Swap two legal terrain choices → different digest.
3. 2-player mini-case: 2 hexes + 2 units/player (4 PLACE_INITIAL_UNIT) verifies actions 3&4 reinforce already-owned hexes once no unowned hexes remain.
4. Record setupTest post-setup digest as a new named entry in `tools/baseline-test.mjs` without altering existing base digests.

#### Submilestones
- **4a:** Setup state & cursor wiring (empty setupSteps skips to main; reset on transitions).
- **4b:** Hex placement & adjacency (first hex (0,0); slots within distance 3; rotation 0..5; deterministic IDs; canonical adj).
- **4c:** Initial unit placement (count 1 quota; unowned→owned claim; reinforce after all owned; all hexes claimable).
- **4d:** Map view & tray UI (auto-select first available; rotate via R/button; only show/dispatch when viewer controls activeSeat).
- **4e:** Validation, AI & baselines (deterministic bots via st.rng; new digest tests; no base digest changes).

#### Milestone 4a: Setup State & Cursor Wiring
- **Files:** `src/shared/packs/base/rules/turn.js`, `src/shared/engine/flowCursor.js`.
- **Tasks:**
  1. Initialize `st.setupPool`, `st.setupUnits`, and a `build_map`/`place_units` setup cursor when `flow.setupSteps` is non-empty.
  2. Wire `createCursor(..., 'setup')` and gate `applyAction` through `canRunAction` for setup actions.
  3. When `flow.setupSteps` is empty (as in base), skip stage `setup` and enter stage `main` directly so existing base digests stay identical.
  4. When stepping from `build_map` to `place_units`, reset `activeSeat: 0`, `snakeDir: 1`, and `actionsUsed: 0`.
  5. On transitioning to main (round 1, phase 0), set `st.setupPool = null` and `st.setupUnits = null` before calling `rules.turn.onGameStart(st)`.

#### Milestone 4b: Hex Placement & Adjacency
- **Files:** `src/shared/engine/hex.js`, `src/shared/tiles.js`, `src/shared/packs/base/rules/movement.js`.
- **Tasks:**
  1. Force the first hex at `(0, 0)`.
  2. For subsequent hexes, default `rules.movement.validHexSlots(st)` to empty axial neighbors adjacent to at least one placed hex within max distance 3 of `(0, 0)` (no radius cap if a pack overrides `validHexSlots`).
  3. Default rotation to `0` (0..5 integer) and keep edge-matching / forbidden-adjacency rules opt-in via pack hooks rather than active by default.
  4. Assign territory IDs deterministically and keep `st.adj` sorted canonically.
  5. Implement `PLACE_HEX` handler with validation against `st.setupPool`.

#### Milestone 4c: Initial Unit Placement
- **Files:** `src/shared/packs/base/rules/turn.js`, `src/shared/packs/base/rules/movement.js`.
- **Tasks:**
  1. Implement `PLACE_INITIAL_UNIT` handler with quota validation against `st.setupUnits`.
  2. Enforce `count === 1` whenever `step.quotaPerTurn === 1` (so `{ infantry: 4, cavalry: 1 }` runs 5 snake turns per seat).
  3. While any unowned claimable hex exists, `PLACE_INITIAL_UNIT` must target an unowned hex; once every claimable hex is owned, it may reinforce any hex owned by `activeSeat`.
  4. Treat all placed hexes (including fortress) as claimable unless a pack rule excludes a terrain type.
  5. No per-hex unit cap beyond remaining `st.setupUnits[seatId][unitType]`.
  6. Transition to `main` phase only when all starting units are placed.

#### Milestone 4d: Map View & Terrain Tray UI
- **Files:** `src/client/mapView.js`, `src/client/sprites.js`, `src/client/main.js`.
- **Tasks:**
  1. Auto-select the first terrain (in `build_map`) or unit type (in `place_units`) with count > 0 for the active seat.
  2. Support rotating the previewed hex in 0..5 steps via the R key or a compact rotate button in the tray.
  3. Only show ghost hex slots and dispatch `PLACE_HEX` / `PLACE_INITIAL_UNIT` when the local viewer controls `st.cursor.activeSeat`.
  4. Render a compact terrain/unit tray with remaining piece counts for the active seat.

##### 4d.1: Setup-aware map rendering
- **Files:** `src/client/mapView.js`, `src/client/main.js`.
- **Tasks:**
  1. When `st.cursor?.stage === 'setup'`, render placed hexes from `st.territories` using axial coords.
  2. Compute and draw ghost slots for valid placements (first hex (0,0); later: unoccupied neighbors within distance 3).
  3. Reuse `hexKey`/`axialToPixel` and camera fit for the growing map.

##### 4d.2: Terrain / unit tray
- **Files:** `src/client/main.js`, `src/client/mapView.js`.
- **Tasks:**
  1. Build a compact tray listing remaining `setupPool` terrains (build_map) or `setupUnits[activeSeat]` unit types (place_units).
  2. Auto-select the first entry with count > 0.
  3. Show remaining counts and disable exhausted entries.

##### 4d.3: Rotation controls
- **Files:** `src/client/main.js`, `src/client/mapView.js`.
- **Tasks:**
  1. Track `ui.setupRotation` in 0..5.
  2. Rotate preview on R key and on tray rotate button.
  3. Pass rotation to `PLACE_HEX` payload.

##### 4d.4: Click dispatch & active-seat gating
- **Files:** `src/client/main.js`, `src/client/mapView.js`.
- **Tasks:**
  1. On ghost slot click, dispatch `PLACE_HEX` with selected terrain and rotation.
  2. On placed hex click (place_units), dispatch `PLACE_INITIAL_UNIT` with selected unit type.
  3. Disable all setup interactions when `online?.seat != null && online.seat !== st.cursor.activeSeat`.

##### 4d.5: Integration & polish
- **Files:** `src/client/main.js`.
- **Tasks:**
  1. Hide normal turn UI (recruit/move/attack) during setup.
  2. Show setup progress (e.g., "12 / 24 hexes placed").
  3. Ensure transition to main re-renders full game UI.
  3. Add click handlers that dispatch `PLACE_HEX` / `PLACE_INITIAL_UNIT`.

#### Milestone 4e: Validation, AI & Baselines
- **Files:** `tools/baseline-test.mjs`, `tools/sim-test.mjs`, `src/shared/ai.js`.
- **Tasks:**
  1. Do not overwrite existing base baseline digests; keep base unchanged and add new seeded digest tests for a 4-player setup-enabled test pack (24 hexes + starting units in snake order).
  2. Add minimal deterministic bot selection for `PLACE_HEX` and `PLACE_INITIAL_UNIT` using `st.rng` so `tools/sim-test.mjs` can run full setup games headlessly.
  3. Verify `npm test` green with setup-enabled packs.

### Milestone 5: Classic Options, End-Game Scoring & Showcase Pack

Implementation contract (keep all options opt-in so base/setupTest digests stay identical).
- **Files:** `src/shared/packs/base/rules/turn.js`, `src/shared/packs/catanHybrid/` (new example pack), `src/shared/packs/index.js`, `tools/baseline-test.mjs`.
- **Tasks:**
  1. Implement `endGame.conditions` evaluation (`territory_ratio`, `last_standing`, `max_rounds`, `victory_points`, `custom`), weighted `scoring`, and `tieBreakers`.
  2. Implement opt-in `classicOptions` (`eventCardsDeck`, `bankTradeRatio`, `upkeepPerUnit`, `reinforceBonusMode`, `fogOfWar` projection filter).
  3. Add a readable showcase pack `packs/catanHybrid/` enabling snake map build, snake unit placement, simultaneous buying, 1-action movement, alternating 1-action battle phases, finite event deck, and 10-VP end condition.
- **Acceptance criteria:** `npm test` passes across all packs; `catanHybrid` plays end-to-end in local hot-seat and simulated online sessions without modifying engine files.
