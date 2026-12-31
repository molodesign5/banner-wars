# Banner Wars: development status and technical debt

Checked on 31 December 2026 against `molodesign5/banner-wars`, commit `7d316ff` ("fixes"), Node 22.24.
No project code was changed.

**Evidence tags:** **[run]** reproduced by a command or script. **[read]** found by reading the code.

## 1. Summary

Banner Wars is a **playable late prototype, not yet release-ready**. The core game, computer players, networking and relay work. All 24 computer-only combinations I tried (packs `base`, `frontier`, `setupTest` × 2 map layouts × 2 build × 2 placement modes, 3 players, auto-resolved battles) reached game over.

The main problems are:

1. **The safety net is broken.** `npm test` stops at its second step, so most suites never run through it.
2. **Battle balance has collapsed.** In an even infantry fight the attacker now wins 99.6% of the time.
3. **Some features look present but do nothing** (sound, terrain choice, turn action buttons, victory points, fog of war).
4. **The documentation no longer matches the code.**

## 2. Where development stands

| Area (roadmap in `BANNER_WARS_GUIDE.md`) | State | Notes |
|---|---|---|
| M1 Local prototype | Done | Classic and hex maps, 2 to 6 players |
| M2 Networking | Mostly done | Lobby, relay, WebRTC, signed steps. No turn timer, no host migration |
| M3 Tactical battles | Done, unbalanced | Hex grid, phases, modifiers. See D2 |
| M4 Mini-games | Done | Both games with replay verification |
| M5 Events and polish | Partial | Events work. No sound |
| M6 Extras | Partial | AI and rules packs exist. No alliances, spectators, replays UI or rankings |
| Board-game flow (`banner-wars-boardgame-flow.md`) | Partial | Phases and setup run. Tray UI, classic options and showcase pack incomplete or missing |
| RPG layer (`VARIANTS.md`) | Not started | No heroes, XP or skills |
| Mobile UX | Largely in code | Pinch, steppers, bottom sheet. Not tested on a device |

The version is `0.2.0`, while `package.json` and the README still say "Milestone 1". I did not check whether a deployment is live.

## 3. Test and tool results [run]

| Check | Result |
|---|---|
| `flow`, `packs`, `sim`, `relay`, `rtc`, `bench` tests | Pass |
| `worker` (real workerd), `webrtc` (werift), `ui-smoke-views` | Pass |
| `baseline` | **Fail**: all 168 game digests differ |
| `net` | **Fail**: 1 check |
| `rules-version` | **Fail** |
| `ui-smoke-game` | **Crashes** at line 41 |
| `ui-smoke-sandbox` | **Fail**: 2 checks |
| `ui-smoke-rules` | **Fail**: `rules.html` does not exist |
| Type check (`tsc -p jsconfig.json`, TypeScript 5.9.3) | **135 errors** |
| `npm audit` | 9 high-severity findings, in development tooling |

## 4. Debt register

### 4.1 Critical

**D1. The test chain is broken** [run]
- `baseline` first fails at commit `ca7ad26` ("something"), which changed battle flow in `battle.js`. The digests were not re-recorded. Because the tests are chained with `&&`, everything after it is skipped.
- `net`: the check "replayed intent applied exactly once" is out of date. It picks the acting seat before flushing the buy phase, then sends from a seat that is no longer active. It does not show a replay-protection fault, but replay protection is currently unproven by this test.
- There is no CI, so nothing stops a failing commit.
- *Fix:* decide whether the new battle behaviour is intended, re-record the baseline, repair the `net` test and add CI.

**D2. Attackers almost always win** [run]

| Scenario (500 battles) | `489c719` | `95ba69f` | Now |
|---|---|---|---|
| 8 vs 8 infantry, plain | 85.6% | 99.2% | **99.6%** |
| 8 vs 8 infantry, fortress | 65.2% | 85.4% | **77.6%** |
| 8 vs 12 infantry | 0% | 0% | 0% |

The figures are attacker win rates. The jump happened between `489c719` and `95ba69f`, when the phased flow work landed. The baseline was re-recorded in that range, which accepted the change. `TESTING.md` already called 85% a problem.
- *Fix:* tune first strike and phase order, then add a bench test with an allowed win-rate range.

### 4.2 High

**D3. The storm rule is not enforced** [run]. Cavalry can move during a storm if the action reaches the engine. In `rules/actions.js`, `checkMove` passes the string `'mounted'` to `sendsMounted`, which expects unit counts, so it always returns false. The move dialog and AI hide the problem, but a modified online client is not stopped.

**D4. Players cannot choose the terrain they place** [read]. The setup tray stores `ui.setupChoice`, but the `PLACE_HEX` click in `main.js` always takes the first terrain with stock left.

