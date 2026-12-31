// Run with: npm test
import { createGame, applyAction, controllerOf, total } from '../src/shared/rules.js';
import { nextAiAction } from '../src/shared/ai.js';
import { TERRITORIES, UNIT_KEYS } from '../src/shared/data.js';
import { Runner, simulate, tierOf, cleanInputs } from '../src/shared/minigames.js';
import { bannerWars, replay, digest, canonical } from '../src/shared/gamedef.js';

let failed = 0;
const ok = (cond, msg) => { if (!cond) { failed++; console.error('FAIL:', msg); } };

// ---- 1. Map graph ---------------------------------------------------------------------------
{
  const __adjState = createGame({ players: [{}, {}], seed: 1 });
  const ADJ = __adjState.adj;
  const ids = TERRITORIES.map(t => t.id);
  for (const id of ids) {
    ok(ADJ[id].length >= 2, `${id} has at least 2 neighbours (${ADJ[id].length})`);
    for (const nb of ADJ[id]) ok(ADJ[nb].includes(id), `adjacency ${id}<->${nb} is symmetric`);
  }
  const seen = new Set([ids[0]]), q = [ids[0]];
  while (q.length) for (const nb of ADJ[q.shift()]) if (!seen.has(nb)) { seen.add(nb); q.push(nb); }
  ok(seen.size === ids.length, 'map is connected');
  const avg = ids.reduce((n, id) => n + ADJ[id].length, 0) / ids.length;
  console.log(`map: ${ids.length} territories, avg ${avg.toFixed(1)} neighbours`);
}

// ---- 2. Mini-games: bot + replay determinism ------------------------------------------------
function botRun(game, seed) {
  const r = new Runner(game, seed), inputs = [];
  while (!r.done) {
    const inp = { j: false, a: false };
    const cx = r.x + 9;
    for (const o of r.obs) {
      if (o.dead || o.hit || o.x + o.w < r.x) continue;
      if (o.kind === 'gap') { if (cx >= o.x - 25 && cx < o.x + 4) inp.j = true; }
      else if (o.kind === 'guard') { if (o.x - r.x <= 40 && o.x - r.x > 0) inp.a = true; }
      else if (o.x - r.x <= 45 && o.x - r.x > 0) inp.j = true;
      break;
    }
    if (inp.j) inputs.push([r.frame, 'j']);
    if (inp.a) inputs.push([r.frame, 'a']);
    r.step(inp);
  }
  return { inputs, live: r.result() };
}
{
  const tiers = { rail: {}, citadel: {} };
  for (const game of ['rail', 'citadel']) {
    for (let seed = 1; seed <= 40; seed++) {
      const { inputs, live } = botRun(game, seed);
      const replay = simulate(game, seed, inputs);
      ok(JSON.stringify(live) === JSON.stringify(replay), `${game}/${seed}: replay matches live run`);
      ok(cleanInputs(inputs) !== null, `${game}/${seed}: inputs pass validation`);
      const t = tierOf(replay);
      tiers[game][t] = (tiers[game][t] || 0) + 1;
    }
    // no input at all must fail (so skipping the skill check is never rewarded)
    ok(tierOf(simulate(game, 7, [])) === 'fail', `${game}: idle run fails`);
  }
  console.log('mini-game bot tiers (40 seeds each):', JSON.stringify(tiers));
}

// ---- 3. Rule validation ---------------------------------------------------------------------
{
  const st = createGame({ players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed: 5 });
  const me = st.current;
  const mine = Object.keys(st.territories).find(id => st.territories[id].owner === me);
  // flush buy phase so staged orders apply
  let st2 = st;
  for (const seat of st2.cursor.seats) { const rr = applyAction(st2, { type: 'END_PHASE', by: seat }); if (rr.ok) st2 = rr.state; }
  const active = st2.cursor.activeSeat;
  const wrong = (active + 1) % st2.players.length;
  ok(!applyAction(st2, { type: 'MOVE', by: wrong, from: mine, to: st2.adj[mine][0], units: { i: 1, c: 0, a: 0 } }).ok, 'wrong player rejected');
  ok(!applyAction(st, { type: 'RECRUIT', by: me, territory: mine, unit: 'a', count: 99 }).ok, 'oversized recruit rejected');
  const other = Object.keys(st.territories).find(id => st.territories[id].owner !== me);
  ok(!applyAction(st, { type: 'RECRUIT', by: me, territory: other, unit: 'i', count: 1 }).ok, 'recruit in foreign territory rejected');
  ok(!applyAction(st, { type: 'MOVE', by: me, from: mine, to: st.adj[mine][0], units: { i: 99, c: 0, a: 0 } }).ok, 'moving too many units rejected');
  const r = applyAction(st, { type: 'RECRUIT', by: me, territory: mine, unit: 'i', count: 1 });
  // flush buy phase to apply staged recruit
  let st3 = r.state;
  for (const seat of st3.cursor.seats) { const rr = applyAction(st3, { type: 'END_PHASE', by: seat }); if (rr.ok) st3 = rr.state; }
  ok(r.ok && st3.territories[mine].units.i === st.territories[mine].units.i + 1, 'recruit works');
  ok(st.territories[mine].units.i === 2, 'applyAction does not mutate its input');
}

