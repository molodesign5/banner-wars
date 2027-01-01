// Sandbox: run one battle or one mini-game on its own. No game state, no map, no players.
// It drives the same engines (battle.js, minigames.js) and the same views (BattleView,
// playMinigame) as the real game, through the shared test bench.

import * as B from '../shared/battle.js';
import { GAMES, tierOf, rewardOf, rewardTable } from '../shared/minigames.js';
import {
  battleConfig, makeBattle, summarizeBattle, runBattle, battleStats, SCENARIOS,
  botInputs, verifyRun, minigameStats, describeCourse,
} from '../shared/testbench.js';
import { BattleView } from './battleView.js';
import { playMinigame } from './minigameView.js';
import { mountOverlays } from './overlays.js';
import { createSpriteStore, DEFAULT_SPRITE_MANIFEST } from './sprites.js';
import { rulesFor, getPack } from '../shared/packs/index.js';
import { createAudio } from './audio.js';
import { listPacks } from '../shared/packs/index.js';
import './rulesEditor.js';
import { applyAction, generateHexMap } from '../shared/rules.js';
import { MapView } from './mapView.js';
export const sprites = createSpriteStore({ ...DEFAULT_SPRITE_MANIFEST, ...(rulesFor().sprites || {}) });
let activePack = rulesFor();
sprites.preload();
sprites.loadPack(activePack);

export const audio = createAudio();
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');

audio.bindUnlockListeners(window);

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = x => (100 * x).toFixed(1) + '%';
const units = u => Object.entries(u).map(([k, n]) => `${n} ${getPack(selectedPack).units[k]?.short ?? k}`).join(', ');

mountOverlays();

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---- tabs ------------------------------------------------------------------------------------
for (const b of document.querySelectorAll('.tab')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('.tab')) x.classList.toggle('active', x === b);
    $('#tab-battle').hidden = b.dataset.tab !== 'battle';
    $('#tab-mini').hidden = b.dataset.tab !== 'mini';
    const rulesTab = document.getElementById('tab-rules');
    if (rulesTab) rulesTab.hidden = b.dataset.tab !== 'rules';
  });
}

// ================================================================================================
// Battle tab
// ================================================================================================
const COLORS = { A: '#d2473f', D: '#3d86d8' };
let selectedPack = 'base';
function refreshPackSelect() {
  const sel = document.getElementById('pack-select');
  if (!sel) return;
  sel.innerHTML = listPacks().map(p => `<option value="${p.id}" ${p.id === selectedPack ? 'selected' : ''}>${p.name}</option>`).join('');
}
refreshPackSelect();
window.addEventListener('pack-loaded', event => {
  refreshPackSelect();
  try {
    selectedPack = event.detail?.id || selectedPack;
    activePack = getPack(selectedPack);
    sprites.setManifest({ ...DEFAULT_SPRITE_MANIFEST, ...activePack.sprites });
    sprites.loadPack(activePack);
    const pack = getPack(selectedPack);
    const army = Object.fromEntries(pack.unitKeys.map(k => [k, 8]));
    writeCfg({ attacker: army, defender: army, terrain: $('#b-terrain').value, fortress: $('#b-fortress').checked, pack: selectedPack, seed: Math.floor(Number($('#b-seed').value)) || 1, attHpMult: Number($('#b-atthp').value), defHpMult: Number($('#b-defhp').value) });
  } catch (err) { toast(err.message); }
});

function readCfg() {
  const num = id => Math.max(0, Math.min(40, Number($(id)?.value) || 0));
  const side = p => Object.fromEntries(getPack(selectedPack).unitKeys.map(k => [k, num(`#${p}-${k}`)]));
  const battleFlow = $('#b-flow-layout').value === 'split' ? {
    seatOrder: $('#b-flow-cadence').value,
    maxRounds: 8,
    phases: [
      { id: 'battle_move', label: 'Positioning', cadence: $('#b-flow-cadence').value, actionBudget: $('#b-move-budget').value === 'all' ? 'all' : Number($('#b-move-budget').value), allowedActions: ['BATTLE_MOVE', 'BATTLE_PASS', 'BATTLE_RETREAT'] },
      { id: 'battle_strike', label: 'Engagement', cadence: $('#b-flow-cadence').value, actionBudget: $('#b-strike-budget').value === 'all' ? 'all' : Number($('#b-strike-budget').value), allowedActions: ['BATTLE_ATTACK', 'BATTLE_HOLD', 'BATTLE_PASS', 'BATTLE_RETREAT'] },
    ],
  } : null;
  return battleConfig({
    attacker: side('a'),
    defender: side('d'),
    terrain: $('#b-terrain').value, fortress: $('#b-fortress').checked,
    pack: selectedPack,
    seed: Math.floor(Number($('#b-seed').value)) || 1,
    attHpMult: Number($('#b-atthp').value), defHpMult: Number($('#b-defhp').value),
    battleFlow,
  });
}

