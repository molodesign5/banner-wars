// Sandbox: run one battle or one mini-game on its own. No game state, no map, no players.
// It drives the same engines (battle.js, minigames.js) and the same views (BattleView,
// playMinigame) as the real game, through the shared test bench.

import * as B from '../shared/battle.ts';
import { GAMES, tierOf, rewardOf, rewardTable } from '../shared/minigames.ts';
import {
  battleConfig, makeBattle, summarizeBattle, runBattle, battleStats, SCENARIOS,
  botInputs, verifyRun, minigameStats, describeCourse,
} from '../shared/testbench.ts';
import { BattleView } from './battleView.ts';
import { playMinigame } from './minigameView.ts';
import { mountOverlays } from './overlays.ts';
import { createSpriteStore, DEFAULT_SPRITE_MANIFEST } from './sprites.ts';
import { createAudio } from './audio.ts';
import { PLAYER_COLORS } from '../shared/data.ts';
import { applyAction, generateHexMap } from '../shared/rules.ts';
import { MapView } from './mapView.ts';
import type { BattleState } from '../shared/battle.ts';
import type { MinigameInput } from '../shared/minigames.ts';
import type { GameState } from '../shared/rules.ts';
import type { BattleConfigInput } from '../shared/testbench.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type Side = 'A' | 'D';
export type ControlMode = 'human' | 'ai';
export type SimSpeed = 'normal' | 'fast' | 'instant';
export type MinigameId = 'rail' | 'citadel';
export type UnitKey = 'i' | 'c' | 'a';
export type UnitCounts = Record<UnitKey, number>;

export interface BattleConfig {
  attacker: UnitCounts;
  defender: UnitCounts;
  terrain: string;
  fortress: boolean;
  seed: number;
  attHpMult: number;
  defHpMult: number;
}

export interface BattleInstance {
  turn: Side;
  result: string | null;
}

export interface BattleSummary {
  outcome: string;
  rounds: number;
  survivors: Record<Side, UnitCounts>;
  losses: Record<Side, number>;
  log: string[];
}

export interface BattleStatsResult {
  attackerWins: number;
  defenderWins: number;
  timeouts: number;
  avgRounds: number;
  avgLossAttacker: number;
  avgLossDefender: number;
}

export type BattleViewAction =
  | { type: 'BATTLE_MOVE'; by: Side; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; by: Side; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; by: Side; stack: string }
  | { type: 'BATTLE_END_TURN' | 'BATTLE_RETREAT' | 'BATTLE_AUTO'; by: number | Side };

export type DispatchResult = { ok: true } | { ok: false; error: string };

export interface MinigameResult {
  completed: boolean;
  progress: number;
  hits: number;
  lives: number;
  kills: number;
  frames: number;
}

export interface HexSlot {
  q: number;
  r: number;
}

interface SandboxMapState {
  phase: string;
  current: number;
  actionCount: number;
  tilePlacedThisTurn: boolean;
  lastPlacedTileId?: string | null;
  players: Array<{ name: string; color: string }>;
  territories: Record<string, unknown>;
  adj: Record<string, string[]>;
}

declare global {
  interface Window {
    sandbox?: {
      runBattle: typeof runBattle;
      battleStats: typeof battleStats;
      botInputs: typeof botInputs;
      verifyRun: typeof verifyRun;
      tierOf: typeof tierOf;
      rewardOf: typeof rewardOf;
    };
  }
}

// ------------------------------------------------------------------------------------------------
// Initialization & Helpers
// ------------------------------------------------------------------------------------------------
export const sprites = createSpriteStore();
sprites.preload();

export const audio = createAudio();
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');

audio.bindUnlockListeners(window);
mountOverlays();

