// Drives BattleView and the mini-game player directly (no game page).  Run: npm run test:ui
import { bootPage, makeChecker, root } from './jsdom-env.mjs';
const { ok, done } = makeChecker();
const { window, document, errors } = await bootPage('sandbox.html', { canvasW: 672, canvasH: 504 });
const { mountOverlays } = await import(root + '/src/client/overlays.js');
const { BattleView } = await import(root + '/src/client/battleView.js');
const { hexCenter, hexMetrics } = await import(root + '/src/client/battle/hex.js');
const { playMinigame } = await import(root + '/src/client/minigameView.js');
const { makeBattle, battleConfig } = await import(root + '/src/shared/testbench.js');
const B = await import(root + '/src/shared/battle.js');
mountOverlays(); mountOverlays();
ok(document.querySelectorAll('#battleOverlay').length === 1, 'mountOverlays is idempotent');

const b = makeBattle(battleConfig({ attacker: { i: 6, a: 2 }, defender: { i: 6, c: 2 }, terrain: 'forest', seed: 4 }));
const acts = [];
const view = new BattleView(document.querySelector('#battleOverlay'), { dispatch: a => { acts.push(a); return { ok: true }; } });
const vm = { human: true, ctrl: 'A', colors: { A: '#d2473f', D: '#3d86d8' }, territoryName: 'Test field' };
view.update(b, vm);
ok(!document.querySelector('#battleOverlay').hidden && /Test field/.test(document.querySelector('#bInfo').textContent), 'BattleView renders from a bare battle object and a view model');
const mine = b.stacks.find(s => s.side === 'A');
const m = hexMetrics(672, 504, b.w, b.h);
const c1 = hexCenter(mine.x, mine.y, m);
document.querySelector('#bCanvas').dispatchEvent(new window.MouseEvent('click', { clientX: c1.px, clientY: c1.py }));
ok(view.sel === mine.id, 'clicking a stack selects it');
const firstReachable = [...B.reachable(b, mine).keys()][0];
const [rx, ry] = firstReachable.split(',').map(Number);
const c2 = hexCenter(rx, ry, m);
const clickTile = () => document.querySelector('#bCanvas').dispatchEvent(new window.MouseEvent('click', { clientX: c2.px, clientY: c2.py }));
clickTile();
clickTile();
ok(acts.some(a => a.type === 'BATTLE_MOVE' && a.by === 'A'), 'clicking a reachable tile dispatches BATTLE_MOVE with the supplied `by`');
vm.human = false; view.update(b, vm);
ok(document.querySelector('#bEnd').disabled && /computer/i.test(document.querySelector('#bHint').textContent), 'controls are disabled while the computer plays');
view.hide();
ok(document.querySelector('#battleOverlay').hidden, 'hide() closes the view');

// Regression: a focused "Play" button must not restart the run when Space/Enter are pressed.
const playBtn = document.createElement('button'); document.body.appendChild(playBtn); playBtn.focus();
ok(document.activeElement === playBtn, 'setup: a button has keyboard focus');
const p = playMinigame({ game: 'citadel', seed: 3, color: '#d2473f' });
ok(document.activeElement !== playBtn, 'starting a run takes focus away from the button that started it');
ok(playMinigame({ game: 'rail', seed: 9, color: '#d2473f' }) === p, 'a second start while a run is active returns the same run instead of restarting');
let clicks = 0; playBtn.addEventListener('click', () => clicks++);
for (const code of ['Space', 'Enter']) {
  const kd = new window.KeyboardEvent('keydown', { code, cancelable: true, bubbles: true });
  const ku = new window.KeyboardEvent('keyup', { code, cancelable: true, bubbles: true });
  window.dispatchEvent(kd); window.dispatchEvent(ku);
  ok(kd.defaultPrevented && ku.defaultPrevented, `${code}: both key press and release are swallowed during a run (so a button cannot be activated)`);
}
const other = new window.KeyboardEvent('keydown', { code: 'KeyQ', cancelable: true, bubbles: true });
window.dispatchEvent(other);
ok(!other.defaultPrevented, 'unrelated keys are left alone');
const t0 = Date.now();
const res = await Promise.race([p, new Promise(r => setTimeout(() => r(null), 45000))]);
ok(res && res.result && Array.isArray(res.inputs), `mini-game player resolves with { inputs, result } (${Date.now() - t0} ms)`);
ok(document.querySelector('#miniOverlay').hidden, 'mini-game overlay closes afterwards');
ok(errors.length === 0, 'no errors ' + errors.join('|'));
done('Views smoke test');