function writeCfg(c) {
  selectedPack = c.pack ?? selectedPack;
  c = battleConfig({ ...c, pack: selectedPack });
  const pack = getPack(selectedPack);
  document.querySelectorAll('#battleForm .sb-units').forEach((box, i) => {
    const [p, army] = i ? ['d', c.defender] : ['a', c.attacker];
    box.innerHTML = pack.unitKeys.map(k => `<label>${esc(pack.units[k].name)} <input type="number" id="${p}-${k}" min="0" max="40" value="${Number.isFinite(Number(army[k])) ? Number(army[k]) : 8}"></label>`).join('');
  });
  $('#b-terrain').value = c.terrain; $('#b-fortress').checked = c.fortress;
  $('#b-seed').value = c.seed;
  if ($('#b-flow-layout')) $('#b-flow-layout').value = c.battleFlow ? 'split' : 'pack';
  $('#b-atthp').value = String(c.attHpMult); $('#b-defhp').value = String(c.defHpMult);
  if (c.pack) { selectedPack = c.pack; refreshPackSelect(); }
  syncJson();
}

const syncJson = () => { $('#b-json').value = JSON.stringify(readCfg(), null, 2); };

const presetSel = $('#b-preset');
presetSel.innerHTML = '<option value="">Custom</option>' + Object.keys(SCENARIOS).map(n => `<option>${esc(n)}</option>`).join('');
presetSel.addEventListener('change', () => { if (presetSel.value) writeCfg(SCENARIOS[presetSel.value]); });
const packSel = document.getElementById('pack-select');
if (packSel) packSel.addEventListener('change', () => writeCfg({ ...readCfg(), pack: packSel.value }));
$('#battleForm').addEventListener('change', e => { if (e.target.closest('.sb-units')) { presetSel.value = ''; syncJson(); } });
for (const el of document.querySelectorAll('#battleForm input, #battleForm select')) {
  if (el !== presetSel) el.addEventListener('change', () => { presetSel.value = ''; syncJson(); });
}
$('#b-rand').addEventListener('click', () => { $('#b-seed').value = Math.floor(Math.random() * 1e6); syncJson(); });
$('#b-load').addEventListener('click', () => {
  try { writeCfg(JSON.parse($('#b-json').value)); toast('Scenario loaded.'); } catch { toast('That is not valid scenario JSON.'); }
});

// ---- the live battle (a thin stand-in for the rules engine: it only applies battle actions) ----
let live = null;
let aiTimer = 0;

const battleView = new BattleView($('#battleOverlay'), { dispatch: applyBattleAction }, sprites);

function delay() { const s = $('#b-speed').value; return s === 'instant' ? 0 : s === 'fast' ? 70 : 420; }

function startLive(cfg) {
  clearTimeout(aiTimer);
  live = { cfg, b: makeBattle(cfg), control: { A: $('#b-ctrlA').value, D: $('#b-ctrlD').value } };
  refreshLive();
}

function refreshLive() {
  const { b, cfg, control } = live;
  if (b.result) { finishLive(); return; }
  const side = b.turn;
  battleView.update(b, {
    ctrl: side, human: control[side] === 'human', colors: COLORS,
    territoryName: `Sandbox: ${cfg.terrain}${cfg.fortress ? ', fortress' : ''}`,
  });
  clearTimeout(aiTimer);
  if (control[side] === 'ai') aiTimer = setTimeout(() => {
    if (!live || live.b !== b || b.result) return;
    const err = B.perform(b, B.aiAction(b));
    if (err) B.endTurn(b);
    refreshLive();
  }, delay());
}