**D5. Turn panel action buttons do not work** [read]. `RECRUIT`, `BUILD`, `TRADE_BANK`, `MOVE` and `ATTACK` in `renderTurn` have no working handler. With a territory selected, `RECRUIT` and `BUILD` send an action without a unit or building and get an error. The others do nothing.

**D6. Guests probably cannot join non-base online games** [read]. `home.js` loads the chosen pack only when hosting. A guest joining a `frontier` or `setupTest` room never calls `loadPack`, and building the game without it throws "Rules pack is not loaded" [run, engine only]. Not tried over a live room.

**D7. Two different definitions of the base rules** [run/read]. `packs/index.js` registers base with the phased turn (buy, move, combat). `packs/base/index.js` still has the single free-form turn, and `frontier` and `setupTest` inherit from that one. So `frontier` silently plays different turn rules from the game it extends.
- *Fix:* keep one definition, in JSON.

**D8. Rule versioning does not protect online play** [run]
- `battle.js` and `turn.js` in the base pack really changed, but `rulesVersion` was not raised.
- The other five mismatches are line endings only: the lock file was recorded with CRLF. Add a `.gitattributes` or normalise before hashing.
- The hash covers pack rule files only, not shared engine files such as `battle.js` or `rules/actions.js`. Peers with different engine code can pass the check and then desync [read].

### 4.3 Medium

**Gameplay and features**

- **D9. No sound** [run]. `audio.js` is created and unlocked, but `play()` is never called.
- **D10. The victory-point condition never triggers** [read]. The target is 18, but the base flow defines no `scoring`, so every score is 0.
- **D11. Fog of war does nothing** [read]. `HostSession.projectState` is never called. It also uses `projectPending` and `packFor` without importing them, so it would throw.
- **D12. `HostSession.runAi` has dead phase logic** [read]. It calls `game.rulesFor`, which does not exist.
- **D13. Sealed orders are not secret** [read]. Staged purchases are in the shared state and step log. In hot-seat play the buy phase always projects seat 0, so other local players may not see their own staged recruits.
- **D14. Bank trading is incomplete** [read]. It is off (ratio 0), has no working UI, has no resource list and drops any remainder.
- **D15. Player-built maps have no railway** [read]. The setup pool has no railway tile, so Rail Dash cannot occur on those maps.
- **D16. `arcane` pack is unreachable** [run]. It passes registration but is not listed in `PACK_LOADERS` or `PACK_META`. Active spells are not built.
- **D17. `catanHybrid` showcase pack is absent** [run], although the flow spec requires it.

**Online robustness**

- **D18.** Closing or reloading the host tab ends the game [read].
- **D19.** No turn timer or AFK skip, so one idle player stalls everyone [read].
- **D20.** Session tokens are issued for any valid key, and Turnstile is optional. Anyone able to call the API can obtain ICE/TURN credentials. A per-IP limit exists on token issue [read].

**Code quality**

