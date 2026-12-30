import assert from 'node:assert/strict';
import { canRunAction, createCursor, makeSeatOrder, recordAction, advanceCursor, validateFlow } from '../src/shared/engine/flowCursor.js';
import { getPack, registerPack } from '../src/shared/packs/index.js';
import { applyAction, createGame } from '../src/shared/rules.js';

const state = { current: 0, round: 1, players: [{ id: 0 }, { id: 1 }, { id: 2 }] };
const pack = { flow: { mapTurn: { seatOrder: 'round_robin', phases: [
  { id: 'one', cadence: 'round_robin', actionBudget: 1, allowedActions: ['MOVE'] },
  { id: 'many', cadence: 'round_robin', actionBudget: 'all', allowedActions: ['ATTACK'] },
] } } };

let cursor = createCursor(pack, state);
assert.equal(canRunAction(cursor, pack, { type: 'MOVE' }).ok, true, 'one-budget phase accepts its action');
cursor = recordAction(cursor, pack, { type: 'MOVE' });
assert.equal(canRunAction(cursor, pack, { type: 'MOVE' }).ok, false, 'one-budget phase rejects a second action');
cursor = advanceCursor(cursor, pack);
assert.equal(cursor.activeSeat, 1, 'one-budget action advances to next seat');
cursor = advanceCursor(cursor, pack);
assert.equal(cursor.activeSeat, 2, 'round-robin continues through each seat');
cursor = advanceCursor(cursor, pack);
assert.equal(cursor.phaseIndex, 1, 'round-robin advances phase after all seats');
assert.equal(canRunAction(cursor, pack, { type: 'ATTACK' }).ok, true, 'unlimited phase accepts multiple actions');
cursor = recordAction(cursor, pack, { type: 'ATTACK' });
assert.equal(canRunAction(cursor, pack, { type: 'ATTACK' }).ok, true, 'all budget remains unlimited');

assert.deepEqual(makeSeatOrder(3, 'snake'), [0, 1, 2, 2, 1, 0], 'snake order follows the standard endpoint-duplicating sequence');
const skipped = createCursor(pack, { ...state, players: state.players.map((p, i) => ({ ...p, alive: i !== 1 })) });
const next = advanceCursor(skipped, pack);
assert.equal(next.activeSeat, 2, 'eliminated seats are skipped');

const simultaneous = { flow: { mapTurn: { phases: [{ id: 'buy', cadence: 'simultaneous', actionBudget: 'all', allowedActions: ['RECRUIT'] }] } } };
let barrier = createCursor(simultaneous, state);
barrier = recordAction(barrier, simultaneous, { type: 'RECRUIT', count: 1 }, 0);
barrier = advanceCursor(barrier, simultaneous, { seatId: 0 });
assert.equal(barrier.phaseIndex, 0, 'simultaneous phase waits for all seats');
barrier = advanceCursor(barrier, simultaneous, { seatId: 1 });
barrier = advanceCursor(barrier, simultaneous, { seatId: 2 });
assert.equal(barrier.phaseIndex, 0, 'single-phase simultaneous flow wraps to itself');
assert.equal(barrier.pendingOrders[0], undefined, 'barrier clears submitted orders when it closes');

assert.equal(validateFlow({ flow: { mapTurn: { phases: [{ cadence: 'round_robin', actionBudget: 0, allowedActions: ['MOVE'] }] } } }).length, 1, 'invalid budget is rejected');

const base = getPack('base');
const integrationData = structuredClone(base.raw);
integrationData.manifest = { ...integrationData.manifest, id: 'flow-integration-test', name: 'Flow integration test', extends: 'base' };
integrationData.flow = {
  ...structuredClone(base.flow),
  mapTurn: { seatOrder: 'round_robin', phases: [
    { id: 'buy', label: 'Buy', cadence: 'simultaneous', actionBudget: 'all', allowedActions: ['RECRUIT'] },
    { id: 'move', label: 'Move', cadence: 'round_robin', actionBudget: 1, allowedActions: ['MOVE'] },
    { id: 'combat', label: 'Combat', cadence: 'round_robin', actionBudget: 'all', allowedActions: ['ATTACK'] },
  ] },
};
registerPack(integrationData);
let game = createGame({ pack: 'flow-integration-test', seed: 11, players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
const basic = base.roles.basic;
const initialCount = seat => Object.values(game.territories).filter(t => t.owner === seat).reduce((n, t) => n + t.units[basic], 0);
const beforeBuys = [0, 1, 2].map(initialCount);
for (const seat of [0, 1, 2]) {
  const territory = Object.keys(game.territories).find(id => game.territories[id].owner === seat);
  const staged = applyAction(game, { type: 'RECRUIT', by: seat, territory, unit: basic, count: 1 });
  assert.equal(staged.ok, true, `seat ${seat} can stage a valid buy: ${staged.error}`);
  game = staged.state;
  assert.equal(initialCount(seat), beforeBuys[seat], 'staged purchases do not apply before the barrier');
  game = applyAction(game, { type: 'END_PHASE', by: seat }).state;
}
assert.equal(game.cursor.phaseIndex, 1, 'simultaneous barrier advances to the movement phase');
assert.deepEqual([0, 1, 2].map(initialCount), beforeBuys.map(n => n + 1), 'barrier flushes purchases in seat order');
assert.deepEqual(game.cursor.pendingOrders, {}, 'barrier clears staged orders');
assert.equal(applyAction(game, { type: 'ATTACK', by: game.cursor.activeSeat, from: 'missing', to: 'missing', units: {} }).ok, false, 'actions outside the active phase are rejected');
console.log('Flow cursor checks passed.');
