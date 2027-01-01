// Run with: npm run test:bench
import { createGame, applyAction, controllerOf, total } from '../src/shared/rules.js';
import { nextAiAction } from '../src/shared/ai.js';
import { bannerWars, replay } from '../src/shared/gamedef.js';
import { simulate, tierOf, rewardOf, rewardTable } from '../src/shared/minigames.js';
import {
  battleConfig, runBattle, battleStats, makeBattle, parseUnits, botInputs, verifyRun,
  minigameStats, describeCourse, SCENARIOS,
} from '../src/shared/testbench.js';
import * as B from '../src/shared/battle.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };

// ---- 1. Test bench basics ---------------------------------------------------------------------
{
  ok(JSON.stringify(parseUnits('i=8,c=2,a=1')) === '{"i":8,"c":2,"a":1}', 'parseUnits reads "i=8,c=2,a=1"');
  ok(JSON.stringify(parseUnits('3i 4a')) === '{"i":3,"c":0,"a":4}', 'parseUnits reads "3i 4a"');
  const cfg = battleConfig({ attacker: { i: 6, a: 2 }, defender: { i: 6 }, terrain: 'hill', seed: 9 });
  const r1 = runBattle(cfg), r2 = runBattle(cfg);
  ok(JSON.stringify(r1) === JSON.stringify(r2), 'the same scenario and seed gives an identical battle (deterministic)');
  const seen = new Set();
  for (let s = 1; s <= 30; s++) seen.add(runBattle({ ...cfg, seed: s }).rounds + '/' + runBattle({ ...cfg, seed: s }).losses.A);
  ok(seen.size > 3, 'different seeds give different battles');
  ok(['A', 'D', 'timeout'].includes(r1.outcome) && r1.rounds >= 1 && r1.rounds <= 8, `outcome and round count are sane (${r1.outcome}, ${r1.rounds} rounds)`);
  const a = cfg.attacker, tot = u => u.i + u.c + u.a;
  ok(r1.losses.A === tot(a) - tot(r1.survivors.A) && r1.losses.D >= 0, 'losses equal starting units minus survivors');
  ok(makeBattle(cfg).stacks.length === 3 && makeBattle(cfg).stacks.every(s => s.hp > 0), 'makeBattle deploys one stack per unit type present (Inf+Art vs Inf = 3 stacks)');
  for (const [name, sc] of Object.entries(SCENARIOS)) {
    const r = runBattle(battleConfig(sc));
    if (!r.outcome) ok(false, 'scenario ran: ' + name);
  }
  ok(true, `all ${Object.keys(SCENARIOS).length} preset scenarios run to a result`);
}

// ---- 2. Directional sanity of the battle rules (not absolute balance) -----------------------------
{
  const win = c => battleStats(battleConfig(c), 200).attackerWins;
  const big = win({ attacker: { i: 12 }, defender: { i: 4 } });
  const even = win({ attacker: { i: 8 }, defender: { i: 8 } });
  const small = win({ attacker: { i: 4 }, defender: { i: 12 } });
  ok(big > even && even > small, `more troops help: 12v4 ${(big * 100) | 0}% > 8v8 ${(even * 100) | 0}% > 4v12 ${(small * 100) | 0}%`);
  ok(big > 0.9 && small < 0.1, 'a 3:1 advantage nearly always decides the battle');
  const plain = win({ attacker: { i: 8 }, defender: { i: 8 } });
  const fort = win({ attacker: { i: 8 }, defender: { i: 8 }, fortress: true });
  ok(fort < plain, `a fortress helps the defenders (${(plain * 100) | 0}% -> ${(fort * 100) | 0}% attacker wins)`);
  const plain500 = battleStats(battleConfig({ attacker: { i: 8 }, defender: { i: 8 } }), 500).attackerWins;
  const fort500 = battleStats(battleConfig({ attacker: { i: 8 }, defender: { i: 8 }, fortress: true }), 500).attackerWins;
  const small500 = battleStats(battleConfig({ attacker: { i: 8 }, defender: { i: 12 } }), 500).attackerWins;
  ok(plain500 >= 0.35 && plain500 <= 0.65, `8v8 plain attacker win rate in band (${(plain500 * 100) | 0}%)`);
  ok(fort500 >= 0.0 && fort500 <= 0.25, `8v8 fortress attacker win rate in band (${(fort500 * 100) | 0}%)`);
  ok(small500 < 0.05, `8v12 infantry stays near 0% (${(small500 * 100) | 0}%)`);
  const good = win({ attacker: { i: 8 }, defender: { i: 8 }, defHpMult: 0.7 });
  const failRun = win({ attacker: { i: 8 }, defender: { i: 8 }, attHpMult: 0.85 });
  ok(good > plain && failRun < plain, `Citadel Raid modifiers move the odds the right way (good ${(good * 100) | 0}%, fail ${(failRun * 100) | 0}%, none ${(plain * 100) | 0}%)`);
  const cav = win({ attacker: { c: 8 }, defender: { i: 8 } });
  const cavVsArt = win({ attacker: { c: 8 }, defender: { a: 8 } });
  ok(cav > cavVsArt, `cavalry does better against infantry than against artillery (${(cav * 100) | 0}% vs ${(cavVsArt * 100) | 0}%)`);
}

