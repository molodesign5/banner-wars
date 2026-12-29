# Banner Wars: moving game rules into packs

Based on reading the attached sources and developer decisions. Nothing was run, so treat the findings as "check with a test first". `scripts/stage.mjs` and `sw.js` were not attached.

**Contents**
1. [Fix or decide first](#1-fix-or-decide-first)
2. [Target structure](#2-target-structure)
3. [Battle rules in the pack](#3-battle-rules-in-the-pack)
4. [Turns, movement, events, mini-game triggers](#4-turns-movement-events-mini-game-triggers)
5. [Adding a new pack](#5-adding-a-new-pack)
6. [Buildings on hexagons](#6-buildings-on-hexagons)
7. [Order of work](#7-order-of-work)
8. [Decisions log (Q1â€“Q6 & housekeeping)](#8-decisions-log-q1q6--housekeeping)
9. [Repository audit (2026-12-29)](#9-repository-audit-2026-12-29)

---

## 1. Fix or decide first

### 1.1 Likely bugs

| # | Finding | Where | Fix |
|---|---|---|---|
| B1 | **Auto-resolve can lock the game.** `finishBattle` always ends in phase `battleResult`. `showResult` never un-hides `#battleOverlay`, which is still hidden when no battle was played on screen. A human attacker then has no Close button. | `combatFlow.js`, `battleView.js` | Set `this.root.hidden = false` in `showResult`, or skip `battleResult` in auto mode. |
| B3 | `bench-test.mjs` expects an auto attack to end in `main`, `gameover` or `minigame`, not `battleResult`. It may pass only because of which attack comes first. | `tools/bench-test.mjs` | Decide B1 first, then test a battle with no mini-game. |

### 1.2 Refactoring blockers (with developer decisions applied)

| # | Finding | Why it matters | Resolution |
|---|---|---|---|
| R1 | The pack `hash` covers JSON only. | Once rules are code, two peers with different code pass the join check and only fail later with "Desync". | Include `rulesVersion` in the digest (`digest({ data, rulesVersion })`) and enforce it with a test that hashes every file under `packs/<id>/rules/*.js`. |
| R2 | `registerPack` runs `structuredClone` on the pack object. | `structuredClone` throws a `DataCloneError` whenever a JavaScript function is inside the cloned object (unlike plain JSON). | Split registration into `registerPack(data, rules)`: clone, merge, and hash `data` only; store `rules` by reference in a separate `Map`. |
| R3 | The UI reads `data.js`, which is hardcoded to `classic`. | A pack with a new or renamed unit crashes the battle panel (`UNITS[s.type].name`). | Remove the `classic` keyword and direct `data.js` imports from UI code; each pack provides its own `data.js`, and the UI reads `packFor(state).data`. |
| R4 | `buildSprites` ignores `sprites.json` and draws from inline SVGs inside `sprites.js` (which also had duplicate `hexTile` definitions). | `sprites.json` is intentionally kept as an admin file index, while packs still need per-pack SVG overrides without breaking inline defaults. | Keep inline SVGs as defaults in `sprites.js` (with duplicates removed), keep `sprites.json` as the admin index, and let packs override any sprite key with external `.svg` files via `store.loadOverrides(pack.data.visuals?.svgs)`. |
| R5 | `data.js`, `tiles.js` and `mapgen.js` call `getPack()` while loading. | Pack code importing the engine can create circular imports. | Invert the dependency: packs import pure engine helpers (`hex.js`, `rng.js`, `hash.js`) and never import the registry. Engine calls pack functions with `(state, ctx, api)` so packs can read and mutate state directly. |
| R6 | `protocol.js` imports `canonical` from `gamedef.js`, so the Worker pulls in the whole rules engine and every pack. | The relay server is only meant to connect players and hold no game rules. | Import `canonical` from `hash.js` instead (low priority). |
| R7 | `ADJ` (from `mapgen.js`, using x/y) is not the adjacency the game uses (`st.adj`, from a 5-column hex layout). `sim-test.mjs` checks `ADJ`. | Movement and building rules need one source of truth. | Delete `ADJ` and share one layout helper between `setup.js` and `mapView.js`. |

---

## 2. Target structure

**Principle: the engine owns *when* something happens and state invariants; the pack owns *what* happens (via hooks by default, with full-module replacement supported via `rules.overrides`).**

Rename the default pack directory from `classic` to `base` so the `classic` keyword disappears from imports and UI code:

```
src/shared/
  engine/              no game-specific rules
    actions.js         applyAction: clone, check turn, call the pack
    battleCore.js      grid, stacks, move, turn order (replaceable via rules.overrides)
    hex.js  rng.js  hash.js
  packs/
    index.js           registry: Map<id, { data, rules }>
    base/
      index.js         assembles data + rules
      data.js          exports merged pack JSON for UI and engine
      *.json           numbers, text, optional SVG override paths
      rules/
        battle.js      damage modifiers, abilities, battle end, battle AI
        turn.js        setup, income, turn and round start, win condition
        movement.js    what may move or attack where
        events.js      event operations
        minigames.js   triggers and rewards
        buildings.js   build checks, effects, and onCapture policy
      sprites/
```

A pack exports two separate objects so `structuredClone` never touches functions (R2):

```js
// packs/base/index.js
import data from './data.js';
import * as battle from './rules/battle.js';
import * as turn from './rules/turn.js';
import * as movement from './rules/movement.js';
import * as events from './rules/events.js';
import * as miniGames from './rules/minigames.js';
import * as buildings from './rules/buildings.js';

export default {
  data, // plain JSON: cloned, merged, hashed, editable
  rules: {
    battle,
    turn,
    movement,
    events,
    miniGames,
    buildings,
    overrides: {}, // optional full-module replacements (e.g. battleCore) for Option C -> B
  },
};
```

Conventions that keep it readable and safe:

- One file per topic, with small named functions.
- State stays plain JSON (no classes or functions inside `st` or `b`).
- Randomness comes only from `st.rng` or `b.rng` (no `Math.random` or `Date`).
- Pack files import pure engine utilities directly and receive state plus `api` helpers as arguments; they never import the pack registry.
- A child pack overrides with object spread, keeping every difference explicit.

### Version check for code (R1)

Include `rulesVersion` in the digest: `digest({ data, rulesVersion })`. Maintain `rulesVersion` in `manifest.json`, and add a test that hashes every `packs/<id>/rules/*.js` file and fails if any file changed without a bump. A child pack's digest includes its parent's `rulesVersion` chain.

Uploaded packs remain JSON-only and inherit their parent pack's code and hash; JavaScript rule modules live only in packs committed to the repository.

---

## 3. Battle rules in the pack

`battleCore.js` keeps default grid mechanics (and can be replaced wholesale via `pack.rules.overrides.battleCore` if a future pack needs Option B freedom). `rules/battle.js` holds damage modifiers, optional unit abilities, and battle AI scoring.

```js
// packs/base/rules/battle.js
// Each modifier returns a damage multiplier (1 = no effect). They apply in this order.
export const damageModifiers = [
  { id: 'weakInMelee', apply: c => c.has(c.att, 'weakInMelee') && c.distance === 1 ? c.mods.artilleryMeleeMult : 1 },
  { id: 'attackerTile', apply: c => c.tileMod(c.from, 'atkMod') },
  { id: 'defenderTile', apply: c => c.tileMod(c.def, 'defMod') },
  { id: 'fortress',     apply: c => c.def.side === 'D' && c.battle.fortress ? c.mods.fortressDefMult : 1 },
  { id: 'charge',       apply: c => !c.counter && c.has(c.att, 'charge') && c.att.moveDist >= c.mods.cavalryChargeMinDist ? c.mods.cavalryChargeMult : 1 },
  { id: 'counter',      apply: c => c.counter ? c.mods.counterMult : 1 },
];

export const abilities = {};            // self-contained per pack; unused in base
export function onTurnStart(battle) {}  // no-op in base
```

Design guardrails (magic and unit abilities stay self-contained per pack and are not developed in this pass):

- **Keep `calcDamage` free of random rolls and state mutations.** The battle AI calls it to score candidate moves.
- **Keep the multiplication order.** Reordering can alter rounding and break baseline digests.
- **Reserve one generic action shape,** `BATTLE_ABILITY { stack, ability, target }`, rather than one per ability. No-op when `pack.rules.battle.abilities[ability]` is absent.
- **Keep `aiAction` in the pack** so packs that add abilities can teach the battle AI how to use them.
- Consider a total cap on stacked bonuses (for example Â±30%) when designing custom packs.

---

## 4. Turns, movement, events, mini-game triggers

| Today | Moves to |
|---|---|
| `rules/setup.js` starting armies and ownership | `turn.setup` |
| `rules/turns.js` `computeIncome`, `beginTurn`, `newRound`, `checkWin`, `endByCap` | `turn.js` |
| `rules/actions.js` `doMove`, `doRecruit` checks, storm block | `movement.js` |
| `events.js` `EFFECTS` | `events.ops` |
| `actions.js` `queue.push('rail' / 'citadel')` | `miniGames.triggers` |
| `combatFlow.js` rewards, `minigames.js` `rewardOf` | `miniGames.games[id].apply` |
| `ai.js` (fortress factor `1.35` is hardcoded) | pack-supplied or pack-weighted AI |

```js
// packs/base/rules/movement.js
// Return an error message, or null when the move is allowed.
export function checkMove(ctx) {
  if (!ctx.adjacent) return 'Those territories are not adjacent.';
  if (ctx.st.modifiers.storm && ctx.sendsTrait('mounted')) return 'A storm grounds the cavalry this round.';
  return null;
}
```

```js
// packs/base/rules/minigames.js
export const triggers = [                       // order = play order
  { game: 'rail',    when: t => t.railway },
  { game: 'citadel', when: t => t.fortress },
];

export const games = {
  citadel: {
    title: 'Citadel Raid',
    apply({ attack, result, log }) {
      if (!result.completed) attack.attHpMult = 0.85;
      else if (result.hits === 0) attack.instant = true;
      else attack.defHpMult = 0.7;
    },
  },
  // rail: ...
};
```

- **Core invariants** (ownership, unit counts, leaving one unit behind) remain in the engine so a pack cannot drop them by accident.
- **Event operations and traits:** `validate.js` validates against `Object.keys(events.ops)` and the active pack's trait list rather than fixed constants.
- **Mini-games:** `simulate`, `rewardOf`, the sandbox, and the test bench accept the active pack. Client rendering in `minigameView.js` selects by `view` name. Shared deterministic seeds are accepted as-is for games among friends (Q5).
- **Text alignment:** Move titles and blurbs out of `MG_INFO` in `main.js` (which says `"Rail Dash"` while the log says `"Caravan Raid"`) into `miniGames.games[id]`.

---

## 5. Adding a new pack

### Step 1: create the folder

```
packs/frontier/
  index.js
  data.js
  manifest.json     { "id": "frontier", "version": 1, "rulesVersion": 1, "name": "Frontier", "extends": "base" }
  buildings.json    only what differs from base
  rules/buildings.js
```

```js
// packs/frontier/index.js
import base from '../base/index.js';
import manifest from './manifest.json' with { type: 'json' };
import buildingsData from './buildings.json' with { type: 'json' };
import * as buildings from './rules/buildings.js';

export default {
  data: { ...base.data, manifest, buildings: buildingsData },
  rules: { ...base.rules, buildings },
};
```

### Step 2: register it (two lines in `packs/index.js`)

```js
import frontier from './frontier/index.js';
registerPack(frontier.data, frontier.rules);   // after base
```

`registerPack(data, rules)` merges and clones `data` only, and stores `rules` unchanged by reference (R2).

### Step 3: offer it as an option (once)

| Place | Change |
|---|---|
| `main.js` `showSetup` | Populate a pack `<select>` from `listPacks()` and pass `pack` to `createGame`. |
| `index.html`, `home.js` `host()` | Add `#netPack` and pass `pack` in the `HostSession` config. `start()` converts it into id, version, and hash. |
| `worker/index.js` listing, `home.js` `refresh` | Carry and display the pack name. |
| `main.js`, `mapView.js`, `battle/*` | Replace direct `data.js` imports with `packFor(state).data` (R3). **Do this before showing the picker.** |
| `sprites.js` | Initialize `createSpriteStore()` with inline SVG defaults and apply `store.loadOverrides(pack.data.visuals?.svgs)` (R4). |
| `validate.js` | Check that required rule functions exist on `pack.rules`. |

Show a clear error message when a peer lacks the selected pack instead of `"Internal error"`. Also verify that `scripts/stage.mjs` and `sw.js` include new pack subdirectories.

---

## 6. Buildings on hexagons

Buildings work on both maps since both use hexagon coordinates (Q6). The first showcase pack pays with **gold only** (Q3), while using a generic `cost` map (`{ gold: 4 }`) so other packs can require additional resources without changing engine actions.

### Data (gold-only showcase)

```json
// buildings.json
{
  "palisade": {
    "name": "Palisade",
    "cost": { "gold": 4 },
    "terrain": ["plain", "forest", "hill"],
    "effects": { "defMult": 0.9 }
  },
  "watchtower": {
    "name": "Watchtower",
    "cost": { "gold": 6 },
    "terrain": ["hill", "forest"],
    "effects": { "atkMult": 1.08 }
  },
  "keep": {
    "name": "Keep",
    "cost": { "gold": 10 },
    "requires": ["palisade"],
    "effects": { "grants": "fortress" }
  }
}
```

### Rules & capture hook

```js
// packs/base/rules/buildings.js
// Q4: capture policy belongs to the pack. Default keeps buildings on the hexagon.
export function onCapture({ territory, rng, defs }) {
  return territory.buildings ?? [];
}

export function canBuild({ st, player, territory, buildingId, defs }) {
  const def = defs[buildingId];
  if (!def) return 'Unknown building.';
  if (def.terrain && !def.terrain.includes(territory.terrain)) {
    return `Cannot build ${def.name} on ${territory.terrain}.`;
  }
  const built = territory.buildings ?? [];
  if (built.includes(buildingId)) return `${def.name} is already built here.`;
  if (def.requires?.some(req => !built.includes(req))) {
    return `Missing prerequisite for ${def.name}.`;
  }
  for (const [res, amount] of Object.entries(def.cost ?? {})) {
    const have = res === 'gold' ? player.gold : (player.resources?.[res] ?? 0);
    if (have < amount) return `Not enough ${res}.`;
  }
  return null;
}
```

- **State:** Add `st.territories[id].buildings = []` (and optional `player.resources` when a pack defines non-gold resources) only when the pack enables buildings, keeping base digests unchanged.
- **Action:** `BUILD { territory, building }`. Checks phase, ownership, slot limit, and `buildings.canBuild(...)` through the signed intent pipeline. Distinct from `PLACE_TILE`, which adds a new hexagon.
- **Single lookup:** Route battles, mini-game triggers, AI, tooltips, and map rendering through `territoryTraits(st, id)` so a built Keep automatically grants `fortress` and triggers Citadel Raid.
- **UI:** Add a `"Build here"` list under `"Recruit here"`, plus an icon overlay on the hexagon.
- **AI:** Add a basic build priority so computer players do not fall behind.

---

## 7. Order of work

| Step | Work | Done when |
|---|---|---|
| 0 | Fix B1 and B3, R6, R7; remove duplicate root `NETWORKING.md` (keep `docs/NETWORKING.md`) | Tests pass; re-record baseline only for intended changes |
| 1 | Split `registerPack(data, rules)` (R2); add `rulesVersion` hash check (R1) | All baseline digests match |
| 2 | Move battle rules into `packs/base/rules/battle.js` | All baseline digests match |
| 3 | Move turn, movement, events, mini-games into `packs/base/rules/` | All baseline digests match |
| 4 | Remove `classic`-only UI imports (R3), wire `loadOverrides` in `sprites.js` (R4), add pack picker | A test pack with a 4th unit is playable in the browser |
| 5 | Add `BUILD`, `onCapture`, and the gold-only showcase pack on both hex maps | Replay and network tests pass with `BUILD`; base pack unchanged |
| 6 | Add rules-version test that verifies child pack digest includes parent `rulesVersion` chain | Test passes after version bump |

Move one topic per commit. `tools/baseline-test.mjs` covers AI play only, so add tests for human-only actions (tile placement, retreat, build).

Balance note: `TESTING.md` reports attackers winning an even 8 v 8 about 85% of the time. Tune that before stacking extra bonuses on top.

---

## 8. Decisions log (Q1â€“Q6 & housekeeping)

| # | Question | Decision |
|---|---|---|
| Q1 | How much may a pack change? | **C (hooks by default, whole-module replacement allowed via `rules.overrides`)**, keeping a clean path to **B** whenever a pack needs full control. |
| Q2 | What should magic look like? | **B (unit abilities with mana)**, kept self-contained inside packs that use it; no implementation in this refactor. |
| Q3 | Which resources pay for buildings? | Pack-dependent, starting with **A (gold only)** as the first showcase pack while keeping a generic `cost` map for multi-resource packs later. |
| Q4 | What happens to buildings on capture? | **A (stay with the hexagon)** by default, routed through `buildings.onCapture(...)` so each pack decides its own capture rule. |
| Q5 | Mini-games solvable from shared seed | **A** â€” accept shared seeds for games among friends. |
| Q6 | Should buildings work on both maps? | **Yes** â€” both maps use hexagon coordinates. |
| Docs | Duplicate `NETWORKING.md` | Keep `docs/NETWORKING.md` and remove root `NETWORKING.md`. |

---

## 9. Repository audit (2026-12-29)

Compared this checklist with the current repository. The entries below update the status of the original findings and record the remaining concrete work.

### 9.1 Checklist items already addressed

- **B1:** `BattleView.showResult()` now unhides the battle overlay.
- **R2:** `registerPack(data, rules)` clones pack data and keeps rule modules separate. The legacy one-argument form remains supported for the rules editor.
- **R6:** `src/shared/protocol.js` imports `canonical` from `hash.js`.
- **R7:** No `ADJ` export remains in `mapgen.js`; game movement and the simulation checks use `st.adj`.
- The default pack is named `base`; a `frontier` child pack, pack picker, `BUILD` action, capture hook, and shared `territoryTraits()` lookup exist.
- `scripts/stage.mjs` copies all of `src/`, so pack subdirectories are included. There is no root `NETWORKING.md` duplicate.
- **R1 (partly):** The `rules-version-test.mjs` checks that rule file changes require a version bump and that child pack digests include the parent's `rulesVersion` chain. The `rules-versions.json` snapshot file is maintained and validated.
- **R4 (partly):** `sprites.loadOverrides()` exists and is called in `main.js` when the pack changes, but `visuals.svgs` is not defined in pack data, so no overrides are loaded. The path is wired but lacks pack-side `visuals.svgs` definitions.
- **R3 (partly):** UI views use `rulesFor(st)` to access pack data, but some direct references to classic constants still exist in `data.js`-dependent code that needs to be routed through the active pack.

### 9.2 Remaining checklist gaps

| Priority | Finding | Evidence and recommended improvement |
|---|---|---|
| High | **R3: UI views need full pack data wiring.** | `main.js`, `mapView.js`, `battle/panel.js`, `battle/renderer.js`, and `sandbox.js` use `rulesFor(st)` to access pack data, but some direct references to classic constants still exist in `data.js`-dependent code that should be routed through the active pack. The UI already selects packs via the picker, and `renderAll()` re-reads `activePack = rulesFor(st)` on each state update. Verify that custom pack unit names, traits, map metadata, and colors render correctly by running a test with a pack that redefines units or terrain. |
| High | **R5: Engine bypasses active pack rules for movement_turn.** | `rules/actions.js` calls `movement.checkMove()` and `rulesFor(st).rules.turn.nextTurn()` through `rulesFor()`, and `movement` is correctly accessed as `rulesFor(st).rules.movement` in `doMove()`. Ensure all rule function calls consistently flow through `rulesFor(st).rules.*` so child pack replacements for movement, turn, and building rules are reliably dispatched. |
| High | **R1: Rules version hash test needs child pack chain verification.** | The `rules-version-test.mjs` validates the base pack and checks that `frontier`'s digest includes `base`'s `rulesVersion` chain. The `rules-versions.json` snapshot file is maintained and validated. Add a test that fails when a rule file changes without bumping `manifest.rulesVersion`. |
| Medium | **R4: Sprite override path wired but needs `visuals.svgs` definitions.** | `sprites.loadOverrides()` is called in `main.js` when the pack changes. Both `base` and `frontier` manifests now include `"visuals": { "svgs": {} }`, so the path is wired. Add SVG override definitions to a pack's `visuals.svgs` to test end-to-end override loading, or document that inline SVG defaults remain the primary format. |
| Medium | **Building support: slot limit added.** | Added `maxBuildings: 3` to the base pack config and a slot limit check in `doBuild()`. No AI build priority or map icon overlay yet - add these before calling the showcase pack complete. Verify `effects.defMult` and `effects.atkMult` from buildings are consumed by combat through `territoryTraits()`. |
| Medium | **Pack validation does not establish full rule API.** | `checkPack()` validates data structure but doesn't enforce required rule module shapes (e.g., `battle.damageModifiers` entries need `id` + `apply`, `turn` needs `createGame`/`controllerOf`/`checkWin`/`nextTurn`, `movement` needs `checkMove`, `buildings` needs `canBuild`/`onCapture`). Add these validations so malformed packs fail with useful errors. |
| Low | **`signal.js` imports canonical from `hash.js`.** | The browser signaling code in `signal.js` already imports `canonical` directly from `../../shared/hash.js`, keeping signaling dependencies narrow and consistent with the rest of the codebase. |
| Low | **`sprites.json` documented as admin file index.** | The `sprites.json` file in the base pack contains sprite path mappings used by the `buildSprites()` function during pack registration. It serves as the admin file index for sprite assets; packs can override sprites via `visuals.svgs` in the manifest, or by extending/remapping keys in `sprites.json`. Document the relationship between `sprites.json`, `visuals.svgs`, and the inline defaults in `sprites.js`. |

### 9.3 Verification performed

Ran `npm test` on this repository. Baseline (all 167 digests), pack, simulation, networking, and relay checks passed. The RTC test then failed waiting for "upgraded again after recovery" in `tools/rtc-test.mjs:170`; because the command stopped there, the battle benchmark did not run. The default npm test command does not run the UI smoke scripts, and the existing pack checks do not exercise a `BUILD` action or a custom pack that changes unit definitions in the browser. Add those cases to the appropriate test scripts as the gaps above are addressed.