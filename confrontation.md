Implement Rackham Confrontation-style unit stats, per-model skirmish wound tracking, data-driven wound thresholds, and a game-start `diceSplitMode` (`'auto'` or `'manual'`) directly inside the `base` pack. Do NOT create a variant pack, do NOT create a new `battleCore.js` file, and keep existing hex grid movement unchanged.

### Hard rules (never violate)
1. Locate existing files with grep before editing (`BATTLE_ATTACK`, `previewBattleAttack`, `infantry`, `createBattle`, `showSetup`). Edit only the real files in this repository.
2. Never call `Math.random()`, `Date.now()`, or `performance.now()` inside `src/shared/`. Use only the battle's existing seeded RNG (`b.rng`).
3. Keep all state strictly plain JSON (objects, arrays, strings, numbers, booleans, `null`). Never store `Map`, `Set`, functions, or class instances on `st` or `b`. `digest(JSON.parse(JSON.stringify(st))) === digest(st)` must hold after every action.
4. Keep `previewBattleAttack(...)` strictly read-only. Never mutate `b`, `stack`, or `b.rng` inside `previewBattleAttack(...)`.

---

### Step 1: Add unit stats and `WOUND_THRESHOLDS` inside `base` data
1. In the `base` unit definitions, keep `mov` and all existing fields intact and add these numeric fields to each unit:
   - `infantry`: `{ ini: 3, att: 3, def: 3, str: 3, res: 3, aim: 0, cou: 3, fear: 0, dis: 2 }`
   - `cavalry`: `{ ini: 4, att: 4, def: 3, str: 4, res: 3, aim: 0, cou: 3, fear: 0, dis: 2 }`
   - `artillery`: `{ ini: 2, att: 1, def: 2, str: 5, res: 2, aim: 4, cou: 2, fear: 0, dis: 2 }`