function qs<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing required DOM element: ${selector}`);
  return el;
}

const ESC_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, c => ESC_MAP[c] ?? c);

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;
const units = (u: UnitCounts): string => `${u.i} Inf, ${u.c} Cav, ${u.a} Art`;

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string): void {
  const t = qs('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3200);
}

// ---- tabs ------------------------------------------------------------------------------------
for (const b of document.querySelectorAll<HTMLElement>('.tab')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll<HTMLElement>('.tab')) {
      x.classList.toggle('active', x === b);
    }
    qs('#tab-battle').hidden = b.dataset.tab !== 'battle';
    qs('#tab-mini').hidden = b.dataset.tab !== 'mini';
  });
}

// ================================================================================================
// Battle tab
// ================================================================================================
const COLORS: Record<Side, string> = { A: '#d2473f', D: '#3d86d8' };

function readCfg(): BattleConfig {
  const num = (id: string): number =>
    Math.max(0, Math.min(40, Number(qs<HTMLInputElement>(id).value) || 0));

  return battleConfig({
    attacker: { i: num('#a-i'), c: num('#a-c'), a: num('#a-a') },
    defender: { i: num('#d-i'), c: num('#d-c'), a: num('#d-a') },
    terrain: qs<HTMLSelectElement>('#b-terrain').value,
    fortress: qs<HTMLInputElement>('#b-fortress').checked,
    seed: Math.floor(Number(qs<HTMLInputElement>('#b-seed').value)) || 1,
    attHpMult: Number(qs<HTMLInputElement | HTMLSelectElement>('#b-atthp').value),
    defHpMult: Number(qs<HTMLInputElement | HTMLSelectElement>('#b-defhp').value),
  }) as BattleConfig;
}

function writeCfg(raw: BattleConfigInput): void {
  const c = battleConfig(raw) as BattleConfig;
  qs<HTMLInputElement>('#a-i').value = String(c.attacker.i);
  qs<HTMLInputElement>('#a-c').value = String(c.attacker.c);
  qs<HTMLInputElement>('#a-a').value = String(c.attacker.a);
  qs<HTMLInputElement>('#d-i').value = String(c.defender.i);
  qs<HTMLInputElement>('#d-c').value = String(c.defender.c);
  qs<HTMLInputElement>('#d-a').value = String(c.defender.a);
  qs<HTMLSelectElement>('#b-terrain').value = c.terrain;
  qs<HTMLInputElement>('#b-fortress').checked = c.fortress;
  qs<HTMLInputElement>('#b-seed').value = String(c.seed);
  qs<HTMLInputElement | HTMLSelectElement>('#b-atthp').value = String(c.attHpMult);
  qs<HTMLInputElement | HTMLSelectElement>('#b-defhp').value = String(c.defHpMult);
  syncJson();
}

const syncJson = (): void => {
  qs<HTMLTextAreaElement>('#b-json').value = JSON.stringify(readCfg(), null, 2);
};

const presetSel = qs<HTMLSelectElement>('#b-preset');
presetSel.innerHTML =
  '<option value="">Custom</option>' +
  Object.keys(SCENARIOS)
    .map(n => `<option>${esc(n)}</option>`)
    .join('');

presetSel.addEventListener('change', () => {
  const scenario = SCENARIOS[presetSel.value as keyof typeof SCENARIOS];
  if (scenario) writeCfg(scenario);
});

for (const el of document.querySelectorAll('#battleForm input, #battleForm select')) {
  if (el !== presetSel) {
    el.addEventListener('change', () => {
      presetSel.value = '';
      syncJson();
    });
  }
}

qs('#b-rand').addEventListener('click', () => {
  qs<HTMLInputElement>('#b-seed').value = String(Math.floor(Math.random() * 1e6));
  syncJson();
});

qs('#b-load').addEventListener('click', () => {
  try {
    writeCfg(JSON.parse(qs<HTMLTextAreaElement>('#b-json').value) as Partial<BattleConfig>);
    toast('Scenario loaded.');
  } catch {
    toast('That is not valid scenario JSON.');
  }
});

// ---- the live battle (a thin stand-in for the rules engine: it only applies battle actions) ----
interface LiveBattleSession {
  cfg: BattleConfig;
  b: BattleState;
  control: Record<Side, ControlMode>;
}

let live: LiveBattleSession | null = null;
let aiTimer: ReturnType<typeof setTimeout> | undefined;

const battleView = new BattleView(qs('#battleOverlay'), { dispatch: applyBattleAction as any }, sprites);

function delay(): number {
  const s = qs<HTMLSelectElement>('#b-speed').value as SimSpeed;
  return s === 'instant' ? 0 : s === 'fast' ? 70 : 420;
}

function startLive(cfg: BattleConfig): void {
  clearTimeout(aiTimer);
  live = {
    cfg,
    b: makeBattle(cfg) as BattleState,
    control: {
      A: qs<HTMLSelectElement>('#b-ctrlA').value as ControlMode,
      D: qs<HTMLSelectElement>('#b-ctrlD').value as ControlMode,
    },
  };
  refreshLive();
}

function refreshLive(): void {
  if (!live) return;
  const { b, cfg, control } = live;
  if (b.result) {
    finishLive();
    return;
  }

  const side = b.turn;
  battleView.update(b, {
    ctrl: side,
    human: control[side] === 'human',
    colors: COLORS,
    territoryName: `Sandbox: ${cfg.terrain}${cfg.fortress ? ', fortress' : ''}`,
  });

  clearTimeout(aiTimer);
  if (control[side] === 'ai') {
    aiTimer = setTimeout(() => {
      if (!live || live.b !== b || b.result) return;
      const err = B.perform(b, B.aiAction(b));
      if (err) B.endTurn(b);
      refreshLive();
    }, delay());
  }
}

function applyBattleAction(a: BattleViewAction): DispatchResult {
  if (!live) return { ok: false, error: 'No battle running.' };
  const b = live.b;
  if (a.by !== b.turn) {
    toast('It is not that side’s turn.');
    return { ok: false, error: 'wrong side' };
  }

  let err: string | null = null;
  switch (a.type) {
    case 'BATTLE_MOVE':
      err = B.perform(b, { type: 'move', stack: a.stack, x: a.x, y: a.y });
      break;
    case 'BATTLE_ATTACK':
      err = B.perform(b, { type: 'attack', stack: a.stack, target: a.target });
      break;
    case 'BATTLE_HOLD':
      err = B.perform(b, { type: 'hold', stack: a.stack });
      break;
    case 'BATTLE_END_TURN':
      err = B.perform(b, { type: 'end' });
      break;
    case 'BATTLE_RETREAT':
      err = B.perform(b, { type: 'retreat' });
      break;
    case 'BATTLE_AUTO':
      B.autoResolve(b);
      break;
    default:
      err = 'Unknown action.';
  }

  if (err) {
    toast(err);
    return { ok: false, error: err };
  }
  refreshLive();
  return { ok: true };
}

function finishLive(): void {
  if (!live) return;
  clearTimeout(aiTimer);
  const { b, cfg } = live;
  battleView.hide();
  showBattleResult(cfg, summarizeBattle(cfg, b) as BattleSummary, 'Battle result');
  live = null;
}

const OUTCOME_LABELS: Record<string, string> = {
  A: 'Attackers win',
  D: 'Defenders win',
  timeout: 'Time ran out: defenders hold',
  retreat: 'Attackers retreated',
};

function showBattleResult(cfg: BattleConfig, r: BattleSummary, title: string): void {
  const who = OUTCOME_LABELS[r.outcome] ?? r.outcome;
  const out = qs('#battleOut');
  out.className = 'sb-panel sb-out';
  out.innerHTML = `
    <h3>${esc(title)}: ${esc(who)}</h3>
    <div class="muted">${r.rounds} round(s), seed ${cfg.seed}, ${esc(cfg.terrain)}${cfg.fortress ? ' + fortress' : ''}</div>
    <table>
      <tr><th></th><th>Started</th><th>Survivors</th><th>Lost</th></tr>
      <tr><td>Attackers</td><td>${units(cfg.attacker)}</td><td>${units(r.survivors.A)}</td><td>${r.losses.A}</td></tr>
      <tr><td>Defenders</td><td>${units(cfg.defender)}</td><td>${units(r.survivors.D)}</td><td>${r.losses.D}</td></tr>
    </table>
    <div class="btns"><button class="btn" id="b-again">Same scenario again</button><button class="btn" id="b-swap">Swap sides</button></div>
    <details><summary>Battle log</summary><pre>${esc(r.log.join('\n'))}</pre></details>`;

  qs('#b-again', out).addEventListener('click', () => startLive(readCfg()));
  qs('#b-swap', out).addEventListener('click', () => {
    const c = readCfg();
    writeCfg({
      ...c,
      attacker: c.defender,
      defender: c.attacker,
      attHpMult: c.defHpMult === 0.7 ? 1 : c.attHpMult,
      defHpMult: 1,
    });
    toast('Sides swapped.');
  });
}

qs<HTMLFormElement>('#battleForm').addEventListener('submit', e => {
  e.preventDefault();
  startLive(readCfg());
});

qs('#b-quick').addEventListener('click', () => {
  const cfg = readCfg();
  showBattleResult(cfg, runBattle(cfg) as BattleSummary, 'Auto-resolved');
});

qs('#b-stats').addEventListener('click', () => {
  const cfg = readCfg();
  const n = Math.max(10, Math.min(5000, Number(qs<HTMLInputElement>('#b-n').value) || 300));
  const s = battleStats(cfg, n) as BattleStatsResult;
  const out = qs('#battleOut');
  out.className = 'sb-panel sb-out';
  out.innerHTML = `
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
const game = (): MinigameId => qs<HTMLSelectElement>('#m-game').value as MinigameId;
const seed = (): number => Math.floor(Number(qs<HTMLInputElement>('#m-seed').value)) || 1;