- **D21. Errors are swallowed** [run]. Empty `catch` blocks in `rules/actions.js` hide failures in round events and income.
- **D22. Large, mixed-purpose files** [run]: `rulesEditor.js` 1198 lines, `main.js` 1050, `renderer.js` 636, `battle.js` 578.
- **D23. Duplicated logic** [read]: mini-game rewards (`rewardOf` and the pack's `apply`), sprites (inline in `sprites.js` and as pack SVG files), hex maths (three places) and pack registration (D7). `sprites.js` also defines `hexTile` and several other keys twice.
- **D24. Hardcoded unit keys** [read]: the fog code uses `i`, `c`, `a`, and `upkeepPerUnit` uses `infantry`, `cavalry`, `artillery`, which match no unit.
- **D25. Stale UI tests** [run/read]. The sandbox failures expect the battle view to close by itself, but it now waits on a result screen. `rules.html` is gone. The cause of the game test crash is not yet known and could be a real bug.
- **D26. Type checking is configured but not used** [run]: 135 errors.

### 4.4 Low

- **D27. CSS typo** [read]: a stray `'` before `.bcard .b-mods` in `css/style.css` (line 140). CSS error recovery should also drop the next rule, `.unit-info-popup`.
- **D28.** The service worker only passes requests through, so there is no offline play [read].
- **D29.** Names differ for one mini-game: "Rail Dash" and "Caravan Raid" [read].
- **D30.** `wrangler.toml` has `METERED_DOMAIN = "woody-checkers"`, apparently carried over from another project. It is not a secret [read].
- **D31.** No licence file and no linter [run]. Commit messages such as "something" or "fixes" make regressions hard to trace.

## 5. Documentation debt

| File | Problem |
|---|---|
| `README.md` | Says Milestone 1, no lobby, no sound, procedural art; turn description is old. The in-game help is also old |
| `banner-wars-flow-issues.md` | Mostly out of date (see below) |
| `COMBAT_BONUSES.md`, `VARIANTS.md` | Marked "not implemented", but much of each is built |
| `TESTING.md` | Balance figure is out of date (D2) |
| Root and `docs/` | Duplicate copies; the guide and variants copies already differ |

**Status of the earlier flow review**

| Item | Now |
|---|---|
| C1 rounds, C2 unit keys, C3 adjacency, C5 empty map, C7 AI phases, C8 `BATTLE_HOLD` | Appear fixed (setup games finish) |
| C4 hex properties, C6 neutral ownership | Largely fixed; railway still missing (D15) |
| H1 setup spoofing | Fixed [run] |
| H2 end conditions, H4 winner, H5 eliminated players | Code changed to address them; not separately tested |
| H3 victory target | No longer ends games early, but is now inert (D10) |
| H6 secrecy, H7 bank trading | Open (D13, D14) |

## 6. Suggested order of work

1. **Restore the safety net:** D1, D8, D25, then CI.
2. **Fix the game itself:** D2, D3, D4, D5, D6.
3. **Unify the rules:** D7, then re-record the baseline once.
4. **Decide on half-built features** (D9 to D17): finish or remove each.
5. **Harden online play:** D18 to D20.
6. **Clean up:** code quality, then documentation.

## 7. Limits of this check

- No real browser, touch device or visual testing.
- No deployed Worker, TURN server or game between separate machines.
- Not every source file was reviewed line by line, so this list is unlikely to be complete.
- The computer-only games do not exercise the UI, human choices or manual battles in those 24 combinations.

## 6. AI execution spec (4 sequential batches, one commit per batch)

### Standing constraints (apply to every batch)
- **Intentional design — do NOT revert:**
  - `D15`: The draft pool intentionally uses `lake`, `farmland`, and `ruins` instead of `river`, `railway`, and `fortress`. Do not add `railway` back into the setup pool; update stale docs instead.
  - `D17`: `catanHybrid` was intentionally merged into `base`. Do not recreate `src/shared/packs/catanHybrid/`.
- **Out of scope (do NOT modify in Batches 1–4 without explicit approval):**
  - `D9` (sound playback), `D10` (VP scoring system), `D11` (fog of war), `D14` (bank trading), `D16` (`arcane` pack / active spells), `D18` (host migration), `D19` (turn timer / AFK skip), `D20` (Turnstile / token policy), `D22` (splitting large files), `D26` (bulk-fixing all 135 `tsc` errors), `D28` (offline service worker).
- **Invariants:** Keep all game state plain JSON (`digest(JSON.parse(JSON.stringify(st))) === digest(st)`) and never advance RNG inside read-only/UI helpers.

---

### Batch 1 — Single `base` ruleset, rule hashing, storm enforcement, and battle balance
Scope: `D7`, `D8`, `D3`, `D2`. Do not re-record `baseline` yet if running Batches 1 and 2 together; record it once in Batch 3.
1. **`D7` (single `base` definition):** Unify `packs/index.js` and `packs/base/index.js` so there is one JSON-backed `base` rules definition and child packs (`frontier`, `setupTest`) inherit the exact same turn definition.
2. **`D8` (rule version & hash integrity):**
   - Normalize line endings to LF before hashing (and add `.gitattributes` with `* text=auto eol=lf`).
   - Include shared engine rule files (such as `battle.js` and `rules/actions.js`) in the rules hash alongside pack rule files.
   - Bump `rulesVersion` to reflect the updated ruleset.
3. **`D3` (storm enforcement):** Fix `checkMove` in `rules/actions.js` so `sendsMounted` receives the unit counts object being moved rather than the string `'mounted'`.
4. **`D2` (battle balance):** Tune first-strike / phase ordering in `battle.js` so an even 8v8 infantry fight on plain ground no longer sits at 99.6% attacker win rate, and add a win-rate band assertion to `bench` for 8v8 plain and 8v8 fortress (500 battles each).

**Exit gate:**
- `rules-version` passes (both on LF and CRLF checkouts).
- A unit test dispatching a cavalry `MOVE` during an active storm is rejected by `checkMove`.
- `bench` reports 8v8 plain and 8v8 fortress attacker win rates inside the configured band, and 8v12 infantry stays near 0%.

---

### Batch 2 — Client setup tray, phase status pills, guest pack loading, and hot-seat projection
Scope: `D4`, `D5`, `D6`, `D13`.
1. **`D4` (terrain choice on `PLACE_HEX`):** In `src/client/main.js` (`onMapClick`), use `ui.setupChoice` when `(st.setupPool?.[ui.setupChoice] || 0) > 0`, falling back to the first key in `st.setupPool` with stock `> 0` only when unset or exhausted.
2. **`D5` (turn panel action pills):** Keep `RECRUIT`, `BUILD`, `TRADE_BANK`, `MOVE`, and `ATTACK` mounted in their fixed slots driven by `describePhaseAction` (preserving `Available in <Phase>` disabled hints). When an enabled pill is clicked, never dispatch an incomplete action without `unit` / `building` / `from` / `to`: focus the recruit/build section inside `#selBox` for `RECRUIT`/`BUILD`, or show a concise prompt to pick a source/target territory for `MOVE`/`ATTACK`.
3. **`D6` (guest pack loading):** In `src/client/home.js`, `await loadPack(packId)` on the guest room-join path (matching the host path) before constructing or rendering the game state.
4. **`D13` (hot-seat simultaneous `buy` projection):** Replace hardcoded `phaseIndex === 0 ? 0 : st.current` in `localViewerSeat` inside `renderTurn` and `renderAll` (`src/client/main.js`) with `humanSeat(st)` so each unready local human player sees their own staged orders during hot-seat `buy`.

**Exit gate:**
- `node --check src/client/main.js src/client/home.js` exits `0`.
- Selecting a non-first terrain in `ui.setupChoice` dispatches `PLACE_HEX` with that exact terrain and decrements only its pool count.
- Clicking any enabled turn-panel pill produces zero dispatched error toasts.
- Joining a non-`base` room (`frontier` / `setupTest`) as a guest calls `loadPack` and succeeds without throwing `"Rules pack is not loaded"`.

---

### Batch 3 — Test safety net, baseline re-record, and CI
Scope: `D1`, `D25`, CI workflow.
1. **`D1` (baseline & `net` replay test):**
   - Re-record `baseline` once against the unified ruleset from Batch 1, verifying every recorded game replays twice to the exact same digest and satisfies `digest(JSON.parse(JSON.stringify(st))) === digest(st)`.
   - Update the `net` replay-protection test so it selects the acting seat *after* flushing the `buy` phase, proving a replayed intent is applied once.
2. **`D25` (UI smoke tests):**
   - Diagnose and fix the crash at line 41 of `ui-smoke-game` (fixing the underlying bug if in `src/`).
   - Update `ui-smoke-sandbox` to account for the battle result screen instead of expecting auto-close.
   - Remove or update `ui-smoke-rules` so it no longer requires the deleted `rules.html`.
3. **CI:** Add a CI workflow running all suites independently (do not stop on first failure via `&&`) so every suite reports its status on every push.

**Exit gate:**
- `baseline`, `net`, `rules-version`, `flow`, `packs`, `sim`, `relay`, `rtc`, `bench`, `worker`, `webrtc`, `ui-smoke-views`, `ui-smoke-game`, `ui-smoke-sandbox`, and `ui-smoke-rules` all exit `0` with exact pass counts printed.

---

### Batch 4 — Targeted cleanup and doc alignment
Scope: `D27`, `D23` (sprite keys), `D21`, `D24`, `D30`, Section 5 doc drift.
1. **`D27`:** Remove the stray `'` before `.bcard .b-mods` in `css/style.css` (line 140) and verify `.unit-info-popup` parses cleanly.
2. **`D23` (`src/client/sprites.js`):** Deduplicate `DEFAULT_SPRITE_MANIFEST` by removing the earlier duplicate definitions of `hexTile`, `hexRingSelect`, `hexRingAttack`, `hexRingMove`, and `compassRose`, keeping one canonical entry per key.
3. **`D21`:** Replace empty `catch` blocks in `rules/actions.js` with contextual error logging/surfacing rather than silently swallowing round-event or income failures.
4. **`D24`:** Replace hardcoded `infantry` / `cavalry` / `artillery` keys in `upkeepPerUnit` and hardcoded unit key lists in fog code with the active pack's `unitKeys`.
5. **`D30` & docs:** Replace leftover `METERED_DOMAIN = "woody-checkers"` in `wrangler.toml` with the project's domain or a placeholder env var, deduplicate root vs. `docs/` markdown copies, and update `README.md`, `TESTING.md`, and `banner-wars-flow-issues.md` to reflect `lake` / `farmland` / `ruins` and merged `base`.

**Exit gate:**
- Zero duplicate object keys in `src/client/sprites.js`.
- CSS parses with zero syntax errors around line 140 of `css/style.css`.
- Full Batch 3 test matrix remains green with zero digest changes.