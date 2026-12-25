import { createGame, controllerOf, total, movable, fmtUnits, unitCost, computeIncome, ADJ } from '../shared/rules.js';
import { nextAiAction } from '../shared/ai.js';
import { TB, REGION_BY_ID, UNITS, UNIT_KEYS, PLAYER_COLORS, TERRITORIES, NEUTRAL_COLOR, TERRAIN_LABELS } from '../shared/data.js';
import { LocalSession } from './session.js';
import { MapView } from './mapView.js';
import { BattleView } from './battleView.js';
import { playMinigame } from './minigameView.js';
import { mountOverlays } from './overlays.js';
import { createSpriteStore } from './sprites.js';
import { createAudio } from './audio.js';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type UnitKey = 'i' | 'c' | 'a';
export type UnitCounts = Record<UnitKey, number>;
export type GamePhase = 'main' | 'battle' | 'minigame' | 'gameover';
export type BattleMode = 'manual' | 'auto';
export type MapMode = 'classic' | 'hex';
export type AiSpeed = 'normal' | 'fast' | 'instant';
export type MinigameType = 'rail' | 'citadel';

export interface HexSlot {
  q: number;
  r: number;
}

export interface Player {
  id: number;
  name: string;
  color: string;
  ai: boolean;
  alive: boolean;
  gold: number;
}

export interface TerritoryMeta {
  name: string;
  terrain: string;
  income: number;
  region?: string;
  fortress?: boolean;
  railway?: boolean;
}

export interface TerritoryState extends Partial<TerritoryMeta> {
  owner: number;
  units: UnitCounts;
  locked: UnitCounts;
}

export interface BattleState {
  attackerId: number;
  defenderId: number;
  territory: string;
}

export interface GameState {
  phase: GamePhase;
  current: number;
  round: number;
  winner: number;
  actionCount: number;
  players: Player[];
  territories: Record<string, TerritoryState>;
  adj?: Record<string, string[]>;
  tilePlacedThisTurn?: boolean;
  event?: { title: string; text: string } | null;
  battle?: BattleState;
  pending?: { to: string };
  pendingMinigame?: { game: MinigameType; seed: number; player: number };
  settings: {
    battleMode: BattleMode;
    mapMode: MapMode;
    maxRounds: number;
    winPct: number;
  };
  modifiers: {
    storm: boolean;
    discount: number;
    incomeDelta: Record<string, number>;
  };
  log: string[];
}

export type GameAction =
  | { type: 'PLACE_TILE'; by: number; q: number; r: number; rot: number }
  | { type: 'MOVE' | 'ATTACK'; by: number; from: string; to: string; units: UnitCounts }
  | { type: 'RECRUIT'; by: number; territory: string; unit: UnitKey; count: number }
  | { type: 'END_TURN' | 'BATTLE_END_TURN' | 'MINIGAME_SKIP'; by: number }
  | { type: 'MINIGAME_RESULT'; by: number; inputs: unknown };

export type DispatchResult = { ok: true } | { ok: false; error: string };

interface UiState {
  selected: string | null;
  hover: string | null;
  aiTimer: ReturnType<typeof setTimeout> | null;
  aiFails: number;
  promptKey: number | null;
  miniBusy: boolean;
  over: boolean;
  speed: AiSpeed;
}

interface GameSetupOptions {
  battleMode: BattleMode;
  mapMode: MapMode;
  players: Array<{ name: string; ai: boolean }>;
}

// ------------------------------------------------------------------------------------------------
// Initialization & Helpers
// ------------------------------------------------------------------------------------------------
export const sprites = createSpriteStore();
export const audio = createAudio();
audio.bindUnlockListeners(window);
sprites.preload();
mountOverlays();

const tileMeta = (st: GameState | null, id: string): TerritoryMeta =>
  st?.territories?.[id]?.name ? (st.territories[id] as TerritoryMeta) : TB[id];

const neighborsOf = (st: GameState | null, id: string): string[] =>
  st?.adj?.[id] ?? ADJ[id] ?? [];

