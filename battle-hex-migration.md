# Migrating `battle.js` to Hexes and Self-Describing Rule Modifiers (v2)

This guide updates the migration plan directly against your actual `battle.js` implementation (`W = 8`, `H = 6`, `MAX_ROUNDS = 8`, `b.tiles[y][x]`, `reachable`, `targetsFrom`, `calcDamage`, `move`, `attack`, `aiAction`, and `R.rules.battle.damageModifiers`).

---

## 1. Keeping Offset `(x, y)` in State While Using Hex Math

Because `battle.js` already stores `b.tiles[y][x]` as a `6 x 8` row-major array and serializes stack positions and actions as `{ x, y }` (`deploy`, `stackAt`, `move`, `perform`, `aiAction`), the cleanest zero-churn migration keeps `(x, y)` as **odd-r offset coordinates** (pointy-top hexes, odd rows `y & 1` shifted right by half a hex) and converts to axial `(q, r)` only inside `neighbors` and `dist`.

That means:

- `W = 8`, `H = 6`, `b.tiles[y][x]`, `R.units[k].start?.[side]`, `perform` (`{ type: 'move', stack, x, y }`), and `aiAction` keep their exact data shapes.
- `key(x, y)` stays `x + ',' + y`.
- All neighbor and range calculations become exact integer hex math with no floating point or trigonometry in `battle.js`.

```js
// Replace DIRS and dist in battle.js:
const ODD_R_DIRS = [
  // Even rows (y & 1 === 0)
  [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]],
  // Odd rows (y & 1 === 1)
  [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]],
];

const neighbors = (x, y) => ODD_R_DIRS[y & 1].map(([dx, dy]) => [x + dx, y + dy]);

const toAxial = (x, y) => [x - ((y - (y & 1)) >> 1), y];

const dist = (a, x, y) => {
  const [aq, ar] = toAxial(a.x, a.y);
  const [bq, br] = toAxial(x, y);
  const dq = aq - bq;
  const dr = ar - br;
  const ds = (-aq - ar) - (-bq - br);
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(ds)) >> 1;
};
```

### Exact Line Changes in `battle.js`

1. **`reachable(b, s)`:** Replace `for (const [dx, dy] of DIRS) { const nx = x + dx, ny = y + dy; ... }` with `for (const [nx, ny] of neighbors(x, y)) { ... }`.
2. **`move(b, id, x, y)`:** Replace `s.moveDist = Math.abs(s.x - x) + Math.abs(s.y - y);` with `s.moveDist = dist(s, x, y);` so any `damageModifiers` entry reading `ctx.att.moveDist` (for example a charge bonus) measures hex steps rather than Manhattan distance.
3. **`targetsFrom`, `calcDamage`, `attack`, and `aiAction`:** Already call `dist(...)`, so they automatically switch to hex distance with zero signature changes.
4. **Counterattack range check in `attack`:** `d0 <= R.units[t.type].range` now checks hex distance `d0` automatically.

---

## 2. Making Every Bonus and Malus Self-Describing in Rules

Your `calcDamage` already runs rule-driven modifiers through `R.rules?.battle?.damageModifiers ?? []`, passing `ctx` with `att`, `def`, `distance`, `from`, `counter`, `battle`, `mods`, `has`, and `tileMod`. Right now, however, two gaps prevent the map UI from showing every bonus and malus straight from the rules without duplicating logic:

1. `R.combat.matchup[att.type]?.[def.type]` is multiplied outside `damageModifiers`, so it is invisible to modifier inspection.
2. Each modifier `m` in `damageModifiers` only returns a bare number (`m.apply(ctx) ?? 1`), with no structured metadata (`id`, `label`, `short`, `scope`, `target`) for the map to display.

### 2.1 Upgrade Modifier Entries in the Pack

Give every entry in `R.rules.battle.damageModifiers` metadata alongside `apply(ctx)` (and move `R.combat.matchup` into that same list as a normal entry):

