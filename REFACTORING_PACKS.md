# Banner Wars: moving game rules into packs

Based on reading the attached sources. Nothing was run, so treat the findings as "check with a test first". `scripts/stage.mjs` and `sw.js` were not attached.

**Contents**
1. [Fix or decide first](#1-fix-or-decide-first)
2. [Target structure](#2-target-structure)
3. [Battle rules in the pack](#3-battle-rules-in-the-pack)
4. [Turns, movement, events, mini-game triggers](#4-turns-movement-events-mini-game-triggers)
5. [Adding a new pack](#5-adding-a-new-pack)
6. [Buildings on hexagons](#6-buildings-on-hexagons)
7. [Order of work](#7-order-of-work)
8. [Questions for you](#8-questions-for-you)

---

## 1. Fix or decide first

### 1.1 Likely bugs

| # | Finding | Where | Suggested fix |
|---|---|---|---|
| B1 | **Auto-resolve can lock the game.** `finishBattle` always ends in phase `battleResult`. `showResult` never un-hides `#battleOverlay`, which is still hidden when no battle was played on screen. A human attacker then has no Close button. | `combatFlow.js`, `battleView.js` | Set `this.root.hidden = false` in `showResult`, or skip `battleResult` in auto mode. |
| B3 | `bench-test.mjs` expects an auto attack to end in `main`, `gameover` or `minigame`, not `battleResult`. It may pass only because of which attack comes first. | `tools/bench-test.mjs` | Decide B1, then test a battle with no mini-game. |

### 1.2 Things that will block the refactor

| # | Finding | Why it matters | Developer input |
|---|---|---|---|
| R1 | The pack `hash` covers JSON only. | Once rules are code, two peers with different code pass the join check and only fail later with "Desync". | Pack version / hashed pack file will be used to verify |
| R2 | `registerPack` runs `structuredClone` on the pack. | It throws on functions, so code must be kept apart from data. | Not sure on the issue |
| R3 | The UI reads `data.js`, which is always `classic`. | A pack with a new unit can crash the battle panel (`UNITS[s.type].name`). | Important to solve as part of refactoring, likely each pack will have their own data.js to wire. Classic keyword will need to disappear |
| R4 | `buildSprites` ignores `sprites.json`. The game draws from a second copy of the SVGs inside `sprites.js` (which also defines `hexTile` twice). | A themed pack's art would not appear. | This is expected, sprite.json is only here for admin convenience to see existing files |
| R5 | `data.js`, `tiles.js` and `mapgen.js` call `getPack()` while loading. | Pack code that imports the engine can create import cycles. | Refactor should take that into account, Pack should import the engine, only have generic interface instead providing state so functions can use it. Pack should be able to maintain / mutate the state as well. |
| R6 | `protocol.js` imports `canonical` from `gamedef.js`, so the Worker pulls in the whole rules engine and every pack. | Import it from `hash.js` instead. The server is meant to have no rules. | low priority but fair indeed server is only here to connect players. |
| R7 | `ADJ` (from `mapgen.js`, using x/y) is not the adjacency the game uses (`st.adj`, from a 5-column hex layout). `sim-test.mjs` checks `ADJ`. | Movement rules need one source of truth. Remove `ADJ`, and share the layout code now duplicated in `setup.js` and `mapView.js`. | clear good to have |

---

## 2. Target structure

**Principle: the engine says *when* something happens, the pack says *what* happens.**

```
src/shared/
  engine/              no game-specific rules
    actions.js         applyAction: clone, check turn, call the pack
    battleCore.js      grid, stacks, move, turn order
    hex.js  rng.js  hash.js
  packs/
    index.js           registry
    classic/
      index.js         assembles data + rules
      *.json           numbers and text, same place as today (the editor relies on it)
      rules/
        battle.js      damage modifiers, abilities, battle end, battle AI
        turn.js        setup, income, turn and round start, win condition
        movement.js    what may move or attack where
        events.js      event operations
        minigames.js   triggers and rewards
        buildings.js   build checks and effects
      sprites/
```

A pack is two separate objects:

```js
// packs/classic/index.js
export default {
  data,                      // plain JSON: cloned, merged, hashed, editable
  rules: { battle, turn, movement, events, miniGames, buildings },  // code
};
```

Conventions that keep it readable and safe:

- One file per topic, with small named functions.
- State stays plain JSON. No classes or functions in `st` or `b`.
- Randomness comes only from `st.rng` or `b.rng`. No `Math.random` or `Date`.
- Pack files receive engine helpers as arguments and do not import the registry.
- A child pack overrides with object spread, so each difference is visible.

### Version check for code (R1)

Include a `rulesVersion` in the hash: `digest({ data, rulesVersion })`. Set it by hand in `manifest.json`, and add a test that hashes the pack's `rules/*.js` files and fails if they changed without a bump. A child pack's hash must include its parent's version.

`docs/VARIANTS.md` rules out script hooks in packs. This proposal keeps that for **uploaded** packs (JSON only, using the parent's code) and allows code only in packs committed to the repo.

---

## 3. Battle rules in the pack

`battleCore.js` keeps the mechanics. `rules/battle.js` holds everything you would want to tune.

```js
// packs/classic/rules/battle.js
// Each modifier returns a damage multiplier (1 = no effect). They apply in this order.
export const damageModifiers = [
  { id: 'weakInMelee', apply: c => c.has(c.att, 'weakInMelee') && c.distance === 1 ? c.mods.artilleryMeleeMult : 1 },
  { id: 'attackerTile', apply: c => c.tileMod(c.from, 'atkMod') },
  { id: 'defenderTile', apply: c => c.tileMod(c.def, 'defMod') },
  { id: 'fortress',     apply: c => c.def.side === 'D' && c.battle.fortress ? c.mods.fortressDefMult : 1 },
  { id: 'charge',       apply: c => !c.counter && c.has(c.att, 'charge') && c.att.moveDist >= c.mods.cavalryChargeMinDist ? c.mods.cavalryChargeMult : 1 },
  { id: 'counter',      apply: c => c.counter ? c.mods.counterMult : 1 },
];

export const abilities = {};            // classic has none
export function onTurnStart(battle) {}  // e.g. regain mana
```

A magic variant:

```js
// packs/arcane/rules/battle.js
import * as classic from '../../classic/rules/battle.js';

export const damageModifiers = [
  ...classic.damageModifiers,
  { id: 'blessed', apply: c => c.att.blessed ? 1.2 : 1 },
];

export const abilities = {
  fireball: {
    name: 'Fireball', cost: 3, range: 3,
    canUse: (b, caster) => caster.mana >= 3,
    use(b, caster, target, api) {
      caster.mana -= 3;
      api.damage(target, 8 + api.rollInt(b.rng, 5));
    },
  },
};

export function onTurnStart(b) {
  for (const s of b.stacks) if (s.side === b.turn) s.mana = Math.min(6, (s.mana ?? 0) + 1);
}
```

Points to watch:

- **Keep `calcDamage` free of random rolls and state changes.** The battle AI calls it to score moves.
- **Keep the multiplication order.** A reorder can change rounding and break the baseline digests.
- **Add one generic action,** `BATTLE_ABILITY { stack, ability, target }`, rather than one per spell. Wire it in `engine/actions.js`, the combat flow, the sandbox and the battle panel.
- **The AI must know about abilities,** so `aiAction` belongs in the pack too.
- Consider a total cap on bonuses (for example ±30%) so stacked modifiers stay balanced.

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
| `ai.js` (fortress factor 1.35 is hardcoded) | pack-supplied or pack-weighted AI |

```js
// packs/classic/rules/movement.js
// Return an error message, or null when the move is allowed.
export function checkMove(ctx) {
  if (!ctx.adjacent) return 'Those territories are not adjacent.';
  if (ctx.st.modifiers.storm && ctx.sendsTrait('mounted')) return 'A storm grounds the cavalry this round.';
  return null;
}
```

```js
// packs/classic/rules/minigames.js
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

- **Checks every pack must get** (ownership, unit counts, leaving one unit behind) stay in the engine, so a pack cannot drop them by accident.
- **Event operations:** `validate.js` should accept the pack's own `Object.keys(events.ops)` instead of the fixed `EVENT_OPS` list. The same applies to `TRAITS`.
- **Mini-games:** `simulate`, `rewardOf`, the sandbox and the test bench need the pack as a parameter. The drawing code in `minigameView.js` can stay in the client, selected by a `view` name. A new kind of game needs new client code.
- **Text:** `MG_INFO` in `main.js` says "Rail Dash" while the log says "Caravan Raid". Move titles and blurbs into the pack.

---

## 5. Adding a new pack

### Step 1: create the folder

```
packs/arcane/
  index.js
  manifest.json     { "id": "arcane", "version": 1, "rulesVersion": 1, "name": "Arcane", "extends": "classic" }
  units.json        only what differs from classic
  rules/battle.js
```

```js
// packs/arcane/index.js
import classic from '../classic/index.js';
import manifest from './manifest.json' with { type: 'json' };
import units from './units.json' with { type: 'json' };
import * as battle from './rules/battle.js';

export default {
  data: { manifest, units },
  rules: { ...classic.rules, battle },
};
```

### Step 2: register it (two lines in `packs/index.js`)

```js
import arcane from './arcane/index.js';
registerPack(arcane.data, arcane.rules);   // after classic
```

`registerPack(data, rules)` merges and clones `data` as today, and attaches `rules` unchanged.

### Step 3: offer it as an option (once)

| Place | Change |
|---|---|
| `main.js` `showSetup` | Add a select filled from `listPacks()`, and pass `pack` to `createGame`. |
| `index.html`, `home.js` `host()` | Add `#netPack` and put `pack` in the `HostSession` config. `start()` already turns it into id, version and hash. |
| `worker/index.js` listing, `home.js` `refresh` | Carry and show the pack name. |
| `main.js`, `mapView.js`, `battle/*` | Replace `data.js` imports with `rulesFor(state)` (R3). **Do this before showing the picker.** |
| `sprites.js` | Build the sprite store from the chosen pack (R4). |
| `validate.js` | Check that required rule functions exist. |

A client without the pack is already refused by `createGame` or `getPack`, but the player sees "Internal error". Show a clear message instead. Also check that `scripts/stage.mjs` and `sw.js` pick up new pack files.

---

## 6. Buildings on hexagons

### Data

```json
// resources.json
{ "gold":  { "name": "Gold" },
  "wood":  { "name": "Wood",  "from": { "forest": 1 } },
  "stone": { "name": "Stone", "from": { "hill": 1 } } }
```

```json
// buildings.json
{
  "palisade": {
    "name": "Palisade",
    "cost": { "gold": 4, "wood": 3 },
    "terrain": ["plain", "forest", "hill"],
    "effects": { "defMult": 0.9 }
  },
  "sawmill": {
    "name": "Sawmill",
    "cost": { "gold": 5 },
    "terrain": ["forest"],
    "effects": { "produces": { "wood": 2 } }
  },
  "keep": {
    "name": "Keep",
    "cost": { "gold": 10, "stone": 5 },
    "requires": ["palisade"],
    "effects": { "grants": "fortress" }
  }
}
```

### Rules

- **State:** `player.resources` and `st.territories[id].buildings = []`. Add them only when the pack defines buildings, so `classic` digests stay the same.
- **Action:** `BUILD { territory, building }`. Check phase, ownership, terrain, prerequisites, a slot limit and cost. It goes through the existing signed intent flow.
- **Code:** `buildings.js` handles checks and any effect too special for JSON.
- **One lookup:** write `territoryTraits(st, id)` to combine the tile's flags with its buildings. Battles, mini-game triggers, AI, tooltip and map must all use it. A built Keep then triggers Citadel Raid automatically.
- **UI:** a "Build here" list under "Recruit here", and an icon on the hexagon.
- **AI:** without a simple build priority, computer players fall behind.

This is different from `PLACE_TILE`, which adds a new hexagon. `BUILD` improves one you own.

---

## 7. Order of work

| Step | Work | Done when |
|---|---|---|
| 0 | Fix B1 and B3, R6, R7 | Tests pass; re-record the baseline only for intended changes |
| 1 | Registry accepts `data` + `rules`; add `rulesVersion` | All baseline digests match |
| 2 | Move battle rules | All baseline digests match |
| 3 | Move turn, movement, events, mini-games | All baseline digests match |
| 4 | Remove classic-only UI and sprite paths; add the picker | A test pack with a 4th unit is playable in the browser |
| 5 | Buildings, in a new pack | Replay and network tests pass with `BUILD`; classic unchanged |
| 6 | Magic abilities | Sandbox can run them; balance checked with the bench |

Move one topic per commit. `tools/baseline-test.mjs` is your safety net, but it covers AI play only, so add tests for human-only actions (tile placement, retreat, build).

Balance: `TESTING.md` reports attackers winning an even 8 v 8 about 85% of the time. Tune that before adding bonuses on top.

---

## 8. Questions for you

**Q1. How much may a pack change?**
- A. Hooks only: the engine keeps the loop. Safest, less freedom.
- B. Whole modules: a pack can replace `battle.js` entirely. Maximum freedom, but fixes get duplicated.
- C. Hooks by default, whole-module replacement allowed. **Recommended.**

answer: C. assuming it is possible to move to B. in the future if/when needed

**Q2. What should magic look like?**
- A. Passive bonuses only. No new UI.
- B. Unit abilities with mana (the example above). **Recommended.**
- C. Player-level spells on the strategic map. More actions, UI and AI work.

answer: B. unit abilities with mana yes although this is self contained in the pack, no need to develop right now

**Q3. Which resources pay for buildings?**
- A. Gold only. Smallest change. **Recommended for a first version.**
- B. Gold, wood and stone in one shared stock per player.
- C. Resources stored per territory and transported. Much larger.

answer: This will be dependent on the rules, but A. sounds a good showcase to try.

**Q4. What happens to buildings on capture?**
- A. They stay with the hexagon. Simple, but may favour the leader. **Recommended to start.**
- B. They are destroyed.
- C. Each has a chance to be damaged (using `st.rng`).

answer: A. although this should be part of the pack decision

**Q5. Mini-games can be solved in advance.** The seed is in the shared state, so a modified client could compute a perfect run (the test bot does) and capture a fortress instantly. Replay checks only that the inputs are valid.
- A. Accept it for games among friends. **Recommended for now.**
- B. Make the best reward weaker (no instant capture), per pack.
- C. Have the host issue the seed only when play starts, with a time limit. This makes it harder, not impossible.

answer: A.

**Q6. Should buildings work on both maps?** The recommendation is yes, since both now use hexagon coordinates.

answer: yes

**Also worth tidying:** `NETWORKING.md` exists at the root and in `docs/`, and the two differ in section 8. Keep one.
=> makes sense