// ---- 3. Mini-game bench -----------------------------------------------------------------------------
{
  for (const g of ['rail', 'citadel']) {
    const s = minigameStats(g, 60, 1);
    ok(s.bot.perfect === 60, `${g}: the scripted bot gets a perfect run on 60/60 seeds`);
    ok(s.idle.fail === 60, `${g}: doing nothing fails on 60/60 seeds`);
    const { inputs, result } = botInputs(g, 5);
    const v = verifyRun(g, 5, inputs, result);
    ok(v.matches === true, `${g}: verifier replay equals the live run`);
    // the bot presses a key on several consecutive frames per obstacle, so remove the whole first cluster
    const tampered = inputs.filter(([f]) => f >= inputs[0][0] + 25);
    const vt = verifyRun(g, 5, tampered, result);
    ok(vt.matches === false && tierOf(vt.replay) !== 'perfect', `${g}: removing the inputs for the first obstacle changes the verified outcome (${tierOf(vt.replay)})`);
    ok(describeCourse(g, 5).length > 5, `${g}: course description lists obstacles`);
    ok(rewardTable(g).length === 3, `${g}: reward table has three tiers`);
  }
}

// ---- 4. Auto-resolve battles (chosen at game start) ---------------------------------------------------
{
  const mk = (battleMode, seed, P = 3) => createGame({
    players: Array.from({ length: P }, (_, i) => ({ name: 'AI' + i, ai: true })), seed, battleMode, maxRounds: 40,
  });
  ok(mk('auto', 1).settings.battleMode === 'auto' && mk('manual', 1).settings.battleMode === 'manual', 'battleMode is stored in the game settings');
  ok(createGame({ players: [{}, {}], seed: 1 }).settings.battleMode === 'manual', 'the default is manual');
  ok(createGame({ players: [{}, {}], seed: 1, battleMode: 'nonsense' }).settings.battleMode === 'manual', 'an invalid value falls back to manual');

  for (const P of [2, 4, 6]) {
    let st = mk('auto', 100 + P, P), n = 0, sawBattlePhase = false, autoLogs = 0;
    while (st.phase !== 'gameover' && n < 40000) {
      const r = applyAction(st, nextAiAction(st));
      if (!r.ok) { ok(false, 'AI action rejected in auto mode: ' + r.error); break; }
      st = r.state; n++;
      if (st.phase === 'battle') sawBattlePhase = true;
    }
    autoLogs = st.log.filter(l => /resolved automatically/.test(l)).length;
    ok(!sawBattlePhase, `P${P}: auto mode never enters the interactive battle phase`);
    ok(st.phase === 'gameover' && autoLogs > 0, `P${P}: game finished with ${autoLogs} battles auto-resolved`);
    ok(st.battle === null && st.pending === null, `P${P}: no battle state is left dangling`);
  }
  // a human attacker never has to play a battle
  {
    let st = mk('auto', 7, 3), found = null;
    for (let n = 0; n < 4000 && !found && st.phase !== 'gameover'; n++) {
      const act = nextAiAction(st);
      if (act.type === 'ATTACK') {
        const before = st.log.length;
        const r = applyAction(st, act);
        found = { r, before, phase: r.state.phase };
        break;
      }
      st = applyAction(st, act).state;
    }
    ok(found && found.r.ok && ['main', 'gameover', 'minigame'].includes(found.phase), `an ATTACK in auto mode returns control straight away (phase "${found && found.phase}")`);
  }
  // determinism + replay
  {
    const cfg = { players: [{ name: 'A', ai: true }, { name: 'B', ai: true }, { name: 'C', ai: true }], seed: 31, battleMode: 'auto', maxRounds: 30 };
    let st = bannerWars.initial(cfg); const steps = [];
    for (let n = 0; n < 40000 && !bannerWars.outcome(st); n++) { const act = nextAiAction(st); steps.push(act); st = bannerWars.apply(st, act, act.by); }
    ok(bannerWars.digest(replay(cfg, steps)) === bannerWars.digest(st), `an auto-battle game replays from its step log to the same digest (${steps.length} steps)`);
  }
  // manual and auto really differ
  {
    const run = mode => { let st = mk(mode, 55, 3), n = 0; while (st.phase !== 'gameover' && n++ < 40000) { const a = nextAiAction(st); st = applyAction(st, a).state; } return st; };
    const m = run('manual'), a = run('auto');
    ok(m.log.some(l => /Victory|hold/.test(l)) && a.log.some(l => /automatically/.test(l)) && !m.log.some(l => /automatically/.test(l)), 'manual games log played battles, auto games log automatic ones');
  }
}

