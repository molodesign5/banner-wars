// Behaviour lock: seeded AI games and battles must produce the digests recorded in baseline.json.
// Run with: npm run test:baseline      Re-record after an intended rules change: add --record
import fs from 'node:fs';
import { createGame, applyAction } from '../src/shared/rules.js';
import { nextAiAction } from '../src/shared/ai.js';
import { digest } from '../src/shared/gamedef.js';
import { battleConfig, runBattle, botInputs, SCENARIOS } from '../src/shared/testbench.js';

// Bookkeeping fields that say which rules pack is in use; they are not behaviour.
const strip = v => Array.isArray(v) ? v.map(strip) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'pack' && k !== 'unitHp').map(([k, x]) => [k, strip(x)]))
  : v;

const out = {};
for (const mapMode of ['classic', 'hex']) for (const battleMode of ['manual', 'auto'])
for (const P of [2, 3, 4, 6]) for (const seed of [1, 2, 3, 4, 5]) for (const play of [false, true]) {
  let st = createGame({ players: Array.from({ length: P }, () => ({ ai: true })), seed: seed * 977 + P, mapMode, battleMode, maxRounds: 40 });
  const trail = [];
  for (let n = 0; n < 40000 && st.phase !== 'gameover'; n++) {
    let act = nextAiAction(st);
    if (play && st.phase === 'minigame') {
      const mg = st.pendingMinigame;
      act = { type: 'MINIGAME_RESULT', by: mg.player, inputs: botInputs(mg.game, mg.seed).inputs };
    }
    const r = applyAction(st, act);
    if (!r.ok) throw new Error(r.error);
    st = r.state;
    if (n % 10 === 0 || st.phase === 'gameover') trail.push(digest(strip(st)));
  }
  out[`${mapMode}/${battleMode}/p${P}/s${seed}/${play ? 'bot' : 'skip'}`] = digest(trail);
}
for (const [name, sc] of Object.entries(SCENARIOS))
  out[name] = digest(Array.from({ length: 100 }, (_, i) => strip(runBattle(battleConfig({ ...sc, seed: i + 1 })))));

const file = new URL('./baseline.json', import.meta.url);
if (process.argv.includes('--record')) {
  fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
  console.log(`recorded ${Object.keys(out).length} digests`);
} else {
  const want = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = Object.keys(want).filter(k => want[k] !== out[k]);
  if (bad.length) { console.error(`${bad.length} digests differ, e.g. ${bad.slice(0, 5).join(', ')}`); process.exit(1); }
  console.log(`All ${Object.keys(want).length} baseline digests match.`);
}