let pendingRot = 0;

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

const MG_INFO: Record<MinigameType, { title: string; blurb: string; reward: string; controls: string }> = {
  rail: {
    title: 'Rail Dash',
    blurb: 'A supply train rattles through this territory. Leap across its cars and grab the cargo.',
    reward: 'Reward: gold from the train (up to 8), taken from the defender when there is one.',
    controls: 'Space / \u2191 to jump (or the on-screen button).',
  },
  citadel: {
    title: 'Citadel Raid',
    blurb: 'Run the fortress walls, jump hazards and cut down the guards before you reach the gate.',
    reward: 'Reward: a perfect run opens the gates (instant capture). Finishing weakens the garrison by 30%. Failing costs you 15% of your troops.',
    controls: 'Space / \u2191 to jump, X / Enter to attack (or the on-screen buttons).',
  },
};

const ui: UiState = {
  selected: null,
  hover: null,
  aiTimer: null,
  aiFails: 0,
  promptKey: null,
  miniBusy: false,
  over: false,
  speed: 'normal',
};

let session: LocalSession<GameState, GameAction> | null = null;

// ------------------------------------------------------------------------------------------------
// Small UI helpers
// ------------------------------------------------------------------------------------------------
function modal(html: string, { cls = '', closable = true }: { cls?: string; closable?: boolean } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  qs('#modalRoot').appendChild(back);

  const close = () => back.remove();
  if (closable) {
    back.addEventListener('mousedown', e => {
      if (e.target === back) close();
    });
  }
  return { el: back.firstElementChild as HTMLElement, close };
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string): void {
  const t = qs('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 3600);
}

function doDispatch(action: GameAction): DispatchResult {
  if (!session) return { ok: false, error: 'No game.' };
  const r = session.dispatch(action) as DispatchResult;
  if (!r.ok) toast(r.error);
  return r;
}

const isAi = (st: GameState, id: number | null): boolean =>
  id === -1 || (id !== null && Boolean(st.players[id]?.ai));

const humanMain = (st: GameState | null): st is GameState =>
  Boolean(st && st.phase === 'main' && !isAi(st, st.current));

// ------------------------------------------------------------------------------------------------
// Views
// ------------------------------------------------------------------------------------------------
const map = new MapView(
  qs('#map'),
  {
    onClick: (id: string | null, slot?: HexSlot | null) => onMapClick(id, slot),
    onHover: (id: string | null, ev: MouseEvent, slot?: HexSlot | null) => onMapHover(id, ev, slot),
    onLeave: () => {
      ui.hover = null;
      map.hoverSlot = null;
      qs('#tooltip').hidden = true;
      renderMap();
    },
  },
  sprites
);

const battleView = new BattleView(qs('#battleOverlay'), { dispatch: doDispatch }, sprites);

function mapUi(st: GameState) {
  const o = {
    selected: ui.selected,
    hover: ui.hover,
    moveTargets: new Set<string>(),
    attackTargets: new Set<string>(),
    showMovable: humanMain(st),
  };

  if (humanMain(st) && ui.selected) {
    const s = st.territories[ui.selected];
    if (s && s.owner === st.current && total(movable(s)) > 0 && total(s.units) > 1) {
      for (const nb of neighborsOf(st, ui.selected)) {
        const target = st.territories[nb];
        if (target) {
          (target.owner === st.current ? o.moveTargets : o.attackTargets).add(nb);
        }
      }
    }
  }
  return o;
}

function renderMap(): void {
  if (!session) return;
  const st = session.state;
  const canPlaceHex = humanMain(st) && st.settings?.mapMode === 'hex' && !st.tilePlacedThisTurn;
  map.placingTile = canPlaceHex;
  map.pendingRot = pendingRot;
  if (!canPlaceHex) map.hoverSlot = null;
  map.render(st, mapUi(st));
}

function onMapHover(id: string | null, ev: MouseEvent, slot: HexSlot | null = null): void {
  const tip = qs('#tooltip');
  const prevSlot = map.hoverSlot as HexSlot | null;
  const slotChanged =
    (prevSlot?.q ?? null) !== (slot?.q ?? null) ||
    (prevSlot?.r ?? null) !== (slot?.r ?? null);

  if (id !== ui.hover || slotChanged) {
    ui.hover = id;
    map.hoverSlot = slot;
    renderMap();
  }
  if (!id || !session) {
    tip.hidden = true;
    return;
  }

  const st = session.state;
  const t = tileMeta(st, id);
  const s = st.territories[id];
  const owner = s.owner >= 0 ? st.players[s.owner].name : 'Neutral';
  const terrainName = TERRAIN_LABELS[t.terrain] ?? t.terrain;
  const fortLabel = t.fortress ? `, ${TERRAIN_LABELS.fortress}` : '';
  const roadLabel = t.railway ? `, ${TERRAIN_LABELS.railway}` : '';

  tip.innerHTML = `<b>${esc(t.name)}</b><br>${esc(owner)} \u2022 ${esc(fmtUnits(s.units))}<br><span class="muted">${esc(terrainName)}, income ${t.income}${fortLabel}${roadLabel}</span>`;
  tip.hidden = false;
  tip.style.left = `${Math.min(window.innerWidth - 250, ev.clientX + 16)}px`;
  tip.style.top = `${ev.clientY + 16}px`;
}

function onMapClick(id: string | null, slot: HexSlot | null = null): void {
  const st = session?.state ?? null;
  if (!humanMain(st)) return;

  if (!id) {
    if (slot && map.placingTile) {
      const r = doDispatch({ type: 'PLACE_TILE', by: st.current, q: slot.q, r: slot.r, rot: pendingRot });
      if (r.ok) {
        pendingRot = 0;
        map.pendingRot = 0;
        map.hoverSlot = null;
      }
      return;
    }
    ui.selected = null;
    renderAll();
    return;
  }

  const me = st.current;
  const from = ui.selected;
  if (from && from !== id && st.territories[from]?.owner === me && neighborsOf(st, from).includes(id)) {
    openMoveDialog(from, id);
    return;
  }
  ui.selected = id;
  renderAll();
}

function renderTop(st: GameState): void {
  const ev = qs('#eventBanner');
  if (st.event) {
    ev.hidden = false;
    ev.innerHTML = `<b>${esc(st.event.title)}.</b> ${esc(st.event.text)}`;
  } else {
    ev.hidden = true;
  }
}

function renderPlayers(st: GameState): void {
  const stats = st.players.map(() => ({ land: 0, troops: 0 }));
  for (const t of Object.values(st.territories)) {
    if (t.owner >= 0 && stats[t.owner]) {
      stats[t.owner].land++;
      stats[t.owner].troops += total(t.units);
    }
  }
  qs('#players').innerHTML = st.players
    .map(
      p => `
    <div class="pcard ${p.id === st.current && st.phase !== 'gameover' ? 'cur' : ''} ${p.alive ? '' : 'dead'}">
      <span class="swatch" style="background:${p.color}"></span>
      <div class="pname">${esc(p.name)}${p.ai ? '<em>AI</em>' : ''}</div>
      <div class="pstats">${stats[p.id].land} land \u2022 ${stats[p.id].troops} troops \u2022 ${p.gold} gold</div>
    </div>`
    )
    .join('');
}

function renderTurn(st: GameState): void {
  const p = st.players[st.current];
  const chips: string[] = [];
  if (st.settings.battleMode === 'auto') chips.push('<span class="chip">Battles auto-resolved</span>');
  if (st.modifiers.storm) chips.push('<span class="chip warn">Storm: no cavalry</span>');
  if (st.modifiers.discount) chips.push(`<span class="chip warn">Merchant: recruits \u2212${st.modifiers.discount}</span>`);

  for (const [rid, d] of Object.entries(st.modifiers.incomeDelta)) {
    if (d && REGION_BY_ID[rid]) {
      chips.push(`<span class="chip warn">${esc(REGION_BY_ID[rid].name)} income ${d > 0 ? '+' : '\u2212'}${Math.abs(d)}</span>`);
    }
  }

  const mine = humanMain(st);
  const inc = computeIncome(st, p.id).total;
  qs('#turnBox').innerHTML = `
    <div class="turn-title"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}\u2019s turn</div>
    <div class="sub">Round ${st.round} of ${st.settings.maxRounds} \u2022 ${p.gold} gold \u2022 income ${inc}/turn \u2022 win at ${Math.ceil(TERRITORIES.length * st.settings.winPct)} territories</div>
    <div class="chips">${chips.join('')}</div>
    <button class="btn primary" data-act="end" ${mine ? '' : 'disabled'}>End turn</button>`;
}

function renderSel(st: GameState): void {
  const box = qs('#selBox');
  if (!ui.selected || !st.territories[ui.selected]) {
    box.innerHTML = '<div class="muted">Click a territory to inspect it. Click one of yours, then a neighbour, to move or attack.</div>';
    return;
  }

  const t = tileMeta(st, ui.selected);
  const s = st.territories[ui.selected];
  const owner = s.owner >= 0 ? st.players[s.owner].name : 'Neutral garrison';
  const regionLabel = t.region && REGION_BY_ID[t.region] ? REGION_BY_ID[t.region].name : 'Frontier';

  const rows = (UNIT_KEYS as UnitKey[])
    .map(
      k =>
        `<div class="urow"><span>${UNITS[k].name}</span><span>${s.units[k]}${s.locked[k] ? ` <span class="muted">(${s.locked[k]} locked)</span>` : ''}</span></div>`
    )
    .join('');

  const terrainLabel = TERRAIN_LABELS[t.terrain] ?? t.terrain;
  const tags = [
    terrainLabel,
    t.fortress ? `${TERRAIN_LABELS.fortress} (Citadel Raid)` : '',
    t.railway ? `${TERRAIN_LABELS.railway} (Caravan Raid)` : '',
  ]
    .filter(Boolean)
    .join(', ');

  let recruit = '';
  if (humanMain(st) && s.owner === st.current) {
    const p = st.players[st.current];
    recruit =
      '<div class="muted" style="margin-top:8px">Recruit here</div>' +
      (UNIT_KEYS as UnitKey[])
        .map(k => {
          const c = unitCost(st, k);
          return `<div class="recruit"><span>${UNITS[k].name} <span class="muted">${c} gold</span></span>
        <button class="btn small" data-act="recruit" data-unit="${k}" data-n="1" ${p.gold >= c ? '' : 'disabled'}>+1</button>
        <button class="btn small" data-act="recruit" data-unit="${k}" data-n="5" ${p.gold >= c * 5 ? '' : 'disabled'}>+5</button></div>`;
        })
        .join('');
  }

  box.innerHTML = `
    <h3>${esc(t.name)}</h3>
    <div class="muted">${esc(regionLabel)} \u2022 ${esc(tags)} \u2022 income ${t.income}</div>
    <div class="muted" style="margin:4px 0 6px">Held by <b>${esc(owner)}</b></div>
    ${rows}${recruit}`;
}

function renderLog(st: GameState): void {
  const el = qs('#log');
  el.innerHTML = st.log
    .slice(-40)
    .map(l => `<div class="${l.startsWith('Event') ? 'ev' : ''}">${esc(l)}</div>`)
    .join('');
  el.scrollTop = el.scrollHeight;
}

function renderHint(st: GameState): void {
  let h = '';
  if (st.phase === 'main') {
    if (isAi(st, st.current)) {
      h = `${st.players[st.current].name} (computer) is thinking\u2026`;
    } else if (!ui.selected) {
      h = 'Select one of your territories. Gold dots mark territories with troops that can still move.';
    } else {
      const s = st.territories[ui.selected];
      h =
        s?.owner === st.current
          ? 'Click a highlighted neighbour to move (blue) or attack (gold). Units that moved or arrived this turn are locked.'
          : 'Inspecting. Select one of your own territories first.';
    }
  }
  qs('#hint').textContent = h;
}

function renderOverlays(st: GameState): void {
  if (st.phase === 'battle' && st.battle) {
    const b = st.battle;
    const ctrl = controllerOf(st);
    battleView.update(b, {
      ctrl,
      human: !isAi(st, ctrl),
      colors: {
        A: st.players[b.attackerId].color,
        D: b.defenderId >= 0 ? st.players[b.defenderId].color : NEUTRAL_COLOR,
      },
      territoryName: tileMeta(st, b.territory).name,
    });
  } else {
    battleView.hide();
  }
}

function renderAll(): void {
  if (!session) return;
  const st = session.state;
  renderTop(st);
  renderPlayers(st);
  renderTurn(st);
  renderSel(st);
  renderLog(st);
  renderHint(st);
  renderMap();
  renderOverlays(st);
}

// ------------------------------------------------------------------------------------------------
// State changes, AI and flow control
// ------------------------------------------------------------------------------------------------
function onState(st: GameState): void {
  if (st.phase === 'main' && ui.selected && st.territories[ui.selected] === undefined) {
    ui.selected = null;
  }
  renderAll();
  afterState(st);
}

function aiDelay(st: GameState): number {
  if (ui.speed === 'instant') return 0;
  const base = st.phase === 'battle' ? 420 : 240;
  return ui.speed === 'fast' ? Math.round(base / 5) : base;
}

function afterState(st: GameState): void {
  if (ui.aiTimer) clearTimeout(ui.aiTimer);
  if (st.phase === 'gameover') {
    showGameOver(st);
    return;
  }
  const ctrl = controllerOf(st);
  if (isAi(st, ctrl)) {
    ui.aiTimer = setTimeout(runAiStep, aiDelay(st));
    return;
  }
  if (st.phase === 'minigame') {
    void promptMinigame(st);
  }
}

function runAiStep(): void {
  if (!session) return;
  const st = session.state;
  const act = nextAiAction(st) as GameAction | null;
  if (!act) return;

  const r = session.dispatch(act) as DispatchResult;
  if (r.ok) {
    ui.aiFails = 0;
    return;
  }

  console.warn('AI action rejected:', r.error, act);
  if (++ui.aiFails > 4) {
    toast('The AI got stuck. Start a new game.');
    return;
  }

  const by = controllerOf(st);
  const fallback: GameAction =
    st.phase === 'battle'
      ? { type: 'BATTLE_END_TURN', by }
      : st.phase === 'minigame'
        ? { type: 'MINIGAME_SKIP', by }
        : { type: 'END_TURN', by };
  session.dispatch(fallback);
}

async function promptMinigame(st: GameState): Promise<void> {
  const key = st.actionCount;
  if (ui.promptKey === key || ui.miniBusy || !st.pendingMinigame || !st.pending) return;
  ui.promptKey = key;

  const mg = st.pendingMinigame;
  const info = MG_INFO[mg.game];
  const by = mg.player;
  const target = tileMeta(st, st.pending.to).name;

  const m = modal(
    `
    <h2>${info.title}</h2>
    <p>${esc(st.players[by].name)} is attacking <b>${esc(target)}</b>. ${info.blurb}</p>
    <p class="reward">${info.reward}</p>
    <p class="muted">Controls: ${info.controls}</p>
    <div class="btns"><button class="btn primary" data-play>Play</button><button class="btn" data-skip>Skip, no bonus</button></div>`,
    { closable: false }
  );

  qs('[data-skip]', m.el).addEventListener('click', () => {
    m.close();
    doDispatch({ type: 'MINIGAME_SKIP', by });
  });

  const playBtn = qs('[data-play]', m.el);
  playBtn.addEventListener('click', async () => {
    m.close();
    ui.miniBusy = true;
    const { inputs } = await playMinigame({ game: mg.game, seed: mg.seed, color: st.players[by].color });
    ui.miniBusy = false;
    doDispatch({ type: 'MINIGAME_RESULT', by, inputs });
  });
  playBtn.focus();
}

// ------------------------------------------------------------------------------------------------
// Move / attack dialog
// ------------------------------------------------------------------------------------------------
function openMoveDialog(from: string, to: string): void {
  if (!session) return;
  const st = session.state;
  const me = st.current;
  const F = st.territories[from];
  const T = st.territories[to];
  const attack = T.owner !== me;
  const mv = movable(F) as UnitCounts;
  const toMeta = tileMeta(st, to);
  const fromMeta = tileMeta(st, from);

  if (st.modifiers.storm) mv.c = 0;
  const maxSend = total(F.units) - 1;
  if (total(mv) < 1 || maxSend < 1) {
    toast('No troops can move from here: they already moved this turn, or one must stay behind.');
    return;
  }

  const keys = UNIT_KEYS as UnitKey[];
  const vals: UnitCounts = { i: 0, c: 0, a: 0 };
  let room = maxSend;
  for (const k of keys) {
    vals[k] = Math.min(mv[k], room);
    room -= vals[k];
  }

  const rows = keys
    .filter(k => F.units[k] > 0)
    .map(
      k => `
    <div class="sendrow">
      <label for="send-${k}">${UNITS[k].name}</label>
      <input id="send-${k}" type="range" min="0" max="${mv[k]}" value="${vals[k]}" ${mv[k] === 0 ? 'disabled' : ''}>
      <output id="out-${k}">${vals[k]}</output><span class="muted">/ ${mv[k]}</span>
    </div>`
    )
    .join('');

  const notes: string[] = [];
  if (attack) {
    notes.push(`Defenders: <b>${esc(fmtUnits(T.units))}</b> (${esc(toMeta.terrain)})`);
    if (toMeta.railway) notes.push('Railway: optional Rail Dash first.');
    if (toMeta.fortress) notes.push('Fortress: optional Citadel Raid first.');
  }
  if (st.modifiers.storm && F.units.c > 0) {
    notes.push('A storm grounds your cavalry this round.');
  }

  const m = modal(`
    <h2>${attack ? 'Attack' : 'Move to'} ${esc(toMeta.name)}</h2>
    <p class="muted">From ${esc(fromMeta.name)}. One unit must stay behind.</p>
    ${notes.map(n => `<p>${n}</p>`).join('')}
    ${rows}
    <div class="warn-text" id="sendWarn"></div>
    <div class="btns">
      <button class="btn primary" id="sendGo">${attack ? 'Attack' : 'Move'}</button>
      <button class="btn" id="sendAll">Send all</button>
      <button class="btn" id="sendCancel">Cancel</button>
    </div>`);

  const sum = (): number => keys.reduce((n, k) => n + vals[k], 0);
  const sync = (): void => {
    for (const k of keys) {
      const inp = m.el.querySelector<HTMLInputElement>(`#send-${k}`);
      const out = m.el.querySelector<HTMLOutputElement>(`#out-${k}`);
      if (!inp || !out) continue;
      inp.value = String(vals[k]);
      out.textContent = String(vals[k]);
    }
    qs('#sendWarn', m.el).textContent = sum() < 1 ? 'Choose at least one unit.' : '';
    qs<HTMLButtonElement>('#sendGo', m.el).disabled = sum() < 1;
  };

  for (const k of keys) {
    const inp = m.el.querySelector<HTMLInputElement>(`#send-${k}`);
    if (!inp) continue;
    inp.addEventListener('input', () => {
      const others = sum() - vals[k];
      vals[k] = Math.max(0, Math.min(Number(inp.value), maxSend - others));
      sync();
    });
  }

  qs('#sendAll', m.el).addEventListener('click', () => {
    let r = maxSend;
    for (const k of keys) {
      vals[k] = Math.min(mv[k], r);
      r -= vals[k];
    }
    sync();
  });

  qs('#sendCancel', m.el).addEventListener('click', m.close);
  qs('#sendGo', m.el).addEventListener('click', () => {
    m.close();
    const r = doDispatch({ type: attack ? 'ATTACK' : 'MOVE', by: me, from, to, units: { ...vals } });
    if (r.ok && !attack) ui.selected = to;
  });

  sync();
}

// ------------------------------------------------------------------------------------------------
// Side panel & Global Listeners
// ------------------------------------------------------------------------------------------------
qs('#side').addEventListener('click', e => {
  const target = e.target as HTMLElement | null;
  const b = target?.closest<HTMLElement>('[data-act]');
  if (!b || !session) return;

  const st = session.state;
  if (b.dataset.act === 'end') {
    if (humanMain(st)) doDispatch({ type: 'END_TURN', by: st.current });
  } else if (b.dataset.act === 'recruit' && ui.selected && humanMain(st)) {
    const unit = b.dataset.unit as UnitKey;
    doDispatch({
      type: 'RECRUIT',
      by: st.current,
      territory: ui.selected,
      unit,
      count: Number(b.dataset.n),
    });
  }
});

window.addEventListener('keydown', e => {
  if (document.querySelector('.modal-back')) return;

  if (e.code === 'Escape' && session) {
    ui.selected = null;
    renderAll();
  } else if ((e.key === 'r' || e.key === 'R') && map.placingTile) {
    pendingRot = (pendingRot + 1) % 6;
    map.pendingRot = pendingRot;
    renderMap();
  }
});

qs('#aiSpeed').addEventListener('change', e => {
  ui.speed = (e.currentTarget as HTMLSelectElement).value as AiSpeed;
  if (session) afterState(session.state);
});

qs('#btnNew').addEventListener('click', () => showSetup());
qs('#btnHelp').addEventListener('click', () => showHelp());

// ------------------------------------------------------------------------------------------------
// Setup, help, game over
// ------------------------------------------------------------------------------------------------
function startGame(opts: GameSetupOptions): void {
  if (ui.aiTimer) clearTimeout(ui.aiTimer);
  ui.selected = null;
  ui.promptKey = null;
  ui.over = false;
  ui.aiFails = 0;

  session = new LocalSession<GameState, GameAction>(createGame(opts));
  session.subscribe(onState);
  onState(session.state);
}

function showSetup(): void {
  let count = 3;
  let battleMode: BattleMode = 'manual';
  let mapMode: MapMode = 'classic';
  const names = Array.from({ length: 6 }, (_, i) => `Player ${i + 1}`);
  const ai = [false, true, true, true, true, true];

  const m = modal('<div id="setupBody"></div>', { closable: Boolean(session) });
  const body = qs('#setupBody', m.el);

  const draw = () => {
    body.innerHTML = `
      <h2>New game</h2>
      <p class="muted">Conquer the continent. Hot-seat players share this screen; computer players fill empty seats.</p>
      <div class="field"><label for="pcount">Players</label>
        <select id="pcount">${[2, 3, 4, 5, 6].map(n => `<option ${n === count ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field">
        <label for="bmode">Battles</label>
        <select id="bmode">
          <option value="manual" ${battleMode === 'manual' ? 'selected' : ''}>Play them out on the tactical grid</option>
          <option value="auto" ${battleMode === 'auto' ? 'selected' : ''}>Auto-resolve every battle</option>
        </select>
      </div>
      <div class="field"><label for="mmode">Map layout</label>
       <select id="mmode">
         <option value="classic" ${mapMode === 'classic' ? 'selected' : ''}>Classic (24 territories)</option>
        <option value="hex" ${mapMode === 'hex' ? 'selected' : ''}>Hex Frontier (generated + expandable)</option>
      </select>
     </div>
      ${Array.from(
        { length: count },
        (_, i) => `
        <div class="setup-row">
          <span class="swatch" style="background:${PLAYER_COLORS[i].hex}"></span>
          <input data-name="${i}" value="${esc(names[i])}" maxlength="16" aria-label="Name of player ${i + 1}">
          <select data-ai="${i}" aria-label="Type of player ${i + 1}"><option value="0" ${ai[i] ? '' : 'selected'}>Human</option><option value="1" ${ai[i] ? 'selected' : ''}>Computer</option></select>
        </div>`
      ).join('')}
      <div class="btns"><button class="btn primary" id="startBtn">Start war</button>${session ? '<button class="btn" id="cancelBtn">Cancel</button>' : ''}</div>`;

    qs('#pcount', body).addEventListener('change', e => {
      count = Number((e.currentTarget as HTMLSelectElement).value);
      draw();
    });
    qs('#bmode', body).addEventListener('change', e => {
      battleMode = (e.currentTarget as HTMLSelectElement).value as BattleMode;
    });
    qs('#mmode', body).addEventListener('change', e => {
      mapMode = (e.currentTarget as HTMLSelectElement).value as MapMode;
    });

    body.querySelectorAll<HTMLInputElement>('[data-name]').forEach(el =>
      el.addEventListener('input', () => {
        names[Number(el.dataset.name)] = el.value;
      })
    );
    body.querySelectorAll<HTMLSelectElement>('[data-ai]').forEach(el =>
      el.addEventListener('change', () => {
        ai[Number(el.dataset.ai)] = el.value === '1';
      })
    );

    body.querySelector('#cancelBtn')?.addEventListener('click', m.close);
    qs('#startBtn', body).addEventListener('click', () => {
      m.close();
      pendingRot = 0;
      map.pendingRot = 0;
      startGame({
        battleMode,
        mapMode,
        players: Array.from({ length: count }, (_, i) => ({
          name: names[i].trim() || `Player ${i + 1}`,
          ai: ai[i],
        })),
      });
    });
  };
  draw();
}

function showHelp(): void {
  const m = modal(`
    <h2>How to play</h2>
    <p><b>Goal:</b> hold 60% of the territories (15 of 24) or be the last banner standing.</p>
    <ul>
      <li><b>Your turn:</b> you collect gold, then recruit and move in any order, then end your turn. Gold dots on the map mark territories with troops that can still move.</li>
      <li><b>Attack:</b> select your territory, then click a neighbour. Troops that moved or arrived this turn are locked, and one unit must stay behind.</li>
      <li><b>Battles:</b> each unit type is one stack on an 8\u00d76 grid. Infantry beat artillery, artillery beat cavalry, cavalry beat infantry. Forests protect, hills help attackers, fortresses protect defenders. Retreat or auto-resolve any time. If you chose <i>Auto-resolve every battle</i> when starting the game, the engine plays them for you.</li>
      <li><b>Fortress:</b> attack one and you may play <i>Citadel Raid</i>. A perfect run captures it at once.</li>
      <li><b>Railway:</b> attack one and you may play <i>Rail Dash</i> to seize gold from the supply train.</li>
      <li><b>Regions:</b> own all four territories of a region for +2 gold per turn.</li>
      <li><b>Events:</b> each new round may bring raiders, harvests, droughts, deserters, a merchant, a storm or volunteers.</li>
    </ul>
    <div class="btns"><button class="btn primary" data-close>Got it</button></div>`);

  qs('[data-close]', m.el).addEventListener('click', m.close);
}

function showGameOver(st: GameState): void {
  if (ui.over) return;
  ui.over = true;

  const w = st.players[st.winner];
  const rows = st.players
    .map(p => {
      const land = Object.values(st.territories).filter(t => t.owner === p.id).length;
      return `<tr><td><span class="swatch" style="background:${p.color}"></span>${esc(p.name)}</td><td>${land} land</td><td>${p.alive ? '' : 'eliminated'}</td></tr>`;
    })
    .join('');

  const m = modal(`
    <h2>${esc(w.name)} wins!</h2>
    <p>The war ends in round ${st.round}.</p>
    <table class="final">${rows}</table>
    <div class="btns"><button class="btn primary" data-new>New game</button><button class="btn" data-close>Admire the map</button></div>`);

  qs('[data-new]', m.el).addEventListener('click', () => {
    m.close();
    showSetup();
  });
  qs('[data-close]', m.el).addEventListener('click', m.close);
}

showSetup();