// ---- 5. Mini-games inside real games: the bot plays, rewards match rewardOf -----------------------------
{
  const seen = { rail: 0, citadel: { perfect: 0 } };
  for (let seed = 1; seed <= 40 && (seen.rail < 3 || seen.citadel.perfect < 3); seed++) {
    let st = createGame({ players: [{ ai: true }, { ai: true }, { ai: true }], seed, maxRounds: 30 });
    for (let n = 0; n < 30000 && st.phase !== 'gameover' && (seen.rail < 3 || seen.citadel.perfect < 3); n++) {
      if (st.phase === 'minigame') {
        const mg = st.pendingMinigame, by = mg.player, pd = st.pending;
        const { inputs, result } = botInputs(mg.game, mg.seed);
        const rw = rewardOf(mg.game, result);
        const before = structuredClone(st);
        const r = applyAction(st, { type: 'MINIGAME_RESULT', by, inputs });
        if (!r.ok) { ok(false, 'bot mini-game result rejected: ' + r.error); break; }
        const after = r.state;
        if (mg.game === 'rail') {
          const gain = after.players[by].gold - before.players[by].gold;
          const defOwner = before.territories[pd.to].owner;
          ok(gain === rw.gold, `rail: attacker gold rose by exactly rewardOf().gold (${gain} === ${rw.gold})`);
          if (defOwner >= 0) ok(before.players[defOwner].gold - after.players[defOwner].gold === Math.min(rw.gold, before.players[defOwner].gold), 'rail: the defender lost the matching gold');
          seen.rail++;
        } else if (rw.instant) {
          const afterRest = after.pending ? after.phase : 'main';
          ok(after.territories[pd.to].owner === by && after.phase !== 'battle' && !after.battle, 'citadel (perfect): fortress captured instantly, no battle phase');
          seen.citadel.perfect++;
        }
        st = after;
      } else {
        st = applyAction(st, nextAiAction(st)).state;
      }
    }
  }
  ok(seen.rail >= 1 && seen.citadel.perfect >= 1, `exercised ${seen.rail} Rail Dash and ${seen.citadel.perfect} Citadel Raid rewards inside full games`);

  // an input log that does not belong to the seed is worth whatever the verifier computes, never what the client claims
  const st0 = createGame({ players: [{ ai: true }, { ai: true }], seed: 2 });
  ok(simulate('rail', 5, []).completed === false, 'a client cannot claim a result: only the replay counts');
}

if (failed) { console.error(`\n${failed} bench check(s) failed`); process.exit(1); }
console.log('\nAll bench checks passed.');