2. In the same `base` data module, export a single plain-JSON constant so wound cutoffs can be tuned later in one place:
   ```js
   export const WOUND_THRESHOLDS = {
     stunned: 2,
     light: 4,
     serious: 6,
     critical: 8,
     killed: 10,
   };
Use code with caution.
3. Never hardcode 2, 4, 6, 8, or 10 for wound resolution inside battle.js; always read WOUND_THRESHOLDS.

Step 2: Add diceSplitMode ('auto' | 'manual') to game creation and battles

1. Add a Dice split <select> control to the New Game setup UI in both src/client/main.js and src/client/home.js with two options:
	• value 'auto', label Auto-split (fast) (selected by default)
	• value 'manual', label Manual ATK / DEF split
2. Store diceSplitMode ('manual' only if explicitly 'manual', otherwise 'auto') on the game settings object created at game start.
3. In createBattle(...), copy b.diceSplitMode = settings?.diceSplitMode === 'manual' ? 'manual' : 'auto' onto the battle state object b.

Step 3: Initialize per-model skirmish state on every battle stack

1. In createBattle(...), initialize each stack with:
	• stack.models: an array of length stack.count, where every element is { w: 0, stunned: false }.
		• w = 0: Healthy (penalty 0)
		• w = 1: Light wound (penalty -1)
		• w = 2: Serious wound (penalty -2)
		• w = 3: Critical wound (penalty -3)
	• stack.charged = false.
2. Add a small helper syncStackCount(stack) that sets stack.count = stack.models.length and call it every time models are wounded or removed.
3. Add a lazy initializer ensureModels(stack): if an older/test stack lacks Array.isArray(stack.models), create stack.count entries of { w: 0, stunned: false }.
4. During BATTLE_MOVE, if the stack ends adjacent (hex distance 1) to any alive enemy stack, set stack.charged = true. At the start of each new battle round (when phaseIndex wraps back to 0), set stack.charged = false and model.stunned = false for all surviving models.

Step 4: Implement exact dice, hit, parry, and wound helpers in battle.js

Use small, single-purpose helper functions driven by b.rng:
1. rollExplodingD6(rng) (capped at 5 rerolls so it can never infinite-loop):
	• Roll d in 1..6 using b.rng.
	• Record naturalOne = (d === 1) on the first die.
	• Start total = d. While d === 6 and rerolls < 5, roll another d in 1..6 and add d to total.
	• Return { total, naturalOne }.
2. combatDicePool(b, stack):
	• Count alive enemy stacks at hex distance 1 from stack (adjEnemies).
	• Return 2 + Math.max(0, adjEnemies - 1).
3. resolveDiceSplit(b, stack, action, isHumanControlled, isCharging):
	• Let pool = combatDicePool(b, stack).
	• If b.diceSplitMode === 'manual' and isHumanControlled:
		• Read atk = action.attackDice and def = action.defenseDice.
		• If either is provided, validate Number.isInteger(atk) && Number.isInteger(def) && atk >= 0 && def >= 0 && atk + def === pool. If invalid, return { ok: false, error: 'ATK and DEF dice must sum to ' + pool }.
		• If neither is provided, default to atk = Math.ceil(pool / 2), def = pool - atk.
	• If b.diceSplitMode === 'auto' or !isHumanControlled:
		• If isCharging, set atk = pool, def = 0.
		• Otherwise set atk = Math.ceil(pool / 2), def = pool - atk.
	• Return { ok: true, attackDice: atk, defenseDice: def }.
4. woundTierFromRoll(score, thresholds = WOUND_THRESHOLDS):
	• If score >= thresholds.killed, return 'killed'.
	• If score >= thresholds.critical, return 'critical'.
	• If score >= thresholds.serious, return 'serious'.
	• If score >= thresholds.light, return 'light'.
	• If score >= thresholds.stunned, return 'stunned'.
	• Otherwise return 'none'.
5. applyWoundTier(targetStack, tier):
	• Call ensureModels(targetStack). If targetStack.models.length === 0 or tier === 'none', return.
	• Always target index 0 (const m = targetStack.models[0], front-most living model).
	• If tier === 'stunned': set m.stunned = true.
	• If tier === 'killed': remove index 0 (targetStack.models.shift()).
	• If tier === 'light': add 1 to m.w. If m.w > 3, remove index 0.
	• If tier === 'serious': add 2 to m.w. If m.w > 3, remove index 0.
	• If tier === 'critical': add 3 to m.w. If m.w > 3, remove index 0.
	• Call syncStackCount(targetStack).
6. Resolve BATTLE_ATTACK:
	• Penalty for a stack's lead model is const leadW = stack.models[0]?.w || 0 (0, 1, 2, or 3).
	• Ranged attack (attacker.aim > 0 and hex distance > 1):
		• Roll 1 rollExplodingD6(b.rng). Miss if naturalOne.
		• Target number is 6 + Math.max(0, dist - 2) - (onHill ? 1 : 0).
		• If roll.total + attacker.aim >= targetNumber, roll woundRoll = rollExplodingD6(b.rng).total + attacker.str - defender.res, map with woundTierFromRoll(woundRoll, WOUND_THRESHOLDS), and call applyWoundTier(defender, tier). No melee parry dice.
	• Melee clash (hex distance === 1):
		• Compute atkInit = attacker.ini + (attacker.charged ? 2 : 0) - leadW(attacker) and defInit = defender.ini - leadW(defender).
		• Higher effective initiative strikes first (attacker wins ties).
		• Each side rolls attackDice times with rollExplodingD6(b.rng). A die scores a hit when !naturalOne && total + effAtt >= 4 + effDef. Collect the totals of successful hit rolls and sort descending.
		• The defending side rolls defenseDice times with rollExplodingD6(b.rng) (total + effDef). Sort descending and cancel one hit per parry die whose score is >= that hit's score (highest hits first).
		• For each remaining unparried hit, roll woundRoll = rollExplodingD6(b.rng).total + side.str - other.res, convert via woundTierFromRoll(woundRoll, WOUND_THRESHOLDS), and call applyWoundTier(other, tier). Stop early if other.models.length === 0.
7. Update previewBattleAttack(b, attackerId, targetId):
	• Compute analytical hit/wound probabilities using WOUND_THRESHOLDS without calling b.rng and without mutating b.

Step 5: Update src/client/battleView.js

1. Inside the fixed-height hover readout box and stack cards (do NOT remove the fixed height on .battle-side), display compact model wound counts computed from stack.models: H (w === 0), L (w === 1), S (w === 2), C (w === 3), plus stunned count if > 0.
2. When b.diceSplitMode === 'manual', the active seat is human-controlled, and a valid adjacent melee target is selected during battle_strike:
	• Render a compact inline stepper with - / + buttons for ATK and DEF constrained so attackDice >= 0, defenseDice >= 0, and attackDice + defenseDice === combatDicePool(b, selectedStack).
	• Pass { type: 'BATTLE_ATTACK', by: ctrl, stackId, targetId, attackDice, defenseDice } when attacking.
3. When b.diceSplitMode === 'auto', hide the ATK / DEF stepper completely.

Step 6: Tests and verification

1. Add unit tests verifying:
	• woundTierFromRoll reads custom thresholds passed to it and handles none, stunned, light, serious, critical, and killed.
	• applyWoundTier escalates Light + Light to w === 2, removes a model when w > 3, and keeps stack.count === stack.models.length.
	• In 'manual' mode, BATTLE_ATTACK with attackDice + defenseDice !== pool returns { ok: false } without mutating b or b.rng.
	• In 'auto' mode, battles resolve with no attackDice / defenseDice fields required on BATTLE_ATTACK.
	• previewBattleAttack leaves JSON.stringify(b.rng) identical before and after calling it.
	• Two identical seeded battles produce identical digests, and digest(JSON.parse(JSON.stringify(st))) === digest(st) passes.
2. Bump rulesVersion, re-record baseline once, run node --check on every modified JS file, and run the rules and 500-seed bench suites. Print the exact pass/fail output.
