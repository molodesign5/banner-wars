// Run with: npm run test:packs
import { registerPack, getPack } from '../src/shared/packs/index.js';
import { checkPack } from '../src/shared/packs/validate.js';
import { createGame, applyAction } from '../src/shared/rules.js';
import { nextAiAction } from '../src/shared/ai.js';
import { bannerWars, replay } from '../src/shared/gamedef.js';
import { rollEvent } from '../src/shared/events.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };

// A fourth unit, with no start tile, on top of the classic pack.
const four = registerPack({
  manifest: { id: 'test-four', version: 1, name: 'Four units', extends: 'classic' },
  units: { s: { name: 'Scouts', short: 'Sct', cost: 3, atk: 3, hp: 8, move: 4, range: 1, traits: ['mounted'], aiRatio: 3 } },
}, {});
ok(four.unitKeys.join() === 'i,c,a,s' && getPack().unitKeys.join() === 'i,c,a', 'a pack can add a unit without changing classic');

for (const mapMode of ['classic', 'hex']) for (const battleMode of ['auto', 'manual']) {
  let recruited = 0, fought = false, finished = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const config = { players: [{ ai: true }, { ai: true }, { ai: true }], seed, mapMode, battleMode, pack: 'test-four', maxRounds: 40 };
    let st = createGame(config);
    const steps = [];
    for (let n = 0; n < 40000 && st.phase !== 'gameover'; n++) {
      const act = nextAiAction(st);
      const r = applyAction(st, act);
      if (!r.ok) { ok(false, `${mapMode}/${battleMode}/${seed}: ${r.error}`); break; }
      steps.push(act); st = r.state;
      if (act.type === 'RECRUIT' && act.unit === 's') recruited++;
      if (st.battle?.stacks.some(x => x.type === 's')) fought = true;
    }
    if (st.phase === 'gameover') finished++;
    ok(Object.values(st.territories).every(t => Object.values(t.units).every(Number.isInteger)), `${mapMode}/${battleMode}/${seed}: unit counts stay whole numbers`);
    if (seed === 1) ok(bannerWars.digest(replay(config, steps)) === bannerWars.digest(st), `${mapMode}/${battleMode}: replay gives the same digest`);
  }
  ok(finished === 6 && recruited > 0 && (battleMode === 'auto' || fought), `${mapMode}/${battleMode}: 6 games finished, scouts recruited ${recruited} times`);
}

const st = createGame({ players: [{}, {}], seed: 3 });
const mine = Object.keys(st.territories).find(id => st.territories[id].owner === st.current);
for (const unit of ['s', 'constructor', '__proto__', 'toString']) {
  ok(!applyAction(st, { type: 'RECRUIT', by: st.current, territory: mine, unit, count: 1 }).ok, `classic rejects recruiting "${unit}"`);
}

let message = '';
try { createGame({ players: [{}, {}], seed: 1, pack: { id: 'classic', hash: 'something-else' } }); } catch (e) { message = e.message; }
ok(/different version/.test(message), 'a peer with different rules is refused');

registerPack({ manifest: { id: 'test-bad-event', version: 1, name: 'x', extends: 'classic' }, config: { eventChance: 1 } }, {});
const broken = { settings: { pack: { id: 'test-bad-event' } }, rng: { s: 1 } };
getPack('test-bad-event').events.splice(0, Infinity, { id: 'new_event', weight: 1, title: 'New' });
rollEvent(broken);
ok(broken.event === null, 'an event with no effect is skipped instead of blocking End turn');
ok(checkPack({ ...getPack().raw, units: { x: { name: 'X', short: 'X' } } }).length > 0, 'validation reports a broken unit file');

if (failed) { console.error(`\n${failed} pack check(s) failed`); process.exit(1); }
console.log('\nAll pack checks passed.');
