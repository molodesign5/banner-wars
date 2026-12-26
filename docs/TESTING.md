# Testing in isolation

Every layer of Banner Wars can be run on its own, without a game, a map, players or a network. The same engines and views the real game uses are driven by small harnesses. TypeScript is emitted to `dist/`; `npm test` builds first.

## Layers

| Layer | Headless (Node) | In the browser | Live in the game |
|---|---|---|---|
| **Battle** (`src/shared/battle.ts`) | `npm run bench:battle`, `tools/battle-cli.mjs`, `testbench.ts` | **Sandbox page, Battle tab** | tactical battle screen |
| **Mini-games** (`src/shared/minigames.ts`) | `npm run bench:minigame`, `tools/minigame-cli.mjs` | **Sandbox page, Mini-games tab** | Citadel Raid / Rail Dash overlay |
| Rules engine, AI, map | `npm run test:rules` | | game page |
| Signed host/client sync | `npm run test:net` | | |
| Relay Room | `npm run test:relay`, `npm run test:worker` (real workerd) | | |
| WebRTC upgrade / fallback | `npm run test:rtc`, `npm run test:webrtc` (real WebRTC) | | |
| Battle + mini-game benches, auto-resolve mode | `npm run test:bench` | | |
| UI pages | `npm run test:ui` (jsdom) | | |

`npm test` builds with `tsc --noCheck`, then runs the default headless suites. `npm run typecheck` currently reports outstanding typing errors. `test:worker`, `test:webrtc` and `test:ui` need `npm install` (Miniflare, werift, jsdom are dev dependencies); run `npm run build` before these individual scripts.

## Sandbox page

Run `npm start` and open **http://localhost:5173/sandbox.html**.

**Battle tab**
- Set units for both sides (infantry / cavalry / artillery), terrain, fortress, seed, and each side's strength (85% reproduces a failed Citadel Raid, 70% a good one for the defenders).
- Choose who controls each side: **Human** (you play it on the real battle screen) or **Computer**. Human vs human, human vs computer and computer vs computer all work.
- **Start battle** plays it out on the real battle view; **Auto-resolve once** shows only the result; **Computer vs computer stats** runs N battles with different seeds and reports win rates, average rounds and losses.
- Presets cover typical situations. **Scenario JSON** copies a setup so a problem can be reproduced exactly (same seed, same outcome).
- After a battle: the result table, the battle log, "Same scenario again" and "Swap sides".

**Mini-games tab**
- Pick Rail Dash or Citadel Raid and a seed. **Play it** opens the real mini-game; **Run the bot** and **Run with no input** show the extremes; **Show the course** lists the obstacles for a seed; **Statistics** compares bot and no-input outcomes over many seeds.
- Every run is shown with its tier, the reward the real rules would grant (from `rewardOf()`, the same function the rules engine uses) and a **verifier replay**: the input log is replayed through `simulate()` exactly as a host does, and must match the live run.
- **Replay an input log** accepts a recorded log (`[[frame,"j"], ...]`) plus a game and seed, which is how to investigate a disputed or odd result.

## Command line

```
npm run bench:battle                                    # all preset scenarios, 300 battles each
node tools/battle-cli.mjs --a "i=8,a=2" --d "i=8" --terrain hill --fortress --def-hp 0.7 --n 1000
node tools/battle-cli.mjs --a "i=8" --d "i=8" --seed 5 --log      # one battle, full log
npm run bench:minigame                                   # bot vs idle over 100 seeds, both games
node tools/minigame-cli.mjs --game citadel --course --seed 7
node tools/minigame-cli.mjs --game rail --seed 3 --replay inputs.json
```

## Auto-resolved battles

When starting a game you can choose **Auto-resolve every battle**. The engine then plays both sides with the battle AI, deterministically from the seed, so the step log still replays identically on every peer. Mini-games (Citadel Raid, Rail Dash) still apply before the battle. Programmatically: `createGame({ players, battleMode: 'auto' })`, and over the network the host's config carries `battleMode` to everyone.

## Design notes: why this works

- **Engines are pure.** `battle.ts` and `minigames.ts` take plain data and return plain data; no DOM, clock or `Math.random`.
- **One shared test bench** (`src/shared/testbench.ts`) is used by the CLIs, the sandbox page and the tests, so they cannot disagree.
- **Views take a view model, not the game.** `BattleView.update(battle, { human, ctrl, colors, territoryName })` and `playMinigame({ game, seed })` know nothing about territories or players. The game page and the sandbox are just two callers.
- **Overlays are mountable** (`src/client/overlays.ts`), so any page can host the real views.
- **Rewards have one source of truth** (`rewardOf()` in `minigames.ts`), used by the rules engine, the sandbox and the tests.
- **Mini-game bot** (`botInputs`) lives in the test bench and is also used inside full AI games in `test:bench` to check that real rewards are applied.

## Balance findings from the bench (not tuned yet)

Running `npm run bench:battle` shows, among other things, that an even 8 infantry vs 8 infantry fight on plain ground is won by the **attackers about 85% of the time**. The attacker moves first and the battle is short, so the first strike dominates. This is a design decision to tune (for example, give the defender the first move, a small defensive bonus on plain ground, or deploy the sides closer together) and the sandbox is the place to try variants.
