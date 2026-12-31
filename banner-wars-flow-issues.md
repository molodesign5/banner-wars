# Banner Wars: board-game flow implementation review

Checked against `banner-wars-boardgame-flow.md`, repository `molodesign5/banner-wars`, commit `019c29e`, Node 22.
No project code was changed.

**Verdict:** the default `base` game still works (all 168 baseline digests match and `npm test` passes), but player-built setup and the `catanHybrid` pack are not playable. The existing tests do not cover those paths.

Evidence: **[run]** = reproduced by a script, **[read]** = found by reading the code.

## Critical: the game breaks

### C1. Rounds never advance under the flow cursor [run]
`applyFlowAction` (`rules/actions.js`, ~line 48) handles `END_PHASE` / `END_TURN` with `advanceCursor` only and never calls `turn.nextTurn`.
- `st.round` stays 1 while `cursor.round` climbs (117 after passing repeatedly, with `maxRounds: 2`).
- No income, upkeep, unit unlocking, round events, event deck, storm or round-limit handling.
- Affects `catanHybrid`, and `setupTest` or `catanHybrid` after any player setup.

**Fix:** run the round and turn hooks when the cursor changes seat or round, and keep `st.round` / `st.current` in step. For packs with the default flow (`setupTest`), drop the cursor after setup so the normal turn path is used.

### C2. Setup places units the engine does not know [run]
`unitsPerPlayer` is `{ infantry, cavalry }` (`setupTest/index.js`, `catanHybrid/index.js`), but unit keys are `i`, `c`, `a`. A territory ends up as `{ i:0, c:0, a:0, infantry:1 }`, so the placed units cannot move or fight as units.

**Fix:** use `i` and `c`, and have pack validation reject unknown unit keys.

### C3. A player-built map has no adjacency [run]
`PLACE_HEX` never updates `st.adj`, which stays `{}`. `neighborsOf` accepts the empty object, so no territory has neighbours and no move or attack is possible.

**Fix:** rebuild with `deriveHexAdjacency` after each placement.

### C4. Player-built hexes have no game properties [run]
Hexes get no `name`, `income`, `fortress` or `railway`. `"fortress"` and `"railway"` are stored as terrain names that battles and mini-games do not recognise.
- No Citadel Raid or Rail Dash on these maps, and no fortress defence.
- The map draws the name as `undefined`, and the terrain art is not set [read].

**Fix:** map each pool entry to a `hexagones.json` definition and copy its properties.

### C5. Map build with automatic placement leaves nobody owning anything [run]
The game enters `main` with every hex unowned and empty. All that happens is End turn, forever.

**Fix:** after `build_map`, run the normal starting distribution.

### C6. Automatic map with player placement blocks human players [read]
Auto-generated hexes use `owner: -1`. `main.js` (~line 375) tests `owner == null`, so no hex counts as unowned and clicks on them are ignored. AI works because it also checks `< 0`. Unclaimed territories are also left with 0 defenders [run: 9 of them with 3 players].

**Fix:** treat `null` and `-1` alike, and garrison the neutral territories.

### C7. The AI ignores phases [run]
It proposes `RECRUIT` against real gold, not counting orders already staged ("Not enough gold"), and also proposes `RECRUIT` in the Maneuver phase. In the browser the fallback ends the phase for it. `HostSession.runAi` just stops on a rejected action, so an online game can stall [read].

**Fix:** choose actions from the current phase's `allowedActions`, using the projected state.

### C8. Battle AI and `catanHybrid` disagree on `BATTLE_HOLD` [run]
The `battle_strike` phase omits `BATTLE_HOLD`, which the AI uses (1,358 rejections in 300 battles). Each rejection forces the phase to end, which distorts outcomes.

**Fix:** add `BATTLE_HOLD` to the phase, or always allow it.

## High: wrong results or cheating

### H1. Any player can act in another's setup turn [run]
`setupHandlers.js` (~line 28) checks `a.seat`, which the client supplies, instead of `a.by`, which the host stamps. Seat 2 successfully placed a hex as seat 0.

**Fix:** check `a.by`.

### H2. End-game conditions are skipped for map actions [run/read]
`applyAction` returns the flow result (`actions.js`, ~line 34) before reaching `checkEndGame`. Conditions are only evaluated on other paths, such as battles and mini-games.

### H3. The 10-VP target is already met at the start with 2 players [run]
Starting scores are 12 and 11. Once H2 is fixed, or after the first battle, the game ends at once. With 3 or 4 players, starting scores are already 6 to 8.

**Fix:** raise or scale the target.

### H4. The winner may not be the player who met the condition [read]
`checkEndGame` picks `standings[0]` by tie-breakers for every condition, including territory ratio and last standing. It also ignores the game's `winPct` and `maxRounds` settings. Fortress points are never counted on the classic map, whose state has no `fortress` field.

### H5. Eliminated players keep taking turns [run]
`cursor.alive` is set once and never updated. A simultaneous phase also waits for the eliminated seat.

### H6. Sealed orders are not secret [run/read]
`projectPending(state, null)` shows every seat's orders in hot-seat play. Online, staged actions are in the replicated state and step log, so a modified client can read them. Only the display hides them.

**Fix:** true secrecy needs a commit and reveal step. Otherwise, document the limit.

### H7. Bank trading destroys value [run/read]
No resource list exists: trading 7 gold at 4:1 removed all 7 gold and gave 1 `wood`, which nothing uses. The remainder is lost and there is no UI for it.

## Spec items missing or not wired up

| Item | State |
|---|---|
| Terrain / unit tray with counts (4d.2) | Missing; the first available type is picked automatically [read] |
| Rotate button (4d.3) | Only the R key was found [read] |
| Fog of war | `HostSession.projectState` is never called, and calls a `game.rulesFor` that does not exist [read] |
| `deferredResolution` | Not implemented; removed from the pack config |
| `turnOrderBid`, `playerTrading`, `autoSkipEmpty` | No behaviour |
| `PLAY_MINIGAME`, `SKIP_MINIGAME` | Listed in the pack, but the engine uses `MINIGAME_RESULT` / `MINIGAME_SKIP` |
| Online lobby map build / placement options | Not offered (`home.js`), so online `catanHybrid` skips setup |
| `setupTest` digest tests (4e) | None in `baseline.json` or `baseline-test.mjs` |
| `catanHybrid` end-to-end (Milestone 5) | Fails, see C1 to C8 |

## Test failures that predate the flow work

These also appear, or are not caused by the flow engine, so treat them separately.
- `ui-smoke-game`: "move/attack dialog opens" fails (also on `7e9d0ff`).
- `ui-smoke-sandbox`: 2 battle-view checks fail (also on `7e9d0ff`).
- `ui-smoke-rules`: `rules.html` does not exist.
- `rules-version-test`: rule file hashes do not match the lock file. It is not part of `npm test`, although the flow spec relies on this check.

## Suggested fix order
1. C1 (rounds), then H2 to H4 (end game).
2. C2 to C6 (setup), plus H1.
3. C7 and C8 (AI), then H5.
4. Add headless tests that play `setupTest` and `catanHybrid` to the end, in all four build/placement combinations, and include them in `npm test`.
5. H6, H7 and the missing items.

## Not checked
No real browser or touch testing, no live Worker or WebRTC session, and no full online game with the flow packs. Fixing C1 may expose further bugs that are currently unreachable.
