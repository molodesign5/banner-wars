// Battle bench from the command line (no game, no UI). Examples:
//   node tools/battle-cli.mjs --a "i=8" --d "i=8" --n 500
//   node tools/battle-cli.mjs --a "c=6" --d "i=8,a=2" --terrain forest --fortress --def-hp 0.7
//   node tools/battle-cli.mjs --scenario all
//   node tools/battle-cli.mjs --a "i=8,a=2" --d "i=8" --seed 5 --log      (one battle with its log)
import { battleConfig, battleStats, runBattle, parseUnits, SCENARIOS } from '../dist/shared/testbench.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i < 0 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const pct = x => (100 * x).toFixed(1).padStart(5) + '%';

function report(title, cfg, n) {
  const s = battleStats(cfg, n);
  console.log(`${title}`);
  console.log(`  attackers ${JSON.stringify(cfg.attacker)}  vs  defenders ${JSON.stringify(cfg.defender)}  on ${cfg.terrain}${cfg.fortress ? ' + fortress' : ''}` +
    `${cfg.attHpMult !== 1 ? `  att x${cfg.attHpMult}` : ''}${cfg.defHpMult !== 1 ? `  def x${cfg.defHpMult}` : ''}`);
  console.log(`  ${n} battles: attackers win ${pct(s.attackerWins)}  defenders win ${pct(s.defenderWins)}  timeouts ${pct(s.timeouts)}` +
    `  | avg rounds ${s.avgRounds.toFixed(1)}  avg losses A ${s.avgLossAttacker.toFixed(1)} / D ${s.avgLossDefender.toFixed(1)}`);
}

const n = Number(opt('n', 300));
if (opt('scenario')) {
  const which = opt('scenario');
  for (const [name, sc] of Object.entries(SCENARIOS)) {
    if (which === 'all' || name.toLowerCase().includes(String(which).toLowerCase())) report(name, battleConfig({ ...sc, seed: Number(opt('seed', 1)) }), n);
  }
} else {
  const cfg = battleConfig({
    attacker: parseUnits(opt('a', 'i=8')), defender: parseUnits(opt('d', 'i=8')),
    terrain: opt('terrain', 'plain'), fortress: !!opt('fortress', false),
    seed: Number(opt('seed', 1)), attHpMult: Number(opt('att-hp', 1)), defHpMult: Number(opt('def-hp', 1)),
  });
  if (opt('log', false)) {
    const r = runBattle(cfg);
    console.log(r.log.join('\n'));
    console.log(`\noutcome ${r.outcome} after ${r.rounds} rounds; survivors A ${JSON.stringify(r.survivors.A)} D ${JSON.stringify(r.survivors.D)}`);
  } else report('Custom scenario', cfg, n);
}
