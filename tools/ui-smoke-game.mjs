// Smoke test for index.html (the game) in jsdom: setup, recruiting, move dialog, AI turns, and the
// "auto-resolve every battle" game setting.  Run: npm run test:ui
import { bootPage, makeChecker, sleep, root } from './jsdom-env.mjs';
const { ok, done } = makeChecker();
const { window, document, errors } = await bootPage('index.html');
await import(root + '/src/client/main.js');
const { TERRITORIES, TB } = await import(root + '/src/shared/data.js');
const { layoutTerritoryHexes } = await import(root + '/src/client/mapView.js');
const HEX = Object.fromEntries(layoutTerritoryHexes(TERRITORIES).map(t => [t.id, t])); // where the map draws each one
const { deriveHexAdjacency } = await import(root + '/src/shared/hex.js');
const ADJ = deriveHexAdjacency(Object.fromEntries(layoutTerritoryHexes(TERRITORIES).map(t => [t.id, t])));
const $ = s => document.querySelector(s);
const click = el => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
let battlesSeen = 0, overlayEverShown = false;
const myTurn = () => $('#turnBox [data-act="end"]:not([disabled])');
/** waits for the human's turn; resolves defending battles (manual mode) and records overlay visibility */
async function untilMyTurn(limit = 6000) {
  for (let i = 0; i < limit && !myTurn(); i++) {
    await sleep(10);
    if (!$('#battleOverlay').hidden) {
      overlayEverShown = true;
      if (!$('#bAuto').disabled) { battlesSeen++; click($('#bAuto')); }
    }
    const skip = document.querySelector('[data-skip]'); if (skip) click(skip);
  }
  return !!myTurn();
}
const hover = id => { const t = HEX[id]; $('#map').dispatchEvent(new window.MouseEvent('mousemove', { clientX: t.x, clientY: t.y, bubbles: true })); return $('#tooltip').innerHTML; };
const clickT = id => { const t = HEX[id]; $('#map').dispatchEvent(new window.MouseEvent('click', { clientX: t.x, clientY: t.y, bubbles: true })); };

ok(!$('#home').hidden && !!$('#homeLocal') && !!$('#homeOnline'), 'the first page offers local or online');
click($('#homeLocal'));
ok(!!$('#startBtn') && !!$('#bmode'), 'setup dialog offers the battle mode choice');
ok($('#bmode').options.length === 2 && /Auto-resolve/.test($('#bmode').textContent), 'battle mode: play them out, or auto-resolve every battle');
$('#aiSpeed').value = 'instant'; $('#aiSpeed').dispatchEvent(new window.Event('change'));
click($('#startBtn'));
ok(await untilMyTurn(), 'human gets a turn (computer players play at instant speed)');
ok($('#players').children.length === 3, 'three player cards');
ok(!/auto-resolved/.test($('#turnBox').textContent), 'manual mode shows no auto-battle chip');

const mine = TERRITORIES.find(t => hover(t.id).includes('Player 1')).id;
clickT(mine);
ok($('#selBox').textContent.includes('Recruit here'), 'selecting an own territory shows the recruit panel');
const before = $('#players .pcard .pstats').textContent;
click($('#selBox [data-act="recruit"]'));
ok($('#players .pcard .pstats').textContent !== before, 'recruiting changes the stats');
clickT(ADJ[mine][0]);
ok(!!$('.modal #sendGo'), 'move/attack dialog opens');
click($('#sendCancel'));
click($('#turnBox [data-act="end"]'));
ok(await untilMyTurn(), 'control returns after the computer turns' + (battlesSeen ? ` (${battlesSeen} defending battle(s) resolved)` : ''));

// ---- new game with auto-resolved battles
click($('#btnNew'));
ok(!!$('#bmode'), 'new game dialog reopens');
$('#bmode').value = 'auto'; $('#bmode').dispatchEvent(new window.Event('change'));
overlayEverShown = false; battlesSeen = 0;
click($('#startBtn'));
ok(await untilMyTurn(), 'auto game: human gets a turn');
ok(/Battles auto-resolved/.test($('#turnBox').textContent), 'the turn box shows that battles are auto-resolved');
for (let round = 0; round < 6; round++) {
  click($('#turnBox [data-act="end"]'));
  if (!(await untilMyTurn())) break;
  if ([...document.querySelectorAll('#log div')].some(d => /resolved automatically/.test(d.textContent))) break;
}
ok([...document.querySelectorAll('#log div')].some(d => /resolved automatically/.test(d.textContent)), 'the war log reports battles resolved automatically');
ok(!overlayEverShown && battlesSeen === 0, 'the battle screen never appeared in auto mode');
ok(errors.length === 0, 'no runtime errors: ' + errors.map(e => e && e.stack || e).join(' | '));
done('Game UI smoke test');
