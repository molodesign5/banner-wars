# Unit bonuses, damage types and magic (proposal)

Status: proposal, not implemented.

## 1. What an admin can do today

`combat.json` → `matchup` is an attacker-versus-defender multiplier, editable in the sandbox Combat tab. `1.5` is +50% damage, `0.75` is -25%. A missing pair counts as `1`.

What is missing: rules for groups of units ("all mounted"), damage types, resistances and spells.

## 2. Damage types and resistances

`atk` stays the unit's strength. Two optional fields in `units.json` say what kind of damage it deals and how it takes each kind.

```json
{
  "m": { "name": "Magi", "short": "Mag", "cost": 7, "atk": 5, "hp": 7, "move": 2, "range": 2,
         "traits": ["caster"], "damage": { "arcane": 0.8, "physical": 0.2 } },
  "k": { "name": "Ironclads", "short": "Irn", "cost": 8, "atk": 4, "hp": 14, "move": 1, "range": 1,
         "traits": ["armored"], "resist": { "physical": 0.5, "arcane": 1.5 } }
}
```

- `damage` holds shares that add up to 1. The default is 100% physical.
- `resist` multiplies damage **taken**: below 1 protects, above 1 is a weakness. The default is 1.

One new damage rule combines them: `factor = sum(share × resist)`.

Example: 6 Magi hit Ironclads. Base damage is 6 × 5 = 30. The factor is 0.8 × 1.5 + 0.2 × 0.5 = 1.3, so the hit is 39 before other modifiers and the random roll.

## 3. Bonus and malus rules as data

In `combat.json`, one entry per rule:

```json
"bonuses": {
  "antiCavalry":  { "label": "Braced pikes", "when": { "attackerTrait": "pike", "defenderTrait": "mounted" }, "mult": 1.5 },
  "forestCaster": { "label": "Wild magic",   "when": { "attackerTrait": "caster", "attackerTile": "f" }, "mult": 1.2 },
  "holdTheLine":  { "label": "Hold the line","when": { "defenderTrait": "armored", "defenderSide": "D" }, "mult": 0.85 }
}
```

- All conditions in `when` must match. Start with `attackerTrait`, `defenderTrait`, `attackerUnit`, `defenderUnit`, `attackerTile`, `defenderTile`, `defenderSide`, `damageType` and `counter`.
- Rules are keyed by id, not listed in an array, so a child pack can add or override one. Arrays would be replaced whole.
- To switch off an inherited rule, set `mult` to `1`.

## 4. Magic

**Passive magic (data only, once built).** A damage type can skip protections:

```json
"damageTypes": {
  "physical": {},
  "arcane":   { "ignores": ["fortress", "defenderTile"] },
  "fire":     { "ignores": [] }
}
```

For mixed damage, the simplest rule is that a modifier is skipped only if every type the unit deals ignores it.

**Active spells (needs engine work).** Fireball, heal or slow are new battle actions, not multipliers.

```json
"spells": {
  "fireball": { "op": "damageArea", "type": "fire", "power": 12, "radius": 1, "range": 3, "cooldown": 2 },
  "mend":     { "op": "heal", "power": 8, "range": 2, "cooldown": 2 }
}
```

The `abilities` object in `rules/battle.js` is currently empty and `battle.js` does not call it. Spells need a `cast` action, cooldowns in the battle state, AI support, UI, and validation in the rules engine.

## 5. Changes needed

| Area | Change |
|---|---|
| `rules/battle.js` | Add `resist` and `bonuses` damage rules; bump `rulesVersion` |
| `battle.js` | Honour `ignores` in `explainDamage`; give each bonus its own preview chip |
| `validate.js` | Check shares, positive multipliers, known traits, types and condition names |
| `config.json` | Declare new traits in `traits`, or validation rejects them |
| Sandbox | Build unit count inputs and result summaries from the pack (they assume `i`, `c`, `a`) |

## 6. Admin view

1. **First: JSON only.** Edit in the raw JSON box, with validation messages.
2. **Next: two tables.** A unit × damage type grid for resistances, and a list of bonus rules with dropdowns for conditions.
3. **Always: a test button.** Pick attacker, defender and tile, and show the factor breakdown from `explainDamage`.

## 7. Guard rails

- Cap the combined multiplier, for example between 0.25 and 3, so stacked bonuses cannot run away.
- Packs without the new fields must produce the same numbers as today. Confirm with `npm run test:baseline`.
- Run the battle bench after each balance change.

## 8. Suggested order

1. Damage types and resistances.
2. Bonus rules.
3. Dynamic unit inputs in the sandbox, then add a Magi unit in a `frontier` or new `arcane` pack.
4. `ignores`.
5. Active spells.