function applyBattleAction(a) {
  if (!live) return { ok: false, error: 'No battle running.' };
  const b = live.b;
  if (a.type === 'BATTLE_RESULT_CLOSE') {
    battleView.hide();
    live = null;
    return { ok: true };
  }
  if (a.by !== b.turn) { toast('It is not that side\u2019s turn.'); return { ok: false, error: 'wrong side' }; }
  let err = null;
  switch (a.type) {
    case 'BATTLE_MOVE': err = B.perform(b, { type: 'move', stack: a.stack, x: a.x, y: a.y }); break;
    case 'BATTLE_ATTACK': err = B.perform(b, {
      type: 'attack',
      stack: a.stack,
      target: a.target,
      ...(a.attackDice !== undefined ? { attackDice: a.attackDice } : {}),
      ...(a.defenseDice !== undefined ? { defenseDice: a.defenseDice } : {}),
      isHumanControlled: live.control[b.turn] === 'human',
    }); break;
    case 'BATTLE_HOLD': err = B.perform(b, { type: 'hold', stack: a.stackId ?? a.stack }); break;
    case 'BATTLE_END_TURN': err = B.perform(b, { type: 'end' }); break;
    case 'BATTLE_RETREAT': err = B.perform(b, { type: 'retreat' }); break;
    case 'BATTLE_AUTO': B.autoResolve(b); break;
    default: err = 'Unknown action.';
  }
  if (err) { toast(err); return { ok: false, error: err }; }
  refreshLive();
  return { ok: true };
}

function finishLive() {
  clearTimeout(aiTimer);
  const { b, cfg } = live;
  showBattleResult(cfg, summarizeBattle(cfg, b), 'Battle result');
  showBattleResultOverlay(b, cfg, () => { live = null; });
}

function showBattleResultOverlay(b, cfg, onClose = () => {}) {
  battleView.showResult(b, {
    ctrl: b.attackerId,
    territoryName: `Sandbox: ${cfg.terrain}${cfg.fortress ? ', fortress' : ''}`,
    colors: COLORS,
    onClose: () => { battleView.hide(); onClose(); },
  });
}

function showBattleResult(cfg, r, title) {
  const who = { A: 'Attackers win', D: 'Defenders win', timeout: 'Time ran out: defenders hold', retreat: 'Attackers retreated' }[r.outcome] || r.outcome;
  $('#battleOut').className = 'sb-panel sb-out';
  $('#battleOut').innerHTML = `
    <h3>${esc(title)}: ${esc(who)}</h3>
    <div class="muted">${r.rounds} round(s), seed ${cfg.seed}, ${esc(cfg.terrain)}${cfg.fortress ? ' + fortress' : ''}</div>
    <div><b>Defender:</b> Defenders</div>
    <div><b>Land lost:</b> ${r.outcome === 'A' ? 'Yes — captured by the attackers' : 'No — held by the defenders'}</div>
    <table>
      <tr><th></th><th>Started</th><th>Survivors</th><th>Lost</th></tr>
      <tr><td>Attackers</td><td>${units(cfg.attacker)}</td><td>${units(r.survivors.A)}</td><td>${r.losses.A}</td></tr>
      <tr><td>Defenders</td><td>${units(cfg.defender)}</td><td>${units(r.survivors.D)}</td><td>${r.losses.D}</td></tr>
    </table>
    <div class="btns"><button class="btn" id="b-again">Same scenario again</button><button class="btn" id="b-swap">Swap sides</button></div>
    <details><summary>Battle log</summary><pre>${esc(r.log.join('\n'))}</pre></details>`;
  $('#b-again').addEventListener('click', () => startLive(readCfg()));
  $('#b-swap').addEventListener('click', () => {
    const c = readCfg();
    writeCfg({ ...c, attacker: c.defender, defender: c.attacker, attHpMult: c.defHpMult === 0.7 ? 1 : c.attHpMult, defHpMult: 1 });
    toast('Sides swapped.');
  });
}