function showRewards(): void {
  const table = rewardTable(game()) as Array<[string, string]>;
  qs('#m-rewards').innerHTML =
    '<b>Rewards</b><br>' + table.map(([t, x]) => `${esc(t)}: ${esc(x)}`).join('<br>');
}

qs('#m-game').addEventListener('change', showRewards);
qs('#m-rand').addEventListener('click', () => {
  qs<HTMLInputElement>('#m-seed').value = String(Math.floor(Math.random() * 1e6));
});
showRewards();

function showRun(title: string, g: MinigameId, s: number, inputs: MinigameInput[], result: MinigameResult): void {
  const v = verifyRun(g, s, inputs, result) as {
    tier: string;
    reward: { text: string };
    matches: boolean | null;
  };
  const pill = v.tier === 'fail' ? 'bad' : 'good';
  const out = qs('#miniOut');
  out.className = 'sb-panel sb-out';
  out.innerHTML = `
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
  qs<HTMLTextAreaElement>('#m-json').value = JSON.stringify(inputs);
}

let playing = false;
const miniForm = qs<HTMLFormElement>('#miniForm');
miniForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (playing) return; // a stray Space/Enter must never start a second run
  playing = true;
  miniForm.inert = true; // the form cannot take focus or clicks while the game is on screen
  try {
    const g = game();
    const s = seed();
    const { inputs, result } = (await playMinigame({ game: g, seed: s, color: '#d2473f' })) as {
      inputs: MinigameInput[];
      result: MinigameResult;
    };
    showRun('Your run', g, s, inputs, result);
  } finally {
    playing = false;
    miniForm.inert = false;
  }
});

qs('#m-bot').addEventListener('click', () => {
  const g = game();
  const s = seed();
  const r = botInputs(g, s) as { inputs: MinigameInput[]; result: MinigameResult };
  showRun('Bot run', g, s, r.inputs, r.result);
});

qs('#m-idle').addEventListener('click', () => {
  const g = game();
  const s = seed();
  const v = verifyRun(g, s, [], null) as { replay: MinigameResult };
  showRun('No input', g, s, [], v.replay);
});

qs('#m-course').addEventListener('click', () => {
  const g = game();
  const s = seed();
  const c = describeCourse(g, s) as Array<{ x: number; kind: string; w: number; h: number }>;
  const out = qs('#miniOut');
  out.className = 'sb-panel sb-out';
  out.innerHTML = `<h3>${esc(GAMES[g].title)} course, seed ${s}</h3>
    <div class="muted">${c.length} obstacles over ${GAMES[g].length} px at ${GAMES[g].speed} px/frame</div>
    <pre>${esc(c.map(o => `x=${String(o.x).padStart(5)}  ${o.kind.padEnd(7)} w=${o.w} h=${o.h}`).join('\n'))}</pre>`;
});

qs('#m-stats').addEventListener('click', () => {
  const g = game();
  const n = Math.max(5, Math.min(2000, Number(qs<HTMLInputElement>('#m-n').value) || 100));
  const st = minigameStats(g, n, seed()) as {
    bot: Record<'perfect' | 'good' | 'fail', number>;
    idle: Record<'perfect' | 'good' | 'fail', number>;
    avgHits: number;
    avgProgress: number;
  };
  const out = qs('#miniOut');
  out.className = 'sb-panel sb-out';
  out.innerHTML = `<h3>${esc(GAMES[g].title)}: ${n} seeds from ${seed()}</h3>
    <table>
      <tr><th></th><th>perfect</th><th>good</th><th>fail</th></tr>
      <tr><td>Scripted bot</td><td>${st.bot.perfect}</td><td>${st.bot.good}</td><td>${st.bot.fail}</td></tr>
      <tr><td>No input</td><td>${st.idle.perfect}</td><td>${st.idle.good}</td><td>${st.idle.fail}</td></tr>
    </table>
    <div class="muted">Bot averages ${st.avgHits.toFixed(2)} hits and ${pct(st.avgProgress)} progress. Doing nothing must always fail.</div>`;
});

qs('#m-replay').addEventListener('click', () => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(qs<HTMLTextAreaElement>('#m-json').value);
  } catch {
    toast('The input log is not valid JSON.');
    return;
  }
  if (!Array.isArray(parsed)) {
    toast('The input log must be a list of [frame, key] pairs.');
    return;
  }
  const inputs = parsed as MinigameInput[];
  const g = game();
  const s = seed();
  const v = verifyRun(g, s, inputs, null) as { replay: MinigameResult };
  showRun('Replayed log', g, s, inputs, v.replay);
});

writeCfg(SCENARIOS['Even infantry fight']);
presetSel.value = 'Even infantry fight';

// handy for debugging from the browser console
window.sandbox = { runBattle, battleStats, botInputs, verifyRun, tierOf, rewardOf };

// ================================================================================================
// Sprite preview section
// ================================================================================================
function mountSpritePreview(): void {
  const grid = document.getElementById('sprite-preview-grid');
  const picker = document.getElementById('sprite-preview-color') as HTMLInputElement | null;
  if (!grid || !picker) return;

  const render = (): void => {
    const color = picker.value;
    grid.innerHTML = '';

    for (const [key, template] of Object.entries(DEFAULT_SPRITE_MANIFEST as Record<string, string>)) {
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

// ================================================================================================
// Map sandbox section
// ================================================================================================
function mountMapSandbox(spriteStore: ReturnType<typeof createSpriteStore>): void {
  const canvas = document.getElementById('map-sandbox-canvas') as HTMLCanvasElement | null;
  if (!canvas) return;

  const seedInput = document.getElementById('map-seed') as HTMLInputElement | null;
  const countInput = document.getElementById('map-count') as HTMLInputElement | null;
  const regenBtn = document.getElementById('map-regen');
  const placeToggle = document.getElementById('map-place-toggle') as HTMLInputElement | null;
  const rotLabel = document.getElementById('map-rot-label');

  let pendingRot = 0;
  let state: any = null;
  const ui = {
    selected: null as string | null,
    hover: null as string | null,
    moveTargets: new Set<string>(),
    attackTargets: new Set<string>(),
    showMovable: false,
  };

  const render = (): void => {
    if (state) mapView.render(state, ui);
  };

  const mapView = new MapView(
    canvas,
    {
      onClick: (id: string | null, slot?: HexSlot | null) => {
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
            by: state.current ?? 0,
            q: slot.q,
            r: slot.r,
            rot: pendingRot,
          }) as { ok: true; state: any } | { ok: false };
          if (res.ok) {
            state = res.state;
            ui.selected = state.lastPlacedTileId ?? null;
            render();
          }
        }
      },
      onHover: (id: string | null, _ev: MouseEvent, slot?: HexSlot | null) => {
        ui.hover = id;
        mapView.hoverSlot = slot ?? null;
        render();
      },
      onLeave: () => {
        ui.hover = null;
        mapView.hoverSlot = null;
        render();
      },
    },
    spriteStore
  );

  mapView.placingTile = Boolean(placeToggle?.checked);

  const rebuild = (): void => {
    const mapSeed = Number.parseInt(seedInput?.value ?? '1', 10) || 1;
    const count = Math.max(1, Math.min(60, Number.parseInt(countInput?.value ?? '24', 10) || 24));
    state = {
      phase: 'play',
      current: 0,
      actionCount: 0,
      tilePlacedThisTurn: false,
      players: PLAYER_COLORS.map(c => ({ name: c.name, color: c.hex })),
      territories: {},
      adj: {},
    };
    generateHexMap(state, count, mapSeed);
    ui.selected = null;
    ui.hover = null;
    mapView.hoverSlot = null;
    render();
  };

  regenBtn?.addEventListener('click', rebuild);
  seedInput?.addEventListener('change', rebuild);
  countInput?.addEventListener('change', rebuild);
  placeToggle?.addEventListener('change', () => {
    mapView.placingTile = Boolean(placeToggle.checked);
    mapView.hoverSlot = null;
    render();
  });
  window.addEventListener('keydown', ev => {
    if (ev.key === 'r' || ev.key === 'R') {
      pendingRot = (pendingRot + 1) % 6;
      if (rotLabel) rotLabel.textContent = `Rotation: ${pendingRot} (press R)`;
      render();
    }
  });

  rebuild();
}

mountMapSandbox(sprites);
