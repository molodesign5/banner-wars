// Mini-game bench from the command line. Examples:
//   node tools/minigame-cli.mjs --game rail --n 200            bot and idle outcomes over 200 seeds
//   node tools/minigame-cli.mjs --game citadel --course --seed 7   print the obstacle course
//   node tools/minigame-cli.mjs --game rail --seed 3 --replay inputs.json   verify a recorded input log
import fs from 'node:fs';
import { GAMES } from '../dist/shared/minigames.js';
import { minigameStats, describeCourse, verifyRun } from '../dist/shared/testbench.js';
import { rewardTable } from '../dist/shared/minigames.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i < 0 ? def : (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true); };
const game = opt('game', 'all');
const games = game === 'all' ? Object.keys(GAMES) : [game];
const seed = Number(opt('seed', 1)), n = Number(opt('n', 100));

for (const g of games) {
  if (!GAMES[g]) { console.error('Unknown game: ' + g + ' (use rail or citadel)'); process.exit(1); }
  console.log(`== ${GAMES[g].title} ==`);
  for (const [tier, text] of rewardTable(g)) console.log(`   ${tier.padEnd(8)} ${text}`);
  if (opt('course', false)) {
    for (const o of describeCourse(g, seed)) console.log(`   x=${String(o.x).padStart(5)}  ${o.kind.padEnd(7)} w=${o.w} h=${o.h}`);
  } else if (opt('replay', false)) {
    const inputs = JSON.parse(fs.readFileSync(opt('replay'), 'utf8'));
    const v = verifyRun(g, seed, inputs, null);
    console.log(`   replay of ${inputs.length} inputs on seed ${seed}:`, JSON.stringify(v.replay), '->', v.tier, '|', v.reward.text);
  } else {
    const s = minigameStats(g, n, seed);
    console.log(`   ${n} seeds from ${seed}: bot  ${JSON.stringify(s.bot)}  avg hits ${s.avgHits.toFixed(2)}  avg progress ${(100 * s.avgProgress).toFixed(0)}%`);
    console.log(`                        idle ${JSON.stringify(s.idle)}  (idle must always fail)`);
  }
}