$('#battleForm').addEventListener('submit', e => { e.preventDefault(); startLive(readCfg()); });
$('#b-quick').addEventListener('click', () => {
  const cfg = readCfg(), b = makeBattle(cfg);
  B.autoResolve(b);
  showBattleResult(cfg, summarizeBattle(cfg, b), 'Auto-resolved');
  showBattleResultOverlay(b, cfg);
});
$('#b-stats').addEventListener('click', () => {
  const cfg = readCfg();
  const n = Math.max(10, Math.min(5000, Number($('#b-n').value) || 300));
  const s = battleStats(cfg, n);
  $('#battleOut').className = 'sb-panel sb-out';
  $('#battleOut').innerHTML = `
    <h3>Computer vs computer, ${n} battles</h3>
    <div class="muted">${units(cfg.attacker)} attacking ${units(cfg.defender)} on ${esc(cfg.terrain)}${cfg.fortress ? ' + fortress' : ''}; seeds ${cfg.seed}, ${cfg.seed + 7919}, ...</div>
    <table>
      <tr><th>Attackers win</th><td>${pct(s.attackerWins)}</td></tr>
      <tr><th>Defenders win</th><td>${pct(s.defenderWins)}</td></tr>
      <tr><th>Time runs out</th><td>${pct(s.timeouts)}</td></tr>
      <tr><th>Average rounds</th><td>${s.avgRounds.toFixed(1)}</td></tr>
      <tr><th>Average losses</th><td>attackers ${s.avgLossAttacker.toFixed(1)}, defenders ${s.avgLossDefender.toFixed(1)}</td></tr>
    </table>`;
});

// ================================================================================================
// Mini-game tab
// ================================================================================================
const game = () => $('#m-game').value;
const seed = () => Math.floor(Number($('#m-seed').value)) || 1;

function showRewards() {
  $('#m-rewards').innerHTML = '<b>Rewards</b><br>' + rewardTable(game()).map(([t, x]) => `${esc(t)}: ${esc(x)}`).join('<br>');
}
$('#m-game').addEventListener('change', showRewards);
$('#m-rand').addEventListener('click', () => { $('#m-seed').value = Math.floor(Math.random() * 1e6); });
showRewards();

function showRun(title, g, s, inputs, result) {
  const v = verifyRun(g, s, inputs, result);
  const pill = v.tier === 'fail' ? 'bad' : 'good';
  $('#miniOut').className = 'sb-panel sb-out';
  $('#miniOut').innerHTML = `
    <h3>${esc(title)}: <span class="pill ${pill}">${esc(v.tier)}</span></h3>
    <div class="muted">${esc(GAMES[g].title)}, seed ${s}</div>
    <table>
      <tr><th>Completed</th><td>${result.completed ? 'yes' : 'no'}</td></tr>
      <tr><th>Progress</th><td>${pct(result.progress)}</td></tr>
      <tr><th>Hits / lives left</th><td>${result.hits} / ${result.lives}</td></tr>
      <tr><th>Guards defeated</th><td>${result.kills}</td></tr>
      <tr><th>Time</th><td>${(result.frames / 60).toFixed(1)} s (${result.frames} frames)</td></tr>
      <tr><th>Reward</th><td>${esc(v.reward.text)}</td></tr>
      <tr><th>Inputs recorded</th><td>${inputs.length}</td></tr>
      <tr><th>Verifier replay</th><td>${v.matches === null ? '-' : v.matches ? '<span class="pill good">identical result</span>' : '<span class="pill bad">MISMATCH</span>'}</td></tr>
    </table>
    <details><summary>Input log (paste into "Replay an input log")</summary><pre>${esc(JSON.stringify(inputs))}</pre></details>`;
  $('#m-json').value = JSON.stringify(inputs);
}