```js
// Inside the pack's rules.battle.damageModifiers array:
{
  id: 'matchup',
  label: ctx => `${ctx.att.type} vs ${ctx.def.type}`,
  short: 'MATCH',
  scope: 'pair', // 'tile' | 'stack' | 'pair' | 'battle'
  apply: ctx => ctx.matchup,
},
{
  id: 'attackerTerrain',
  label: ctx => ctx.tileLabel(ctx.from, 'atk'),
  short: 'ATK',
  scope: 'tile',
  apply: ctx => ctx.tileMod(ctx.from, 'atk'),
},
{
  id: 'defenderTerrain',
  label: ctx => ctx.tileLabel({ x: ctx.def.x, y: ctx.def.y }, 'def'),
  short: 'DEF',
  scope: 'tile',
  apply: ctx => ctx.tileMod({ x: ctx.def.x, y: ctx.def.y }, 'def'),
},
// Keep existing charge, fortress, counter, attackerEffects, and defenderEffects entries
// in the same format with id, label, short, scope, and apply(ctx).
```

Also expose display labels on each tile definition in `R.terrain.tiles[code]` (for example `name`, `short`, and optional `atkLabel` / `defLabel`) so terrain badges and tooltips come strictly from the pack.

### 2.2 Export `explainDamage` and Reuse It Inside `calcDamage`

Replace the loop inside `calcDamage` with a shared `explainDamage` function that evaluates every modifier once and returns both the final damage (`total`) and the exact non-neutral breakdown (`factors`):

```js
function buildCombatCtx(b, R, att, ax, ay, def, counter) {
  const MODS = R.combat.modifiers;
  const tileAt = pos => R.terrain.tiles[b.tiles[pos.y][pos.x]];
  return {
    att,
    def,
    distance: dist(def, ax, ay),
    from: { x: ax, y: ay },
    counter,
    battle: b,
    mods: MODS,
    matchup: R.combat.matchup[att.type]?.[def.type] ?? 1,
    has: (u, trait) => hasTrait(R, u.type, trait),
    tileMod: (pos, kind) => {
      const code = tileAt(pos)?.[kind];
      return code ? MODS[code] : 1;
    },
    tileLabel: (pos, kind) => tileAt(pos)?.[`${kind}Label`] ?? tileAt(pos)?.name ?? '',
  };
}

/**
 * Returns base damage, final unrolled damage, and every active bonus/malus (mult !== 1).
 * Both combat execution and map UI read from this single function.
 */
export function explainDamage(b, att, ax, ay, def, counter = false) {
  const R = rulesFor(b);
  const ctx = buildCombatCtx(b, R, att, ax, ay, def, counter);
  const base = count(att) * R.units[att.type].atk;
  const modifiers = R.rules?.battle?.damageModifiers ?? [];
  const factors = [];
  let total = base;

  for (const m of modifiers) {
    const mult = m.apply(ctx) ?? 1;
    if (Math.abs(mult - 1) < 1e-6) continue;
    total *= mult;
    const rawLabel = typeof m.label === 'function' ? m.label(ctx) : (m.label ?? m.id);
    factors.push({
      id: m.id,
      short: m.short ?? m.id,
      label: rawLabel,
      scope: m.scope ?? 'pair',
      mult: Math.round(mult * 100) / 100,
      pct: Math.round((mult - 1) * 100),
      kind: mult > 1 ? 'bonus' : 'malus',
    });
  }

  // Keep backwards compatibility if a custom pack has not yet moved matchup into damageModifiers.
  const hasMatchupEntry = modifiers.some(m => m.id === 'matchup');
  if (!hasMatchupEntry && Math.abs(ctx.matchup - 1) >= 1e-6) {
    total *= ctx.matchup;
    factors.unshift({
      id: 'matchup',
      short: 'MATCH',
      label: `${att.type} vs ${def.type}`,
      scope: 'pair',
      mult: Math.round(ctx.matchup * 100) / 100,
      pct: Math.round((ctx.matchup - 1) * 100),
      kind: ctx.matchup > 1 ? 'bonus' : 'malus',
    });
  }

  return { base: r1(base), total, factors };
}

export function calcDamage(b, att, ax, ay, def, counter = false) {
  return explainDamage(b, att, ax, ay, def, counter).total;
}
```

### 2.3 Export `tileModifiers(b, x, y)` for Static Hex Badges

For unoccupied hexes (before a player hovers an enemy stack), export a small helper that reads `R.terrain.tiles[code]` and `R.combat.modifiers` directly:

