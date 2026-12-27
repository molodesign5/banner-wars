# Game variants, themes and RPG progression (proposal)

Status: partly implemented. Done: the baseline test, the classic pack (`src/shared/packs/`), unit traits and roles, terrain data, event operations, and the pack id and hash in the host config.
Not done: theme text files, a pack picker in setup and lobby, UI support for other packs (the screens still show classic data), and the RPG layer.
Section 2 describes the code as it was before the refactor.

## 1. Goal

- Pick a variant when creating a game (local or online).
- Add a new theme by adding a folder of JSON and art, without editing engine code.
- Add RPG elements (characteristics, XP, levels, skills) as an option that the classic game can leave off.
- Keep the engines deterministic, so host and clients still reach the same digest.

## 2. Where we are today

The JSON files hold many of the numbers, but the engine still assumes one game.

| Assumption | Where | Effect on variants |
|---|---|---|
| JSON is imported once into global constants | `data.js` | Only one ruleset per page or process |
| Exactly three units, `i`, `c`, `a` | `zero`, `total` in `rules/helpers.js`; `survivors`, `POS` in `battle.js`; `events.js`, `combatFlow.js`, `testbench.js`, `main.js` | A fourth unit breaks counting and battles |
| Behaviour tied to unit keys | charge and artillery melee in `battle.js`; storm in `rules/actions.js`, `ai.js`, `main.js` | A renamed key loses its behaviour |
| Event effects are code, matched by id | `EFFECTS` in `events.js` | A new event id has no effect function |
| Terrain is hardcoded | `MIX`, `TCOST` in `battle.js`; `TERRAINS` in `testbench.js`, `rulesEditor.js` | No new terrain |
| Map adjacency and lookups are built at load | `mapgen.js`, `rules/helpers.js` | One map |
| Starting setup is hardcoded | `floor(20 / P)`, `units.i = 2` in `rules/setup.js` | Cannot vary the opening |
| Theme text is inside logic | `events.js`, `combatFlow.js`, `main.js` | Re-theming means editing code |
| Hex tiles are a code table | `DRAW_POOL` in `tiles.js` | Same tiles in every theme |

**Two traps to fix first, both reachable from the rules editor:**

1. **Add unit** creates `u1`. Recruiting it adds to a count that does not exist (`undefined + n`), which gives `NaN`.
2. **Add event** creates `new_event`. When it is rolled, `EFFECTS[ev.id]` is not a function, so End turn fails. The same state rolls the same event again, so the game stays stuck.

## 3. Proposed model: packs

Separate three things, and let a **pack** combine them:

| Layer | Contains | Example change |
|---|---|---|
| **Ruleset** | units, combat, terrain, events, economy, progression | Cheaper cavalry, naval units |
| **Map** | territories, regions, tile pool | Islands, a small 2-player map |
| **Theme** | names, texts, colours, sprites, sounds | Fantasy, space, winter |

```
src/shared/packs/
  index.js                 registry: imports every built-in pack
  classic/
    manifest.json
    units.json  combat.json  config.json  terrain.json  events.json
    map.json    theme.json
  starfall/                a variant: only what differs
    manifest.json
    theme.json  units.json
assets/themes/starfall/    sprites, sounds
```

```json
{
  "id": "starfall",
  "version": 1,
  "name": "Starfall",
  "extends": "classic",
  "features": { "heroes": false, "veterancy": false, "minigames": true }
}
```

Merge rule for `extends`: objects merge key by key, arrays are replaced whole. It is simple enough to predict.

### Loading

Keep `applyAction(state, action)` as it is. The state records which pack it uses, and the engine looks it up:

```js
// state.settings.pack = { id: 'starfall', version: 1, hash: '…' }
const R = rulesFor(st);          // frozen object, built once per pack
const unit = R.units[key];
const zero = () => Object.fromEntries(R.unitKeys.map(k => [k, 0]));
```

The battle object stores the same reference, so `battle.js` can call `rulesFor(b)`. The map grid becomes `buildGrid(territories)`, cached per pack.

### Online play

- `HostSession.start()` builds `finalConfig` from a fixed list of fields. Add `pack: { id, version, hash }`.
- A client without that exact pack refuses to join with a clear message, instead of failing later on a digest mismatch.
- The Worker's lobby listing also copies a fixed list of fields. Add the pack id so players can see the variant.
- **The theme must match on every peer for now.** Log lines and event texts are part of the state, so they are part of the digest. To let each player pick a skin, the log would first have to store `{ key, params }` and translate on screen.

## 4. Making behaviour data-driven

### Unit traits instead of unit keys

```json
{
  "c": {
    "name": "Lancers", "short": "Lnc", "role": "fast",
    "cost": 5, "atk": 5, "hp": 10, "move": 4, "range": 1,
    "traits": [{ "id": "charge", "minDist": 3, "mult": 1.25 }, { "id": "mounted" }],
    "start": { "A": [1, 4], "D": [6, 1] },
    "sprite": "cavalry", "glyph": "C"
  }
}
```