let playing = false;
$('#miniForm').addEventListener('submit', async e => {
  e.preventDefault();
  if (playing) return;               // a stray Space/Enter must never start a second run
  playing = true;
  $('#miniForm').inert = true;       // the form cannot take focus or clicks while the game is on screen
  try {
    const g = game(), s = seed();
    const { inputs, result } = await playMinigame({ game: g, seed: s, color: '#d2473f' });
    showRun('Your run', g, s, inputs, result);
  } finally {
    playing = false;
    $('#miniForm').inert = false;
  }
});
$('#m-bot').addEventListener('click', () => { const g = game(), s = seed(); const r = botInputs(g, s); showRun('Bot run', g, s, r.inputs, r.result); });
$('#m-idle').addEventListener('click', () => {
  const g = game(), s = seed();
  const v = verifyRun(g, s, [], null);
  showRun('No input', g, s, [], v.replay);
});
$('#m-course').addEventListener('click', () => {
  const g = game(), s = seed(), c = describeCourse(g, s);
  $('#miniOut').className = 'sb-panel sb-out';
  $('#miniOut').innerHTML = `<h3>${esc(GAMES[g].title)} course, seed ${s}</h3>
    <div class="muted">${c.length} obstacles over ${GAMES[g].length} px at ${GAMES[g].speed} px/frame</div>
    <pre>${esc(c.map(o => `x=${String(o.x).padStart(5)}  ${o.kind.padEnd(7)} w=${o.w} h=${o.h}`).join('\n'))}</pre>`;
});
$('#m-stats').addEventListener('click', () => {
  const g = game(), n = Math.max(5, Math.min(2000, Number($('#m-n').value) || 100));
  const st = minigameStats(g, n, seed());
  $('#miniOut').className = 'sb-panel sb-out';
  $('#miniOut').innerHTML = `<h3>${esc(GAMES[g].title)}: ${n} seeds from ${seed()}</h3>
    <table>
      <tr><th></th><th>perfect</th><th>good</th><th>fail</th></tr>
      <tr><td>Scripted bot</td><td>${st.bot.perfect}</td><td>${st.bot.good}</td><td>${st.bot.fail}</td></tr>
      <tr><td>No input</td><td>${st.idle.perfect}</td><td>${st.idle.good}</td><td>${st.idle.fail}</td></tr>
    </table>
    <div class="muted">Bot averages ${st.avgHits.toFixed(2)} hits and ${pct(st.avgProgress)} progress. Doing nothing must always fail.</div>`;
});
$('#m-replay').addEventListener('click', () => {
  let inputs;
  try { inputs = JSON.parse($('#m-json').value); } catch { toast('The input log is not valid JSON.'); return; }
  if (!Array.isArray(inputs)) { toast('The input log must be a list of [frame, key] pairs.'); return; }
  const v = verifyRun(game(), seed(), inputs, null);
  showRun('Replayed log', game(), seed(), inputs, v.replay);
});

writeCfg(SCENARIOS['All in']);
presetSel.value = 'All in';

// handy for debugging from the browser console
window.sandbox = { runBattle, battleStats, botInputs, verifyRun, tierOf, rewardOf };

// New sprite preview section
function mountSpritePreview() {
  const grid = document.getElementById('sprite-preview-grid');
  const picker = document.getElementById('sprite-preview-color');
  if (!grid || !picker) return;

  const render = () => {
    const color = picker.value;
    grid.innerHTML = '';

    for (const [key, template] of Object.entries(DEFAULT_SPRITE_MANIFEST)) {
      const normalized = template
        .replace(/xmlns="[^"]*"/, `xmlns="${SVG_NS}"`)
        .replaceAll('{{COLOR}}', color);

      const card = document.createElement('figure');
      card.style.cssText =
        'margin:0; width:88px; padding:8px 6px; text-align:center; background:#1c2128; border:1px solid #30363d; border-radius:6px; color:#e6edf3; font:12px/1.2 system-ui,sans-serif;';

      const img = document.createElement('img');
      img.width = 56;
      img.height = 56;
      img.alt = key;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;

      const caption = document.createElement('figcaption');
      caption.textContent = key;
      caption.style.marginTop = '6px';

      card.append(img, caption);
      grid.append(card);
    }
  };

  picker.addEventListener('input', render);
  render();
}

mountSpritePreview();