// ---- 4. Full AI games with invariants -------------------------------------------------------
function checkInvariants(st, tag) {
  for (const [id, t] of Object.entries(st.territories)) {
    for (const k of UNIT_KEYS) {
      ok(Number.isInteger(t.units[k]) && t.units[k] >= 0, `${tag} ${id}.units.${k} valid (${t.units[k]})`);
      ok(t.locked[k] >= 0 && t.locked[k] <= t.units[k], `${tag} ${id}.locked.${k} <= units`);
    }
    if (st.phase !== 'battle' && !(st.pending)) ok(total(t.units) >= 1, `${tag} ${id} garrison >= 1`);
    ok(t.owner >= -1 && t.owner < st.players.length, `${tag} ${id} valid owner`);
  }
}
{
  const t0 = Date.now();
  let games = 0, wins = 0, caps = 0, battles = 0, events = 0, totalActions = 0;
  for (const P of [2, 3, 4, 5, 6]) {
    for (let seed = 1; seed <= 6; seed++) {
      let st = createGame({ players: Array.from({ length: P }, (_, i) => ({ name: 'AI' + i, ai: true })), seed: seed * 101 + P, maxRounds: 60 });
      let n = 0, lastPhase = st.phase;
      while (st.phase !== 'gameover' && n < 40000) {
        const act = nextAiAction(st);
        ok(act, `AI always has an action (P${P} seed${seed} phase ${st.phase})`);
        if (!act) break;
        const r = applyAction(st, act);
        if (!r.ok) { ok(false, `AI action rejected: ${r.error} ${JSON.stringify(act)}`); break; }
        if (r.state.phase === 'battle' && lastPhase !== 'battle') battles++;
        if (r.state.event && (!st.event || r.state.event.text !== st.event.text)) events++;
        lastPhase = r.state.phase;
        st = r.state; n++;
        if (n % 25 === 0) checkInvariants(st, `P${P}s${seed}#${n}`);
      }
      checkInvariants(st, `P${P}s${seed}-end`);
      ok(st.phase === 'gameover', `game P${P} seed${seed} finished (round ${st.round}, ${n} actions)`);
      games++; totalActions += n;
      if (st.round > st.settings.maxRounds) caps++; else wins++;
    }
  }
  console.log(`ai games: ${games} (${wins} won outright, ${caps} ended by round cap), ${battles} battles, ${events} events, ${totalActions} actions, ${Date.now() - t0} ms`);
}

// ---- 5. GameDefinition: log replay equals live play, digest detects divergence --------------
{
  for (const P of [2, 4, 6]) {
    const config = { players: Array.from({ length: P }, (_, i) => ({ name: 'AI' + i, ai: true })), seed: 777 + P, maxRounds: 40 };
    let st = bannerWars.initial(config);
    const steps = [];
    for (let n = 0; n < 40000 && !bannerWars.outcome(st); n++) {
      const act = nextAiAction(st);
      const v = bannerWars.validate(st, act, act.by);
      if (!v.ok) { ok(false, `validate rejected an AI step: ${v.error}`); break; }
      steps.push(act);
      st = bannerWars.apply(st, act, act.by);
    }
    const rebuilt = replay(config, steps);
    ok(bannerWars.digest(rebuilt) === bannerWars.digest(st), `P${P}: replaying ${steps.length} steps reproduces the final digest`);
    ok(bannerWars.outcome(st) !== null, `P${P}: outcome reported`);
    // tampering with one step must change the result digest
    const bad = steps.map(s => ({ ...s }));
    const i = bad.findIndex(s => s.type === 'RECRUIT');
    if (i >= 0) {
      bad[i].count = 2;
      let diverged = false;
      try { diverged = bannerWars.digest(replay(config, bad)) !== bannerWars.digest(st); } catch { diverged = true; }
      ok(diverged, `P${P}: a tampered step is detectable by digest`);
    }
  }
  ok(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }) === '{"a":[2,{"c":2,"d":1}],"b":1}', 'canonical JSON sorts keys');
  ok(digest({ a: 1 }) === digest({ a: 1 }) && digest({ a: 1 }) !== digest({ a: 2 }), 'digest is stable and sensitive');
}

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nAll checks passed.');
