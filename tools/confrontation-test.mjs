// Unit tests for Rackham Confrontation combat rules (confrontation.md Step 6).

import assert from 'node:assert/strict';
import * as B from '../src/shared/battle.js';
import { digest } from '../src/shared/hash.js';
import { rulesFor } from '../src/shared/packs/index.js';
import { previewBattleAttack } from '../src/shared/packs/base/rules/battle.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS: ${name}`);
}

test('woundTierFromRoll uses custom thresholds for every tier', () => {
  const custom = { stunned: 3, light: 5, serious: 7, critical: 9, killed: 12 };
  assert.equal(B.woundTierFromRoll(2, custom), 'none');
  assert.equal(B.woundTierFromRoll(3, custom), 'stunned');
  assert.equal(B.woundTierFromRoll(4, custom), 'stunned');
  assert.equal(B.woundTierFromRoll(5, custom), 'light');
  assert.equal(B.woundTierFromRoll(6, custom), 'light');
  assert.equal(B.woundTierFromRoll(7, custom), 'serious');
  assert.equal(B.woundTierFromRoll(8, custom), 'serious');
  assert.equal(B.woundTierFromRoll(9, custom), 'critical');
  assert.equal(B.woundTierFromRoll(11, custom), 'critical');
  assert.equal(B.woundTierFromRoll(12, custom), 'killed');
  assert.equal(B.woundTierFromRoll(20, custom), 'killed');
});

test('applyWoundTier escalates light+light, removes model when w > 3, and syncs count', () => {
  const stack = {
    id: 'A-i', side: 'A', type: 'i', unitHp: 10, hp: 20, n0: 2, count: 2,
    models: [{ w: 0, stunned: false }, { w: 0, stunned: false }],
  };
  B.applyWoundTier(stack, 'light');
  assert.equal(stack.models[0].w, 1);
  assert.equal(stack.count, 2);
  assert.equal(stack.models.length, 2);

  B.applyWoundTier(stack, 'light');
  assert.equal(stack.models[0].w, 2);
  assert.equal(stack.count, 2);

  B.applyWoundTier(stack, 'serious'); // 2 + 2 = 4 > 3 -> removed
  assert.equal(stack.models.length, 1);
  assert.equal(stack.count, 1);
  assert.equal(stack.models[0].w, 0);

  B.applyWoundTier(stack, 'stunned');
  assert.equal(stack.models[0].stunned, true);
  assert.equal(stack.count, 1);

  B.applyWoundTier(stack, 'killed');
  assert.equal(stack.models.length, 0);
  assert.equal(stack.count, 0);
  assert.equal(stack.hp, 0);
});

test('manual mode rejects invalid dice split without mutating b or b.rng', () => {
  const b = B.createBattle({
    pack: 'base',
    attacker: { i: 3 },
    defender: { i: 3 },
    terrain: 'plain',
    seed: 42,
    diceSplitMode: 'manual',
  });
  // Place attacker and defender adjacent for melee
  const att = B.getStack(b, 'A-i');
  const def = B.getStack(b, 'D-i');
  att.x = 3; att.y = 2;
  def.x = 4; def.y = 2;
  b.flowManaged = false;

  const beforeRng = JSON.stringify(b.rng);
  const beforeState = JSON.stringify(b);
  const err = B.perform(b, {
    type: 'attack',
    stack: att.id,
    target: def.id,
    attackDice: 5,
    defenseDice: 5,
    isHumanControlled: true,
  });
  assert.ok(err, 'expected an error for invalid dice split');
  assert.equal(JSON.stringify(b.rng), beforeRng);
  assert.equal(JSON.stringify(b), beforeState);
});

test('auto mode resolves battles without attackDice/defenseDice fields', () => {
  const b = B.createBattle({
    pack: 'base',
    attacker: { i: 4, c: 2 },
    defender: { i: 3 },
    terrain: 'plain',
    seed: 123,
    diceSplitMode: 'auto',
  });
  assert.equal(b.diceSplitMode, 'auto');
  B.autoResolve(b);
  assert.ok(b.result, 'battle should reach a result');
  assert.ok(['A', 'D', 'timeout'].includes(b.result.outcome));
});

test('previewBattleAttack is read-only and does not touch b.rng', () => {
  const b = B.createBattle({
    pack: 'base',
    attacker: { i: 3, a: 2 },
    defender: { i: 3 },
    terrain: 'hill',
    seed: 7,
  });
  const att = B.getStack(b, 'A-i');
  const def = B.getStack(b, 'D-i');
  att.x = 3; att.y = 2;
  def.x = 4; def.y = 2;

  const rngBefore = JSON.stringify(b.rng);
  const stateBefore = JSON.stringify(b);
  const preview = previewBattleAttack(b, att.id, def.id);
  assert.equal(JSON.stringify(b.rng), rngBefore);
  assert.equal(JSON.stringify(b), stateBefore);
  assert.ok(preview.hitChance >= 0 && preview.hitChance <= 1);
  assert.ok(preview.woundChance >= 0 && preview.woundChance <= 1);
  assert.ok(preview.woundProbs && typeof preview.woundProbs.killed === 'number');
});

test('identical seeded battles produce identical digests and survive JSON roundtrip', () => {
  const make = () => {
    const b = B.createBattle({
      pack: 'base',
      attacker: { i: 4, c: 2, a: 1 },
      defender: { i: 3, c: 2, a: 1 },
      terrain: 'forest',
      seed: 999,
      diceSplitMode: 'auto',
    });
    B.autoResolve(b);
    return b;
  };
  const b1 = make();
  const b2 = make();
  assert.equal(digest(b1), digest(b2));
  assert.equal(digest(JSON.parse(JSON.stringify(b1))), digest(b1));
  const R = rulesFor('base');
  assert.ok(R.woundThresholds, 'base pack should expose woundThresholds');
});

console.log(`\nConfrontation tests: ${passed} passed, 0 failed.`);