```js
export function tileModifiers(b, x, y) {
  const R = rulesFor(b);
  const MODS = R.combat.modifiers;
  const def = R.terrain.tiles[b.tiles[y][x]];
  const badges = [];
  if (!def) return badges;

  if (def.passable === false) {
    badges.push({ id: 'impassable', short: 'BLOCK', label: def.name ?? 'Impassable', kind: 'malus' });
    return badges;
  }
  if (def.moveCost > 1) {
    badges.push({
      id: 'moveCost',
      short: `MP ${def.moveCost}`,
      label: `Move cost ${def.moveCost}`,
      kind: 'malus',
    });
  }
  for (const slot of ['atk', 'def']) {
    const code = def[slot];
    const mult = code ? MODS[code] : 1;
    if (!code || Math.abs(mult - 1) < 1e-6) continue;
    const pct = Math.round((mult - 1) * 100);
    // Note: for 'def' damage-taken multipliers, < 1 reduces incoming damage (a bonus for the occupant).
    const isBonus = slot === 'atk' ? mult > 1 : mult < 1;
    badges.push({
      id: `${slot}:${code}`,
      short: `${slot.toUpperCase()} ${pct > 0 ? '+' : ''}${pct}%`,
      label: def[`${slot}Label`] ?? def.name ?? code,
      kind: isBonus ? 'bonus' : 'malus',
    });
  }
  return badges;
}
```

---

## 3. Displaying Hexes and Modifiers in the Map View

### 3.1 Pointy-Top Odd-R Pixel Projection (Client Only)

Keep pixel projection in the client renderer (`R` = outer hex radius in px):

```js
const SQRT3 = Math.sqrt(3);

export function hexCenter(x, y, R, ox, oy) {
  return {
    px: ox + R * SQRT3 * (x + 0.5 * (y & 1)),
    py: oy + R * 1.5 * y,
  };
}

export function pixelToHex(px, py, R, ox, oy) {
  const lx = px - ox;
  const ly = py - oy;
  const qf = ((SQRT3 / 3) * lx - (1 / 3) * ly) / R;
  const rf = ((2 / 3) * ly) / R;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(-qf - rf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - (-qf - rf));
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { x: q + ((r - (r & 1)) >> 1), y: r };
}
```

### 3.2 Wiring Live Badges Into the UI

1. **Per-hex terrain chips:** When drawing tile `(x, y)`, call `tileModifiers(b, x, y)` and render each badge (`short`, colored by `kind === 'bonus'` vs `'malus'`) along the lower hex edge.
2. **Move preview:** Highlight every key from `reachable(b, selected)` (split `"x,y"` into numbers) and show the path's total movement cost on the hovered hex.
3. **Attack and counterattack preview:** When hovering a target `t` from `targetsFrom(b, selected, fromX, fromY)`, call:
   - `const hit = explainDamage(b, selected, fromX, fromY, t, false);`
   - `const canCounter = dist(t, fromX, fromY) <= R.units[t.type].range;`
   - `const back = canCounter ? explainDamage(b, t, t.x, t.y, selected, true) : null;`
   Display the unrolled expected damage (`r1(hit.total)`) plus variance band (`±${Math.round(R.combat.modifiers.damageVariance * 50)}%` matching `roll()` in `attack`), list every `factor` pill (`label` and signed `pct%`) from `hit.factors`, and show `back` when `canCounter` is true.
4. **Battle-wide flags:** Surface `b.fortress`, `b.attackerEffects`, and `b.defenderEffects` as header chips using the same `factors` generated by `explainDamage` when `scope === 'battle'`.

---

## 4. Verification Steps

1. Confirm `reachable(b, s)` expands up to `6` neighbors on interior hexes and blocks `passable === false` and occupied hexes.
2. Confirm `move` sets `s.moveDist` to hex distance and any distance-based modifier in `R.rules.battle.damageModifiers` reads the same value in both `explainDamage` and `calcDamage`.
3. Verify that `attack` and `aiAction` produce the exact same unrolled damage values as `explainDamage(b, ...).total`.
4. Run `npx tsc --noEmit -p jsconfig.json`, `npm test`, and `npm run test:bench` to verify type checks, deterministic replay digests, and auto-resolve battles.
