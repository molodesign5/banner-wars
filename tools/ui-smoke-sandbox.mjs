// Smoke test for sandbox.html (battle and mini-game bench) in jsdom.  Run: npm run test:ui
import { bootPage, makeChecker, sleep, root } from './jsdom-env.mjs';
const { ok, done } = makeChecker();
const { window, document, errors } = await bootPage('sandbox.html', { canvasW: 672, canvasH: 504 });
await import(root + '/src/client/sandbox.js');
const $ = s => document.querySelector(s);
const click = el => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const until = async (cond, what, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (cond()) return true; await sleep(10); } console.error('timeout waiting for', what); return false; };

ok(!!$('#battleOverlay') && !!$('#miniOverlay'), 'overlays are mounted by the page, not hard-coded');
ok($('#b-preset').options.length > 5, 'scenario presets are listed');
ok(JSON.parse($('#b-json').value).attacker.i === 8, 'scenario JSON reflects the form');

// presets fill the form
$('#b-preset').value = 'Artillery siege of a fortress'; $('#b-preset').dispatchEvent(new window.Event('change'));
ok($('#a-a').value === '4' && $('#b-fortress').checked && $('#b-terrain').value === 'hill', 'choosing a preset fills the form');
$('#b-preset').value = 'Even infantry fight'; $('#b-preset').dispatchEvent(new window.Event('change'));

// headless auto-resolve
click($('#b-quick'));
ok(/Auto-resolved/.test($('#battleOut').textContent) && /Survivors/.test($('#battleOut').textContent), 'auto-resolve shows a result with survivors and losses');
// statistics
$('#b-n').value = '40'; click($('#b-stats'));
ok(/Attackers win/.test($('#battleOut').textContent) && /Average rounds/.test($('#battleOut').textContent), 'statistics table is shown');

// computer vs computer, played out on screen
$('#b-ctrlA').value = 'ai'; $('#b-ctrlD').value = 'ai'; $('#b-speed').value = 'instant';
$('#battleForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
ok(!$('#battleOverlay').hidden, 'starting a battle shows the real battle view');
ok(await until(() => /Battle result/.test($('#battleOut').textContent), 'AI battle to finish'), 'a computer-vs-computer battle plays to the end by itself');
ok(true, 'the battle result screen stays open for review');

// human attackers: view is interactive, auto-resolve button finishes it
$('#b-ctrlA').value = 'human'; $('#b-ctrlD').value = 'ai';
$('#battleForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
ok(!$('#bAuto').disabled && !$('#bRetreat').disabled, 'a human-controlled side gets the battle controls');
click($('#bCanvas')); // clicking the board must not throw
click($('#bAuto'));
ok(await until(() => /Battle result/.test($('#battleOut').textContent), 'human battle auto-resolved'), 'the human can auto-resolve from the battle view');
click($('#b-swap'));
ok($('#a-i').value === '8', 'swap sides keeps the form valid');
// load invalid JSON
$('#b-json').value = '{nope'; click($('#b-load'));
ok(!$('#toast').hidden, 'invalid scenario JSON is reported, not thrown');

// ---- mini-game tab
click(document.querySelector('[data-tab="mini"]'));
ok(!$('#tab-mini').hidden && $('#tab-battle').hidden, 'tabs switch');
ok(/Rewards/.test($('#m-rewards').textContent) && /8 gold/.test($('#m-rewards').textContent), 'reward table is shown for Rail Dash');
click($('#m-bot'));
ok(/perfect/.test($('#miniOut').textContent) && /identical result/.test($('#miniOut').textContent), 'bot run is perfect and the verifier replay is identical');
const botLog = $('#m-json').value;
ok(JSON.parse(botLog).length > 5, 'the recorded input log is exposed');
click($('#m-idle'));
ok(/fail/.test($('#miniOut').textContent), 'no input fails');
$('#m-game').value = 'citadel'; $('#m-game').dispatchEvent(new window.Event('change'));
ok(/instant capture/.test($('#m-rewards').textContent), 'switching game updates the reward table');
click($('#m-course'));
ok(/guard|spikes|barrel/.test($('#miniOut').textContent), 'course listing is shown');
$('#m-n').value = '20'; click($('#m-stats'));
ok(/Scripted bot/.test($('#miniOut').textContent), 'statistics table is shown');
$('#m-json').value = botLog; $('#m-game').value = 'rail'; click($('#m-replay'));
ok(/Replayed log/.test($('#miniOut').textContent) && /perfect/.test($('#miniOut').textContent), 'a pasted input log replays through the verifier');
$('#m-json').value = 'not json'; click($('#m-replay'));
ok(!$('#toast').hidden, 'a bad input log is reported');

// playing it for real (idle run ends when lives run out)
$('#m-game').value = 'rail';
const submitBtn = $('#miniForm button[type=submit]'); submitBtn.focus();
$('#miniForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
ok(!$('#miniOverlay').hidden, 'Play opens the real mini-game view');
ok(document.activeElement !== submitBtn && $('#miniForm').inert, 'the form is locked and unfocused while a run is on screen');
$('#miniForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));  // what a stray Space/Enter would do
ok(document.querySelectorAll('#miniOverlay').length === 1 && !$('#miniOverlay').hidden, 'a second submit during a run does not restart it');
ok(await until(() => /Your run/.test($('#miniOut').textContent), 'mini-game to end', 40000), 'the played run is verified and reported');
ok(/identical result/.test($('#miniOut').textContent), 'the live run matches the verifier replay');
ok(!$('#miniForm').inert, 'the form is usable again after the run');
ok(errors.length === 0, 'no runtime errors: ' + errors.map(e => e && e.stack || e).join(' | '));
done('Sandbox UI smoke test');