async function mountPackSpritePreview() {
  const grid = document.getElementById('pack-sprite-preview-grid');
  const picker = document.getElementById('pack-sprite-preview-color');
  if (!grid || !picker) return;

  // Cache SVG templates from both sprites.json (data.sprites) and unit/terrain overrides (sprites)
  const pack = rulesFor(selectedPack);
  const spritesManifest = { ...(pack.data?.sprites || {}), ...(pack.sprites || {}) };
  const spriteKeys = Object.keys(spritesManifest);
  const templates = {};
  for (const key of spriteKeys) {
    const src = spritesManifest[key];
    if (!src) continue;
    try {
      if (typeof src === 'string' && src.trim().startsWith('<')) {
        templates[key] = src;
      } else {
        const resp = await fetch(`src/shared/packs/${selectedPack}/${src}`);
        templates[key] = resp.ok ? await resp.text() : '';
      }
    } catch (e) {
      templates[key] = '';
    }
  }

  const render = () => {
    const color = picker.value;
    grid.innerHTML = '';

    for (const key of spriteKeys) {
      const tmpl = templates[key];
      if (!tmpl) continue;
      const svg = tmpl.replace(/var\(--color,\s*#[0-9a-f]+\)/gi, color).replace(/\{\{COLOR\}\}/g, color).replace(/\{\{INCOME\}\}/g, '1');

      const card = document.createElement('figure');
      card.style.cssText =
        'margin:0; width:88px; padding:8px 6px; text-align:center; background:#1c2128; border:1px solid #30363d; border-radius:6px; color:#e6edf3; font:12px/1.2 system-ui,sans-serif;';

      const img = document.createElement('img');
      img.width = 56;
      img.height = 56;
      img.alt = key;
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

      const caption = document.createElement('figcaption');
      caption.textContent = key;
      caption.style.marginTop = '6px';

      card.append(img, caption);
      grid.append(card);
    }
  };

  picker.oninput = render;
  render();
}

mountPackSpritePreview();
const packSelForSprites = document.getElementById('pack-select');
if (packSelForSprites) packSelForSprites.addEventListener('change', () => { selectedPack = packSelForSprites.value; mountPackSpritePreview(); });


function mountMapSandbox(sprites) {
  const canvas = document.getElementById('map-sandbox-canvas');
  if (!canvas) return;

  const seedInput = document.getElementById('map-seed');
  const countInput = document.getElementById('map-count');
  const regenBtn = document.getElementById('map-regen');
  const placeToggle = document.getElementById('map-place-toggle');
  const rotLabel = document.getElementById('map-rot-label');

  let pendingRot = 0;
  let state = null;
  const ui = {
    selected: null,
    hover: null,
    moveTargets: new Set(),
    attackTargets: new Set(),
    showMovable: false,
  };

  const render = () => {
    if (state) mapView.render(state, ui);
  };

  const mapView = new MapView(
    canvas,
    {
      onClick: (id, slot) => {
        if (!state) return;
        if (id) {
          ui.selected = ui.selected === id ? null : id;
          render();
          return;
        }
        if (slot && mapView.placingTile) {
          state.tilePlacedThisTurn = false;
          const res = applyAction(state, {
            type: 'PLACE_TILE',
            q: slot.q,
            r: slot.r,
            rot: pendingRot,
          });
          if (res.ok) {
            state = res.state;
            ui.selected = state.lastPlacedTileId;
            render();
          }
        }
      },
      onHover: (id, _ev, slot) => {
        ui.hover = id;
        mapView.hoverSlot = slot;
        render();
      },
      onLeave: () => {
        ui.hover = null;
        mapView.hoverSlot = null;
        render();
      },
    },
    sprites
  );

  mapView.placingTile = Boolean(placeToggle?.checked);

  const rebuild = () => {
    const seed = Number.parseInt(seedInput?.value ?? '1', 10) || 1;
    const count = Math.max(1, Math.min(60, Number.parseInt(countInput?.value ?? '24', 10) || 24));
    state = {
      phase: 'play',
      current: 0,
      actionCount: 0,
      tilePlacedThisTurn: false,
      pack: selectedPack,
      players: activePack.colors.map((c) => ({ name: c.name, color: c.hex })),
      territories: {},
      adj: {},
    };
    generateHexMap(state, count, seed);
    ui.selected = null;
    ui.hover = null;
    mapView.hoverSlot = null;
    render();
  };

  regenBtn?.addEventListener('click', rebuild);
  seedInput?.addEventListener('change', rebuild);
  countInput?.addEventListener('change', rebuild);
  placeToggle?.addEventListener('change', () => {
    mapView.placingTile = placeToggle.checked;
    mapView.hoverSlot = null;
    render();
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'r' || ev.key === 'R') {
      pendingRot = (pendingRot + 1) % 6;
      if (rotLabel) rotLabel.textContent = `Rotation: ${pendingRot} (press R)`;
      render();
    }
  });

  rebuild();
}

mountMapSandbox(sprites);