The engine knows a small list of traits (`charge`, `weakInMelee`, `mounted`). A storm blocks `mounted` units, whatever they are called. The AI and setup pick units by `role` (`basic`, `fast`, `ranged`).

### Terrain

```json
{ "forest": { "code": "f", "moveCost": 2, "defMult": 0.8, "sprite": "forest" },
  "water":  { "code": "w", "passable": false, "sprite": "water" } }
```

The per-territory tile mix (`MIX`) moves into the same file.

### Events

Code provides a few operations; data combines them:

```json
{ "id": "raiders", "weight": 3, "textKey": "event.raiders",
  "effect": { "op": "loseUnits", "target": "randomOwned", "pct": 0.3, "minGarrison": 3 } }
```

Suggested operations: `loseUnits`, `addUnits`, `regionIncome`, `recruitDiscount`, `blockTrait`.

### Validation

Add `validatePack(pack)`, run by the tests and the rules editor. It checks that trait and operation names exist, every `role` the setup needs is present, map regions exist and the map is connected.

## 5. RPG layer (optional per pack)

### Where does XP live?

Armies are currently only counts per territory, so there is no individual soldier to level up.

| Option | How it works | Cost | Verdict |
|---|---|---|---|
| **A. Heroes** | 1 named commander per player, with XP, stats, skills | Medium | Start here |
| **B. Veterancy** | A rank per unit type per territory, averaged when stacks merge | Medium | Add later |
| **C. Individual units** | Every unit is an object | High: state, UI, AI all change | Not advised |

### Hero

```json
{ "id": "h0", "owner": 0, "territory": "T08", "cls": "warlord",
  "level": 2, "xp": 140, "woundedUntil": 0,
  "stats": { "might": 3, "guard": 2, "lead": 1, "logistics": 1 },
  "skills": ["rally"], "pendingPoints": 1, "items": [] }
```

| Characteristic | Effect per point (starting suggestion) |
|---|---|
| Might | +3% army damage |
| Guard | -3% damage taken |
| Lead | +1 garrison limit where the hero stands |
| Logistics | +1 gold per turn |

### Progression data

```json
{
  "levels": [0, 50, 120, 220, 350],
  "xp": { "enemyUnitDefeated": 4, "battleWon": 20, "fortressTaken": 30, "perfectMinigame": 15 },
  "pointsPerLevel": 1,
  "statCap": 5,
  "classes": {
    "warlord": { "base": { "might": 2, "guard": 1 }, "skills": { "2": ["rally", "ambush"] } }
  },
  "skills": {
    "rally": { "nameKey": "skill.rally", "mods": [{ "stat": "atk", "mult": 1.1, "when": "attacking" }] }
  }
}
```

### Rules to settle early

- **One modifier pipeline.** Terrain, traits, skills and items all go through one function in `calcDamage`, with a fixed order and an overall cap (for example ±30%).
- **Determinism.** XP comes only from results the engine computed. Any random roll (crit, loot) uses the RNG stored in the state.
- **New actions** such as `HERO_SPEND_POINT` or `HERO_PICK_SKILL` go through `applyAction`, so the signed intent flow carries them.
- **Never block the turn** on a level-up. Points wait until the player spends them, and the AI spends them by a simple priority list.
- **Defeat wounds, it does not kill.** The hero returns after 2 rounds, so one bad battle does not end a player's progress.
- **XP lasts one game at first.** Carrying heroes between games needs persistent identity and proof of past results, which the current per-browser keys do not give.

### Balance warning

`TESTING.md` reports that attackers win an even 8 v 8 infantry fight on plain ground about 85% of the time. XP rewards winners, so it would likely strengthen that first-strike advantage and snowballing. Tune the base combat first, then add heroes, and give the bench a hero level option to measure each change.

## 6. Plan

| Step | Work | Done when |
|---|---|---|
| 0 | Record digests of seeded AI games; guard the two editor traps | Baseline saved; editor cannot create a broken game |
| 1 | `rulesFor(st)` and the `classic` pack, no behaviour change | Digests match the baseline (ignoring the new `pack` field) |
| 2 | Generic unit keys, traits, terrain | A test pack with 4 units plays a full AI game |
| 3 | Event operations and theme strings | A second theme ships with no engine edits |
| 4 | Pack choice in setup, lobby and host config | Mismatched packs are refused; sandbox can select a pack |
| 5 | Heroes: XP, levels, 4 characteristics | Off in `classic`, on in an `rpg` pack; replay digests match |
| 6 | Skills, items, veterancy | Balance checked with the bench |

Steps 1 and 2 are the real refactor. The rest builds on them.

## 7. Not in the first version

- **Player-uploaded packs.** They need size limits, strict validation, safe handling of text and SVG, and transfer from host to clients. Start with built-in packs only.
- **Script hooks inside packs.** Running pack code on every peer is a security and determinism risk.

## 8. Questions for you

1. Which variant should be first after classic? It decides which traits and operations are needed.
2. One hero per player, or several that can be recruited?
3. Should XP stay within one game, or become a campaign later?
