import { createGame, controllerOf, total, movable, fmtUnits, unitCost, computeIncome, neighborsOf as sharedNeighbors } from '../shared/rules.js';
import { nextAiAction } from '../shared/ai.js';
import { LocalSession } from './session.js';
import { MapView } from './mapView.js';
import { BattleView } from './battleView.js';
import { describePhaseAction, activeSetupStep } from '../shared/engine/flowCursor.js';
import { playMinigame } from './minigameView.js';
import { mountOverlays } from './overlays.js';
import { createSpriteStore, DEFAULT_SPRITE_MANIFEST } from './sprites.js';
import { createAudio } from './audio.js';
import { createHome } from './home.js';
import { initPwa } from './pwa.js';
import { unitDetails, unitSummary } from './unitInfo.js';
import { projectPending } from '../shared/rules/actions.js';

import { rulesFor, listPacks, loadPack } from '../shared/packs/index.js';
import { withPackSpinner } from './packSpinner.js';
let activePack = rulesFor();
let UNITS = activePack.units;
let UNIT_KEYS = activePack.unitKeys;
let PLAYER_COLORS = activePack.colors;
let TERRITORIES = activePack.territories;
let REGION_BY_ID = Object.fromEntries(activePack.regions.map(r => [r.id, r]));
let TERRAIN_LABELS = activePack.config.terrainLabels || {};
let NEUTRAL_COLOR = activePack.config.neutralColor;
export const sprites = createSpriteStore({ ...DEFAULT_SPRITE_MANIFEST, ...(rulesFor().sprites || {}) });
let spritePackId = null;
export const audio = createAudio();
audio.bindUnlockListeners(window);
sprites.preload();

const tileMeta = (st, id) => {
  const t = st?.territories?.[id];
  if (t && (t.name || t.terrain || t.q != null)) {
    const R = rulesFor(st);
    const tb = R.tb?.[id] ?? {};
    const hexDefs = R.hexagones || R.data?.hexagones || {};
    const hexDef = hexDefs[t.fortress ? 'fortress' : t.railway ? 'railway' : t.terrain] ?? {};
    const merged = { ...tb, ...t, id };
    if (!merged.name) merged.name = tb.name ?? hexDef.name ?? id;
    if (merged.income == null) merged.income = tb.income ?? hexDef.income ?? 1;
    if (!merged.sprite) merged.sprite = tb.sprite ?? hexDef.sprite ?? 'hexTile';
    if (!merged.hexSprite) merged.hexSprite = tb.hexSprite ?? hexDef.sprite ?? 'hexTile';
    return merged;
  }
  return rulesFor(st).tb[id];
};
const neighborsOf = (st, id) => sharedNeighbors(st, id);
let pendingRot = 0;

audio.bindUnlockListeners(window);
sprites.preload();

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MG_INFO = {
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

mountOverlays();

const ui = {
  selected: null, hover: null, aiTimer: null, aiFails: 0,
  promptKey: null, miniBusy: false, over: false, speed: 'normal',
  setupRotation: 0,
  setupChoice: null,
};
let session = null;
let online = null;      // { seat, isHost, leave } while playing over the network
let unsubscribe = null;

// ------------------------------------------------------------------------------------------------
// Small UI helpers
// ------------------------------------------------------------------------------------------------
function modal(html, { cls = '', closable = true } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  $('#modalRoot').appendChild(back);
  const close = () => back.remove();
  if (closable) back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  return { el: back.firstElementChild, close };
}

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3600);
}

function doDispatch(action) {
  if (!session) return { ok: false, error: 'No game.' };
  const r = session.dispatch(action);
  if (!r.ok) toast(r.error);
  return r;
}

const isAi = (st, id) => id === -1 || (id !== null && st.players[id].ai);
const isMine = (st, id) => !isAi(st, id) && (!online || id === online.seat);
const humanSeat = st => {
  if (!st || st.phase !== 'main') return st?.current;
  if (st.cursor?.section === 'mapTurn') {
    const phase = rulesFor(st).flow.mapTurn.phases[st.cursor.phaseIndex];
    if (phase?.cadence === 'simultaneous') {
      let mySeat = online?.seat;
      if (mySeat == null) {
        const seats = (st.cursor.seats || []).filter(id => !st.cursor.readySeats?.includes(id));
        mySeat = seats.find(id => !isAi(st, id));
      }
      return mySeat != null ? mySeat : st.current;
    }
  }
  return st.current;
};
const humanMain = st => {
  if (!st || st.phase !== 'main') return false;
  if (st.cursor?.section === 'mapTurn') {
    const phase = rulesFor(st).flow.mapTurn.phases[st.cursor.phaseIndex];
    if (phase?.cadence === 'simultaneous') {
      const mySeat = humanSeat(st);
      return mySeat != null && !st.cursor.readySeats?.includes(mySeat) && isMine(st, mySeat);
    }
  }
  return isMine(st, st.current);
};

// ------------------------------------------------------------------------------------------------
// Views
// ------------------------------------------------------------------------------------------------
const map = new MapView(
  $('#map'),
  {
    onClick: (id, slot, action) => onMapClick(id, slot, action),
    onHover: (id, ev, slot, action) => onMapHover(id, ev, slot, action),
    onLeave: () => {
      ui.hover = null;
      map.hoverSlot = null;
      $('#tooltip').hidden = true;
      renderMap();
    },
  },
  sprites
);
const battleView = new BattleView($('#battleOverlay'), { dispatch: doDispatch }, sprites);

$('#zoomIn').addEventListener('click', () => map.camera.zoomIn());
$('#zoomOut').addEventListener('click', () => map.camera.zoomOut());
$('#zoomReset').addEventListener('click', () => map.fitToMap());
const refitMapForFullscreen = () => {
  if (document.fullscreenElement || document.webkitFullscreenElement) map.fitToMap(session?.state);
};
document.addEventListener('fullscreenchange', refitMapForFullscreen);
document.addEventListener('webkitfullscreenchange', refitMapForFullscreen);
$('#mapFullscreen').addEventListener('click', () => $('#btnFullscreen')?.click());
$('#rotateTile').addEventListener('click', () => {
  if (!map.pendingSlot || !map.placingTile) return;
  pendingRot = (pendingRot + 1) % 6;
  map.pendingRot = pendingRot;
  renderMap();
});
$('#cancelTile').addEventListener('click', () => {
  map.pendingSlot = null;
  map.hoverSlot = null;
  pendingRot = 0;
  renderMap();
});
$('#placeTile').addEventListener('click', () => {
  const st = session?.state, slot = map.pendingSlot;
  if (!slot || !humanMain(st) || !map.placingTile) return;
  const r = doDispatch({ type: 'PLACE_TILE', by: st.current, q: slot.q, r: slot.r, rot: pendingRot });
  if (r.ok) {
    pendingRot = 0;
    map.pendingSlot = null;
    map.hoverSlot = null;
    renderMap();
  }
});

const setSideExpanded = expanded => {
  const side = $('#side');
  side.classList.toggle('expanded', expanded);
  side.classList.remove('dragging');
  side.style.transform = '';
  $('#sideToggle').setAttribute('aria-expanded', String(expanded));
  $('#sideToggle').textContent = 'Game details';
};

$('#sideToggle').addEventListener('click', () => {
  setSideExpanded(!$('#side').classList.contains('expanded'));
});
$('#sideClose').addEventListener('click', () => setSideExpanded(false));

// Allow sliding the mobile details panel vertically in portrait and
// horizontally in landscape.
(() => {
  const side = $('#side');
  const header = side.querySelector('.side-header');
  if (!header) return;
  let startY = null;
  let startX = null;
  let deltaY = 0;
  let deltaX = 0;
  let didDrag = false;
  let startExpanded = false;
  let activePointerId = null;

  header.addEventListener('pointerdown', e => {
    if (e.target.closest('#sideClose')) return;
    startY = e.clientY;
    startX = e.clientX;
    deltaY = 0;
    deltaX = 0;
    didDrag = false;
    startExpanded = side.classList.contains('expanded');
    activePointerId = e.pointerId;
  });

  header.addEventListener('pointermove', e => {
    if (startY === null || e.pointerId !== activePointerId) return;
    deltaY = e.clientY - startY;
    deltaX = e.clientX - startX;
    const horizontal = window.matchMedia('(orientation: landscape) and (max-width: 980px)').matches;
    const delta = horizontal ? deltaX : deltaY;
    if (!didDrag && Math.abs(delta) > 8) {
      didDrag = true;
      side.classList.add('dragging');
      header.setPointerCapture?.(e.pointerId);
    }
    if (!didDrag) return;
    if (horizontal && startExpanded) {
      side.style.transform = `translateX(${Math.max(0, deltaX)}px)`;
    } else if (horizontal) {
      side.style.transform = `translateX(${Math.min(0, deltaX)}px)`;
    } else if (startExpanded) {
      side.style.transform = `translateY(${Math.max(0, deltaY)}px)`;
    } else {
      side.style.transform = `translateY(${Math.min(0, deltaY)}px)`;
    }
  });

  const finishDrag = e => {
    if (startY === null || (e && e.pointerId !== activePointerId)) return;
    const moved = deltaY;
    const movedX = deltaX;
    const wasDrag = didDrag;
    const wasExpanded = startExpanded;
    startY = null;
    startX = null;
    deltaY = 0;
    deltaX = 0;
    activePointerId = null;
    side.classList.remove('dragging');
    side.style.transform = '';
    if (wasDrag) {
      const horizontal = window.matchMedia('(orientation: landscape) and (max-width: 980px)').matches;
      if (horizontal && wasExpanded && movedX > 40) setSideExpanded(false);
      else if (horizontal && !wasExpanded && movedX < -36) setSideExpanded(true);
      else if (!horizontal && wasExpanded && moved > 40) setSideExpanded(false);
      else if (!horizontal && !wasExpanded && moved < -36) setSideExpanded(true);
      // Reset flag on the next tick so it only suppresses the trailing click from this drag.
      setTimeout(() => { didDrag = false; }, 0);
    }
  };

  header.addEventListener('pointerup', finishDrag);
  header.addEventListener('pointercancel', finishDrag);
  header.addEventListener('click', e => {
    if (didDrag) {
      e.preventDefault();
      e.stopPropagation();
      didDrag = false;
    }
  }, true);
})();

function getNeighborActions(st, fromId, toId) {
  const from = st.territories[fromId];
  const to = st.territories[toId];
  const actions = [];

  if (to.owner === st.current) {
    actions.push({ id: 'MOVE', label: 'Move', icon: '➜', color: '#5ec27e', from: fromId, to: toId });
  } else {
    actions.push({ id: 'ATTACK', label: 'Attack', icon: '⚔', color: '#e05246', from: fromId, to: toId });
  }

  // Future actions plug in here without changing MapView:
  // if (to.fortress && to.owner !== st.current) {
  //   actions.push({ id: 'RAID', label: 'Raid', icon: '⚑', color: '#f4c658', from: fromId, to: toId });
  // }

  return actions;
}

function mapUi() {
  const st = session.state;
  const o = {
    selected: ui.selected,
    hover: ui.hover,
    neighborActions: new Map(),
    showMovable: humanMain(st),
  };

  if (humanMain(st) && ui.selected) {
    const s = st.territories[ui.selected];
    if (s.owner === st.current && total(movable(s)) > 0 && total(s.units) > 1) {
      for (const nb of neighborsOf(st, ui.selected)) {
        const list = getNeighborActions(st, ui.selected, nb);
        if (list.length) o.neighborActions.set(nb, list);
      }
    }
  }
  return o;
}

function renderMap() {
  if (!session) return;
  const st = ui.viewState || session.state;
  const setup = st.cursor?.stage === 'setup';
  if (setup) {
    const canAct = isMine(st, st.cursor.activeSeat);
    map.placingTile = false;
    map.hoverSlot = null;
    map.pendingSlot = null;
    map.render(st, { ...mapUi(), setupCanAct: canAct });
    return;
  }
  const canPlaceHex = humanMain(st) && st.settings?.mapMode === 'hex' && !st.tilePlacedThisTurn;
  map.placingTile = Boolean(canPlaceHex);
  map.pendingRot = pendingRot;
  if (!canPlaceHex) { map.hoverSlot = null; map.pendingSlot = null; }
  $('#placementTools').hidden = !canPlaceHex || !map.pendingSlot;
  if (map.pendingSlot) map.hoverSlot = map.pendingSlot;
  map.render(st, mapUi());
}

function onMapHover(id, ev, slot = null, action = null) {
  const tip = $('#tooltip');
  if (session?.state?.cursor?.stage === 'setup') { tip.hidden = true; return; }
  const prevSlot = map.hoverSlot;
  const slotChanged =
    (prevSlot?.q ?? null) !== (slot?.q ?? null) ||
    (prevSlot?.r ?? null) !== (slot?.r ?? null);

  if (id !== ui.hover || slotChanged) {
    ui.hover = id;
    map.hoverSlot = map.pendingSlot ?? slot;
    renderMap();
  }

  if (action && session) {
    const target = tileMeta(session.state, action.to);
    tip.innerHTML = `<b>${esc(action.label)}</b> ${esc(target.name)}`;
    tip.hidden = false;
    tip.style.left = Math.min(window.innerWidth - 250, ev.clientX + 16) + 'px';
    tip.style.top = (ev.clientY + 16) + 'px';
    return;
  }

  if (!id || !session) { tip.hidden = true; return; }

  const st = session.state;
  const t = tileMeta(st, id);
  const s = st.territories[id];
  const owner = (s.owner != null && s.owner >= 0) ? (st.players[s.owner]?.name ?? 'Neutral') : 'Neutral';
  const labels = rulesFor(st).config.terrainLabels || {};
  const terrainName = labels[t.terrain] ?? t.terrain;
  const fortLabel = t.fortress ? `, ${labels.fortress || 'fortress'}` : '';
  const roadLabel = t.railway ? `, ${labels.railway || 'railway'}` : '';

  tip.innerHTML = `<b>${esc(t.name)}</b><br>${esc(owner)} \u2022 ${esc(fmtUnits(s.units, rulesFor(st)))}<br><span class="muted">${esc(terrainName)}, income ${t.income}${fortLabel}${roadLabel}</span>`;
  tip.hidden = false;
  tip.style.left = Math.min(window.innerWidth - 250, ev.clientX + 16) + 'px';
  tip.style.top = (ev.clientY + 16) + 'px';
}


function onMapClick(id, slot = null, action = null) {
  const st = session && session.state;
  if (st?.cursor?.stage === 'setup') {
    const canAct = isMine(st, st.cursor.activeSeat);
    if (!canAct) return;
    const step = activeSetupStep(st, rulesFor(st).flow);
    if (step?.id === 'build_map' && slot) {
      const pool = st.setupPool || {};
      let terr = (ui.setupChoice && (pool[ui.setupChoice] || 0) > 0) ? ui.setupChoice : null;
      if (!terr) terr = Object.keys(pool).find(t => (pool[t] || 0) > 0);
      const r = doDispatch({ type: 'PLACE_HEX', by: st.cursor.activeSeat, q: slot.q, r: slot.r, terrain: terr, rotation: ui.setupRotation });
      if (r.ok) { ui.setupRotation = 0; }
      return;
    }
    if (step?.id === 'place_units' && id) {
      const terr = st.territories[id];
      const unownedExists = Object.values(st.territories).some(t => t.owner == null || t.owner < 0);
      const legal = unownedExists ? (terr.owner == null || terr.owner < 0) : (terr.owner === st.cursor.activeSeat);
      if (!legal) return;
      const pool = st.setupUnits?.[st.cursor.activeSeat] || {};
      let unitType = ui.setupChoice;
      if (!(unitType in pool) || (pool[unitType] || 0) <= 0) {
        unitType = Object.keys(pool).find(k => (pool[k] || 0) > 0);
      }
      const r = doDispatch({ type: 'PLACE_INITIAL_UNIT', by: st.cursor.activeSeat, territoryId: id, unitType, count: 1 });
      return;
    }
    return;
  }
  if (!humanMain(st)) {
    if (online) { ui.selected = id; renderAll(); } // inspect while others play
    return;
  }
  if (action) {
    const info = describePhaseAction(rulesFor(st).data?.flow?.mapTurn, st.cursor, (action.id || action.type) === 'ATTACK' ? 'ATTACK' : 'MOVE');
    if (!info.allowed) return;
    openMoveDialog(action.from, action.to, action);
    return;
  }
  if (!id) {
    if (slot && map.placingTile) {
      if (window.matchMedia('(hover: none)').matches) {
        map.pendingSlot = slot;
        map.hoverSlot = slot;
        renderMap();
        return;
      }
      const r = doDispatch({ type: 'PLACE_TILE', by: st.current, q: slot.q, r: slot.r, rot: pendingRot });
      if (r.ok) {
        pendingRot = 0;
        map.pendingRot = 0;
        map.pendingSlot = null;
        map.hoverSlot = null;
      }
      return;
    }
    ui.selected = null;
    renderAll();
    return;
  }
  map.pendingSlot = null;
  ui.selected = id;
  renderAll();
}

function renderTop(st) {
  const ev = $('#eventBanner');
  if (st.event) { ev.hidden = false; ev.innerHTML = `<b>${esc(st.event.title)}.</b> ${esc(st.event.text)}`; }
  else ev.hidden = true;
}

function renderPlayers(st) {
  const stats = st.players.map(() => ({ land: 0, troops: 0 }));
  for (const [, t] of Object.entries(st.territories)) {
    if (t.owner != null && t.owner >= 0) { stats[t.owner].land++; stats[t.owner].troops += total(t.units); }
  }
  $('#players').innerHTML = st.players.map(p => `
    <div class="pcard ${p.id === st.current && st.phase !== 'gameover' ? 'cur' : ''} ${p.alive ? '' : 'dead'}">
      <span class="swatch" style="background:${p.color}"></span>
      <div class="pname">${esc(p.name)}${p.ai ? '<em>AI</em>' : ''}${online && p.id === online.seat ? '<em>You</em>' : ''}</div>
      <div class="pstats">${stats[p.id].land} land \u2022 ${stats[p.id].troops} troops \u2022 ${p.gold} gold</div>
    </div>`).join('');
}

function renderTurn(st) {
  if (st.cursor?.stage === 'setup') {
    const step = activeSetupStep(st, rulesFor(st).flow);
    $('#sidePhase').textContent = `Setup: ${step?.label || step?.id || st.cursor.stepIndex + 1}`;
    const placed = Object.keys(st.territories).length;
    const poolTotal = step?.id === 'build_map' ? Object.values(st.setupPool || {}).reduce((a, b) => a + b, 0) : 0;
    const totalHexes = step?.id === 'build_map' ? Object.values(st.setupPool || {}).reduce((a, b) => a + b, 0) + placed : placed;
    const remaining = step?.id === 'place_units' ? Object.values(st.setupUnits?.[st.cursor.activeSeat] || {}).reduce((a, b) => a + b, 0) : 0;
    const progress = step?.id === 'build_map' ? `${placed} / ${totalHexes} hexes placed` : `${remaining} units remaining`;
    const pool = step?.id === 'build_map' ? (st.setupPool || {}) : (st.setupUnits?.[st.cursor.activeSeat] || {});
    const keys = Object.keys(pool);
    if (ui.setupChoice === null || !(ui.setupChoice in pool) || (pool[ui.setupChoice] || 0) <= 0) {
      ui.setupChoice = keys.find(k => (pool[k] || 0) > 0) || keys[0];
    }
    const canAct = isMine(st, st.cursor.activeSeat);
    let tray = '<div id="setupTray">';
    for (const [k, v] of Object.entries(pool)) {
      const name = step?.id === 'build_map' ? (TERRAIN_LABELS[k] || k) : (rulesFor(st).units?.[k]?.name || k);
      const selected = ui.setupChoice === k;
      const style = selected ? ' style="outline:2px solid var(--brass);font-weight:700;"' : '';
      tray += `<button class="tray-item${selected ? ' active' : ''}" data-tray="${esc(k)}" ${(v || 0) <= 0 || !canAct ? 'disabled' : ''}${style}>${esc(name)} ${v || 0}</button>`;
    }
    if (step?.id === 'build_map') {
      tray += `<button id="rotateBtn" ${!canAct ? 'disabled' : ''}>Rotate ${ui.setupRotation * 60} deg</button>`;
    }
    tray += '</div>';
    $('#turnBox').innerHTML = `<div class="turn-title">Setup: ${esc(step?.id || '')}</div><div class="sub">Seat ${st.cursor.activeSeat} • ${esc(progress)}</div>` + tray;
    const rb = document.getElementById('rotateBtn');
    if (rb) rb.onclick = () => { ui.setupRotation = (ui.setupRotation + 1) % 6; renderMap(); };
    document.querySelectorAll('#setupTray .tray-item').forEach(btn => {
      btn.onclick = () => { ui.setupChoice = btn.dataset.tray; renderAll(); };
    });
    return;
  }
  const p = st.players[st.current];
  const chips = [];
  if (st.settings.battleMode === 'auto') chips.push('<span class="chip">Battles auto-resolved</span>');
  if (st.modifiers.storm) chips.push('<span class="chip warn">Storm: no cavalry</span>');
  if (st.modifiers.discount) chips.push(`<span class="chip warn">Merchant: recruits \u2212${st.modifiers.discount}</span>`);
  for (const [rid, d] of Object.entries(st.modifiers.incomeDelta)) {
    if (d) chips.push(`<span class="chip warn">${esc(rulesFor(st).regions.find(r => r.id === rid)?.name ?? rid)} income ${d > 0 ? '+' : '\u2212'}${Math.abs(d)}</span>`);
  }
  const mine = humanMain(st);
  const inc = computeIncome(st, p.id).total;
  const selected = ui.selected && st.territories[ui.selected] ? st.territories[ui.selected] : null;
  const selectedName = selected
    ? `${tileMeta(st, ui.selected).name} \u2022 ${selected.owner >= 0 ? st.players[selected.owner].name : 'Neutral'} \u2022 ${fmtUnits(selected.units, rulesFor(st))}`
    : 'No tile selected';
  const flowPhase = st.cursor?.section === 'mapTurn' ? rulesFor(st).flow.mapTurn.phases[st.cursor.phaseIndex] : null;
  const phaseName = flowPhase?.label || flowPhase?.id || (st.phase === 'gameover' ? 'Game over' : st.phase);
  $('#sidePhase').textContent = phaseName;
  const flowBudget = flowPhase
    ? (flowPhase.actionBudget === 'all' || flowPhase.actionBudget == null ? 'Unlimited' : `${Math.max(0, flowPhase.actionBudget - st.cursor.actionsUsed)} / ${flowPhase.actionBudget}`)
    : null;
  const waiting = flowPhase?.cadence === 'simultaneous'
    ? st.cursor.seats.filter(id => st.cursor.alive[id] !== false && st.cursor.readySeats.includes(id)).map(id => st.players[id].name)
    : [];
  const flowSection = rulesFor(st).data?.flow?.mapTurn;
  const ab = flowPhase && (flowPhase.actionBudget === 'all' || flowPhase.actionBudget == null) ? null : flowPhase?.actionBudget;
  const localViewerSeat = online ? online.seat : (st.cursor?.stage === 'setup' ? null : humanSeat(st));
  const simReady = flowPhase?.cadence === 'simultaneous' && localViewerSeat != null && (st.cursor?.readySeats || []).includes(localViewerSeat);
  const actionButtons = (st.cursor?.stage === 'main') ? ['RECRUIT','BUILD','TRADE_BANK','MOVE','ATTACK'].map(type => {
    const info = describePhaseAction(flowSection, st.cursor, type);
    if (!info.allowed && info.unlockLabel === null) return '';
    const budgetDisabled = Number.isInteger(ab) && (st.cursor?.actionsUsed || 0) >= ab;
    const disabled = !info.allowed || budgetDisabled || simReady;
    const style = (!info.allowed && info.unlockLabel) ? 'opacity:0.45;cursor:not-allowed;' : '';
    const title = info.unlockLabel ? info.unlockLabel : '';
    const caption = (!info.allowed && info.unlockLabel) ? `<div class="muted" style="font-size:10px;">${esc(info.unlockLabel)}</div>` : '';
    return `<button class="btn small" data-act="${type.toLowerCase()}" ${disabled ? 'disabled' : ''} style="${style}" title="${esc(title)}">${type}${caption}</button>`;
  }).join('') : '';
  $('#turnBox').innerHTML = `
    <div class="turn-title"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}\u2019s turn <span class="muted">(${esc(rulesFor(st).name)})</span></div>
    <div class="sub">Round ${st.round} of ${st.settings.maxRounds} \u2022 ${p.gold} gold \u2022 income ${inc}/turn \u2022 win at ${Math.ceil(rulesFor(st).territories.length * st.settings.winPct)} territories</div>
    ${flowPhase ? `<div class="sub"><b>${esc(flowPhase.label || flowPhase.id)}</b> • ${esc(flowBudget)} actions${waiting.length ? `<br>Ready: ${esc(waiting.join(', '))}` : ''}</div>` : ''}
    <div class="selected-summary">${esc(selectedName)}</div>
    <div class="chips">${chips.join('')}</div>
    <div class="action-buttons" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0;">${actionButtons}</div>
    <button class="btn primary" data-act="end" ${mine && !simReady ? '' : 'disabled'}>${simReady ? 'Waiting for others…' : (flowPhase ? 'End phase' : 'End turn')}</button>`;
}

function renderSel(st) {
  const box = $('#selBox');
  if (!ui.selected || !st.territories[ui.selected]) {
    box.innerHTML = '<div class="muted">Click a territory to inspect it. Click one of yours, then a neighbour, to move or attack.</div>';
    return;
  }
  const t = tileMeta(st, ui.selected);
  const s = st.territories[ui.selected];
  const owner = s.owner >= 0 ? st.players[s.owner].name : 'Neutral garrison';
  const R = rulesFor(st);
  const regionById = Object.fromEntries(R.regions.map(r => [r.id, r]));
  const labels = R.config.terrainLabels || {};
  const regionLabel = t.region && regionById[t.region] ? regionById[t.region].name : 'Frontier';
  const rows = UNIT_KEYS.map(k =>
    `<div class="urow"><span title="${esc(unitSummary(R, k))}">${UNITS[k].name}</span><span>${s.units[k]}${s.locked[k] ? ` <span class="muted">(${s.locked[k]} locked)</span>` : ''}</span></div>`
  ).join('');
  const terrainLabel = labels[t.terrain] ?? t.terrain;
  const tags = [
    terrainLabel,
    t.fortress ? `${labels.fortress || 'fortress'} (Citadel Raid)` : '',
    t.railway ? `${labels.railway || 'railway'} (Caravan Raid)` : '',
  ].filter(Boolean).join(', ');
  let recruit = '';
  if (humanMain(st) && s.owner === st.current) {
    const p = st.players[st.current];
    recruit = '<div class="muted" style="margin-top:8px">Recruit here</div>' + UNIT_KEYS.map(k => {
      const c = unitCost(st, k);
      return `<div class="recruit"><span>${UNITS[k].name} <span class="muted">${c} gold</span></span>
        <button class="btn small" data-act="recruit" data-unit="${k}" data-n="1" ${p.gold >= c ? '' : 'disabled'}>+1</button>
        <button class="btn small" data-act="recruit" data-unit="${k}" data-n="5" ${p.gold >= c * 5 ? '' : 'disabled'}>+5</button></div>` + unitDetails(R, k, `r:${k}`);
    }).join('');
  }
  let build = '';
  const Rb = rulesFor(st);
  const bdefs = Rb.buildings || Rb.data?.buildings || {};
  if (humanMain(st) && s.owner === st.current && Object.keys(bdefs).length) {
    const p = st.players[st.current];
    build = '<div class="muted" style="margin-top:8px">Build here</div>' + Object.keys(bdefs).map(bid => {
      const def = bdefs[bid];
      const buildRules = Rb.rules?.buildings;
      const disabled = !!buildRules?.canBuild && !!buildRules.canBuild({
        st, player: p, territory: { ...s, terrain: t.terrain }, buildingId: bid,
        defs: bdefs, slotLimit: buildRules.slotLimit,
      });
      return `<div class="recruit"><span>${def.name} <span class="muted">${Object.entries(def.cost||{}).map(([r,a])=>a+' '+r).join(', ')}</span></span>
        <button class="btn small" data-act="build" data-building="${bid}" ${disabled ? 'disabled' : ''}>Build</button></div>`;
    }).join('');
  }
  box.innerHTML = `
    <h3>${esc(t.name)}</h3>
    <div class="muted">${esc(regionLabel)} \u2022 ${esc(tags)} \u2022 income ${t.income}</div>
    <div class="muted" style="margin:4px 0 6px">Held by <b>${esc(owner)}</b></div>
    ${rows}${recruit}${build}`;
}

function renderLog(st) {
  const el = $('#log');
  el.innerHTML = st.log.slice(-40).map(l => `<div class="${l.startsWith('Event') ? 'ev' : ''}">${esc(l)}</div>`).join('');
  el.scrollTop = el.scrollHeight;
}

function renderHint(st) {
  let h = '';
  if (st.phase === 'main') {
    if (isAi(st, st.current)) h = `${st.players[st.current].name} (computer) is thinking\u2026`;
    else if (!isMine(st, st.current)) h = `Waiting for ${st.players[st.current].name}\u2026`;
    else if (!ui.selected) h = 'Select one of your territories. Gold dots mark territories with troops that can still move.';
    else {
      const s = st.territories[ui.selected];
      h = s.owner === st.current
        ? 'Click a highlighted neighbour to move (blue) or attack (gold). Units that moved or arrived this turn are locked.'
        : 'Inspecting. Select one of your own territories first.';
    }
  }
  $('#hint').textContent = h;
}

function renderOverlays(st) {
  if (st.phase === 'battle') {
    const b = st.battle, ctrl = controllerOf(st);
    battleView.update(b, {
      ctrl, human: isMine(st, ctrl),
      waiting: online && !isAi(st, ctrl) && !isMine(st, ctrl) ? `Waiting for ${st.players[ctrl].name}\u2026` : '',
      noAuto: online && [b.attackerId, b.defenderId].some(id => !isAi(st, id) && id !== online.seat),
      colors: { A: st.players[b.attackerId].color, D: b.defenderId >= 0 ? st.players[b.defenderId].color : NEUTRAL_COLOR },
      territoryName: tileMeta(st, b.territory).name,
    });
  } else if (st.phase === 'battleResult') {
    const b = st.battle, ctrl = controllerOf(st);
    battleView.showResult(b, { ctrl, colors: { A: st.players[b.attackerId].color, D: b.defenderId >= 0 ? st.players[b.defenderId].color : NEUTRAL_COLOR }, territoryName: tileMeta(st, b.territory).name });
  } else battleView.hide();
}

function renderAll() {
  const localViewerSeat = online ? online.seat : (session.state?.cursor?.stage === 'setup' ? null : humanSeat(session.state));
  const st = projectPending(session.state, localViewerSeat);
  ui.viewState = st;
  activePack = rulesFor(st);
  UNITS = activePack.units;
  UNIT_KEYS = activePack.unitKeys;
  PLAYER_COLORS = activePack.colors;
  TERRITORIES = activePack.territories;
  REGION_BY_ID = Object.fromEntries(activePack.regions.map(r => [r.id, r]));
  TERRAIN_LABELS = activePack.config.terrainLabels || {};
  NEUTRAL_COLOR = activePack.config.neutralColor;
  if (spritePackId !== activePack.id) {
    spritePackId = activePack.id;
    sprites.setManifest({ ...DEFAULT_SPRITE_MANIFEST, ...activePack.sprites });
    const overrides = Object.fromEntries(Object.entries(activePack.data.manifest.visuals?.svgs || {}).map(([key, path]) => [
      key,
      /^(?:data:|https?:|\/)/.test(path) || String(path).trim().startsWith('<')
        ? path
        : `src/shared/packs/${activePack.id}/${path}`,
    ]));
    sprites.loadOverrides(overrides);
  }
  renderTop(st); renderPlayers(st); renderTurn(st); renderSel(st); renderLog(st); renderHint(st);
  renderMap(); renderOverlays(st);
}

// ------------------------------------------------------------------------------------------------
// State changes, AI and flow control
// ------------------------------------------------------------------------------------------------
function onState(st, meta) {
  if (meta?.error) toast(meta.error);
  if (meta?.fault) toast('This game is frozen: ' + meta.fault);
  if (!st || meta?.error || meta?.fault) return;
  if (st.phase === 'main' && ui.selected && st.territories[ui.selected] === undefined) ui.selected = null;
  renderAll();
  afterState(st);
}

function aiDelay(st) {
  if (ui.speed === 'instant') return 0;
  const base = st.phase === 'battle' ? 420 : 240;
  return ui.speed === 'fast' ? Math.round(base / 5) : base;
}

function afterState(st) {
  clearTimeout(ui.aiTimer);
  if (st.phase === 'gameover') { showGameOver(st); return; }
  const ctrl = controllerOf(st);
  if (isAi(st, ctrl)) {
    if (!online || online.isHost) ui.aiTimer = setTimeout(runAiStep, aiDelay(st)); // online: the host drives computer players
    return;
  }
  if (st.phase === 'minigame' && isMine(st, ctrl)) promptMinigame(st);
}

function runAiStep() {
  if (!session) return;
  const st = session.state;
  const act = nextAiAction(st);
  if (!act) return;
  const r = session.dispatch(act);
  if (r.ok) { ui.aiFails = 0; return; }
  console.warn('AI action rejected:', r.error, act);
  if (++ui.aiFails > 4) { toast('The AI got stuck. Start a new game.'); return; }
  const by = controllerOf(st);
  const fallback = st.phase === 'battle' ? { type: 'BATTLE_END_TURN', by }
    : st.phase === 'minigame' ? { type: 'MINIGAME_SKIP', by } : { type: 'END_TURN', by };
  session.dispatch(fallback);
}

async function promptMinigame(st) {
  const key = st.actionCount;
  if (ui.promptKey === key || ui.miniBusy) return;
  ui.promptKey = key;
  const mg = st.pendingMinigame, info = MG_INFO[mg.game], by = mg.player;
  const target = tileMeta(st, st.pending.to).name;
  const m = modal(`
    <h2>${info.title}</h2>
    <p>${esc(st.players[by].name)} is attacking <b>${esc(target)}</b>. ${info.blurb}</p>
    <p class="reward">${info.reward}</p>
    <p class="muted">Controls: ${info.controls}</p>
    <div class="btns"><button class="btn primary" data-play>Play</button><button class="btn" data-skip>Skip, no bonus</button></div>`, { closable: false });
  m.el.querySelector('[data-skip]').addEventListener('click', () => { m.close(); doDispatch({ type: 'MINIGAME_SKIP', by }); });
  m.el.querySelector('[data-play]').addEventListener('click', async () => {
    m.close();
    ui.miniBusy = true;
    const playedIn = session;
    const { inputs } = await playMinigame({ game: mg.game, seed: mg.seed, color: st.players[by].color });
    ui.miniBusy = false;
    if (session === playedIn) doDispatch({ type: 'MINIGAME_RESULT', by, inputs });
  });
  m.el.querySelector('[data-play]').focus();
}

// ------------------------------------------------------------------------------------------------
// Move / attack dialog
// ------------------------------------------------------------------------------------------------
function openMoveDialog(from, to, action = null) {
  const st = session.state, me = st.current;
  const F = st.territories[from], T = st.territories[to];
  const attack = T.owner !== me;
  const actionType = action?.id ?? (attack ? 'ATTACK' : 'MOVE');
  const actionLabel = action?.label ?? (attack ? 'Attack' : 'Move');
  const mv = movable(F);
  const toMeta = tileMeta(st, to), fromMeta = tileMeta(st, from);
  if (st.modifiers.storm) for (const k of UNIT_KEYS) if (UNITS[k].traits?.includes('mounted')) mv[k] = 0;
  const maxSend = total(F.units) - 1;
  if (total(mv) < 1 || maxSend < 1) {
    toast('No troops can move from here: they already moved this turn, or one must stay behind.');
    return;
  }
  const vals = Object.fromEntries(UNIT_KEYS.map(k => [k, 0]));
  let room = maxSend;
  for (const k of UNIT_KEYS) { vals[k] = Math.min(mv[k], room); room -= vals[k]; }

  const rows = UNIT_KEYS.filter(k => F.units[k] > 0).map(k => `
    <div class="sendrow">
      <label for="send-${k}">${UNITS[k].name}</label>
      <input id="send-${k}" type="range" min="0" max="${mv[k]}" value="${vals[k]}" ${mv[k] === 0 ? 'disabled' : ''}>
      <div class="stepper"><button class="btn" type="button" data-step="-1" data-unit="${k}" aria-label="Send one fewer ${UNITS[k].name}">−</button><output id="out-${k}">${vals[k]}</output><button class="btn" type="button" data-step="1" data-unit="${k}" aria-label="Send one more ${UNITS[k].name}">+</button></div>
    </div>`).join('');
  const notes = [];
  if (attack) {
    notes.push(`Defenders: <b>${esc(fmtUnits(T.units, rulesFor(st)))}</b> (${esc(toMeta.terrain)})`);
    if (toMeta.railway) notes.push('Railway: optional Rail Dash first.');
    if (toMeta.fortress) notes.push('Fortress: optional Citadel Raid first.');
  }
  if (st.modifiers.storm && UNIT_KEYS.some(k => F.units[k] > 0 && UNITS[k].traits?.includes('mounted'))) notes.push('A storm grounds your cavalry this round.');
  const m = modal(`
    <h2>${esc(actionLabel)}: ${esc(toMeta.name)}</h2>
    <p class="muted">From ${esc(fromMeta.name)}. One unit must stay behind.</p>
    ${notes.map(n => `<p>${n}</p>`).join('')}
    ${rows}
    <div class="warn-text" id="sendWarn"></div>
    <div class="btns">
      <button class="btn primary" id="sendGo">${esc(actionLabel)}</button>
      <button class="btn" id="sendAll">Send all</button>
      <button class="btn" id="sendCancel">Cancel</button>
    </div>`);
  const sum = () => UNIT_KEYS.reduce((n, k) => n + vals[k], 0);
  const sync = () => {
    for (const k of UNIT_KEYS) {
      const inp = m.el.querySelector(`#send-${k}`);
      if (!inp) continue;
      inp.value = vals[k];
      m.el.querySelector(`#out-${k}`).textContent = vals[k];
    }
    m.el.querySelector('#sendWarn').textContent = sum() < 1 ? 'Choose at least one unit.' : '';
    m.el.querySelector('#sendGo').disabled = sum() < 1;
  };
  for (const k of UNIT_KEYS) {
    const inp = m.el.querySelector(`#send-${k}`);
    if (!inp) continue;
    inp.addEventListener('input', () => {
      let v = Number(inp.value);
      const others = sum() - vals[k];
      v = Math.max(0, Math.min(v, maxSend - others));
      vals[k] = v; sync();
    });
  }
  m.el.querySelectorAll('[data-step]').forEach(button => button.addEventListener('click', () => {
    const k = button.dataset.unit;
    const others = sum() - vals[k];
    vals[k] = Math.max(0, Math.min(mv[k], maxSend - others, vals[k] + Number(button.dataset.step)));
    sync();
  }));
  m.el.querySelector('#sendAll').addEventListener('click', () => {
    let r = maxSend;
    for (const k of UNIT_KEYS) { vals[k] = Math.min(mv[k], r); r -= vals[k]; }
    sync();
  });
  m.el.querySelector('#sendCancel').addEventListener('click', m.close);
  m.el.querySelector('#sendGo').addEventListener('click', () => {
    m.close();
    const r = doDispatch({ type: actionType, by: me, from, to, units: { ...vals } });
    if (r.ok && actionType === 'MOVE') ui.selected = to;
  });
  sync();
}

// ------------------------------------------------------------------------------------------------
// Side panel clicks
// ------------------------------------------------------------------------------------------------
$('#side').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || !session) return;
  const st = session.state;
  const act = b.dataset.act;
  if (act === 'recruit' && !b.dataset.unit) { document.querySelector('#selBox')?.scrollIntoView?.({ block: 'nearest' }); return; }
  if (act === 'build' && !b.dataset.building) { document.querySelector('#selBox')?.scrollIntoView?.({ block: 'nearest' }); return; }
  if (act === 'move' || act === 'attack' || act === 'trade_bank') { return; }
  if (act === 'end') {
    if (humanMain(st)) doDispatch({ type: st.cursor ? 'END_PHASE' : 'END_TURN', by: humanSeat(st) });
  } else if (b.dataset.act === 'recruit' && ui.selected && humanMain(st)) {
    doDispatch({ type: 'RECRUIT', by: st.current, territory: ui.selected, unit: b.dataset.unit, count: Number(b.dataset.n) });
  } else if (b.dataset.act === 'build' && ui.selected && humanMain(st)) {
    doDispatch({ type: 'BUILD', by: st.current, territory: ui.selected, building: b.dataset.building });
  }
});
window.addEventListener('keydown', e => {
  if (e.code === 'Escape' && session && !document.querySelector('.modal-back')) {
    ui.selected = null;
    renderAll();
  } else if ((e.key === 'r' || e.key === 'R') && session?.state?.cursor?.stage === 'setup' && activeSetupStep(session.state, rulesFor(session.state).flow)?.id === 'build_map' && !document.querySelector('input:focus,textarea:focus')) {
    ui.setupRotation = (ui.setupRotation + 1) % 6;
    renderMap();
  } else if ((e.key === 'r' || e.key === 'R') && map.placingTile && !document.querySelector('.modal-back')) {
    pendingRot = (pendingRot + 1) % 6;
    map.pendingRot = pendingRot;
    renderMap();
  }
});
$('#aiSpeed').addEventListener('change', e => {
  ui.speed = e.target.value;
  if (session) afterState(session.state);
});
$('#btnNew').addEventListener('click', () => showSetup());
$('#btnHome').addEventListener('click', goHome);
$('#btnHelp').addEventListener('click', () => showHelp());

// ------------------------------------------------------------------------------------------------
// Setup, help, game over
// ------------------------------------------------------------------------------------------------
function leaveGame() {
  clearTimeout(ui.aiTimer);
  unsubscribe?.();
  online?.leave();
  session = null; online = null; unsubscribe = null;
  ui.selected = null; ui.promptKey = null; ui.over = false; ui.aiFails = 0;
  $('#modalRoot').innerHTML = '';
  battleView.hide();
  $('#btnNew').hidden = false;
}

function startSession(next, net = null) {
  leaveGame();
  session = next; online = net;
  $('#btnNew').hidden = !!net;
  unsubscribe = session.subscribe(onState);
  onState(session.state);
  map.fitToMap(session.state);
}

const startGame = async opts => { await loadPack(opts?.pack); startSession(new LocalSession(createGame(opts))); };

initPwa();

const setTopMenuOpen = open => {
  const bar = $('#topbar');
  const toggle = $('#topMenuToggle');
  if (!bar || !toggle) return;
  bar.classList.toggle('menu-open', open);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.textContent = open ? '×' : '☰';
};
$('#topMenuToggle')?.addEventListener('click', e => {
  e.stopPropagation();
  setTopMenuOpen(!$('#topbar').classList.contains('menu-open'));
});
$('#topActions')?.addEventListener('click', e => {
  if (e.target.closest('button')) setTopMenuOpen(false);
});
document.addEventListener('pointerdown', e => {
  if ($('#topbar')?.classList.contains('menu-open') && !e.target.closest?.('#topbar')) {
    setTopMenuOpen(false);
  }
});

const home = createHome({
  onLocal: () => showSetup(),
  onOnlineGame: (next, net) => startSession(next, net),
  onRules: () => showHelp(),
  toast,
});

function goHome() {
  if (online && session.state.phase !== 'gameover' &&
      !window.confirm(online.isHost ? 'Leave? You are the host, so the game ends for everyone.' : 'Leave this online game?')) return;
  leaveGame();
  home.show();
}

function showSetup() {
  let count = 3;
  let battleMode = 'manual';
  let diceSplitMode = 'auto';
  let mapMode = 'classic';
  let buildMap = 'auto';
  let placeUnits = 'auto';
  let packId = listPacks()[0]?.id || 'base';
  const names = Array.from({ length: 6 }, (_, i) => `Player ${i + 1}`);
  const ai = [false, true, true, true, true, true];
  const m = modal('<div id="setupBody"></div>', { closable: !!session });
  const body = m.el.querySelector('#setupBody');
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
      <div class="field"><label for="dsmode">Dice split</label>
        <select id="dsmode">
          <option value="auto" ${diceSplitMode === 'auto' ? 'selected' : ''}>Auto-split (fast)</option>
          <option value="manual" ${diceSplitMode === 'manual' ? 'selected' : ''}>Manual ATK / DEF split</option>
        </select>
      </div>
      <div class="field"><label for="mmode">Map layout</label>
       <select id="mmode">
         <option value="classic" ${mapMode === 'classic' ? 'selected' : ''}>Classic (24 territories)</option>
        <option value="hex" ${mapMode === 'hex' ? 'selected' : ''}>Hex Frontier (generated + expandable)</option>
      </select>
     </div>
      <div class="field"><label for="bmap">Map build</label>
       <select id="bmap">
         <option value="auto" ${buildMap === 'auto' ? 'selected' : ''}>Automatic</option>
         <option value="players" ${buildMap === 'players' ? 'selected' : ''}>By players (setup)</option>
      </select>
     </div>
      <div class="field"><label for="pmap">Unit placement</label>
       <select id="pmap">
         <option value="auto" ${placeUnits === 'auto' ? 'selected' : ''}>Automatic</option>
         <option value="players" ${placeUnits === 'players' ? 'selected' : ''}>By players (setup)</option>
      </select>
     </div>
      
      <div class="field"><label for="pack">Rules pack</label>
       <select id="pack">${listPacks().map(p => `<option value="${p.id}" ${p.id === packId ? 'selected' : ''}>${p.name}</option>`).join('')}</select>
     </div>
      ${Array.from({ length: count }, (_, i) => `
        <div class="setup-row">
          <span class="swatch" style="background:${rulesFor(packId).colors[i].hex}"></span>
          <input data-name="${i}" value="${esc(names[i])}" maxlength="16" aria-label="Name of player ${i + 1}">
          <select data-ai="${i}" aria-label="Type of player ${i + 1}"><option value="0" ${ai[i] ? '' : 'selected'}>Human</option><option value="1" ${ai[i] ? 'selected' : ''}>Computer</option></select>
        </div>`).join('')}
      <div class="btns"><button class="btn primary" id="startBtn">Start war</button><button class="btn" id="cancelBtn">${session ? 'Cancel' : 'Back'}</button></div>`;
    body.querySelector('#pcount').addEventListener('change', e => { count = Number(e.target.value); draw(); });
    body.querySelector('#bmode').addEventListener('change', e => { battleMode = e.target.value; });
    body.querySelector('#dsmode').addEventListener('change', e => { diceSplitMode = e.target.value; });
    body.querySelector('#mmode').addEventListener('change', e => { mapMode = e.target.value; });
    body.querySelector('#bmap').addEventListener('change', e => { buildMap = e.target.value; });
    body.querySelector('#pmap').addEventListener('change', e => { placeUnits = e.target.value; });
    body.querySelector('#pack').addEventListener('change', e => { packId = e.target.value; });
    body.querySelectorAll('[data-name]').forEach(el => el.addEventListener('input', () => { names[el.dataset.name] = el.value; }));
    body.querySelectorAll('[data-ai]').forEach(el => el.addEventListener('change', () => { ai[el.dataset.ai] = el.value === '1'; }));
    const cancel = body.querySelector('#cancelBtn');
    cancel.addEventListener('click', () => { m.close(); if (!session) home.show(); });
    body.querySelector('#startBtn').addEventListener('click', async () => {
      const btn = body.querySelector('#startBtn');
      btn.disabled = true;
      pendingRot = 0;
      map.pendingRot = 0;
      const opts = {
        battleMode,
        diceSplitMode,
        mapMode,
        buildMap,
        placeUnits,
        pack: packId,
        players: Array.from({ length: count }, (_, i) => ({ name: names[i].trim() || `Player ${i + 1}`, ai: ai[i] })),
      };
      try {
        await withPackSpinner(opts.pack, () => loadPack(opts.pack));
        m.close();
        startGame(opts);
      } catch (e) {
        toast('Could not load rules pack. Please try again.');
        btn.disabled = false;
      }
    });
  };
  draw();
}

function showHelp() {
  modal(`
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
    <div class="btns"><button class="btn primary" data-close>Got it</button></div>`).el
    .querySelector('[data-close]').addEventListener('click', e => e.target.closest('.modal-back').remove());
}

function showGameOver(st) {
  if (ui.over) return;
  ui.over = true;
  const w = st.players[st.winner];
  const rows = st.players.map(p => {
    const land = Object.values(st.territories).filter(t => t.owner === p.id).length;
    return `<tr><td><span class="swatch" style="background:${p.color}"></span>${esc(p.name)}</td><td>${land} land</td><td>${p.alive ? '' : 'eliminated'}</td></tr>`;
  }).join('');
  const m = modal(`
    <h2>${esc(w.name)} wins!</h2>
    <p>The war ends in round ${st.round}.</p>
    <table class="final">${rows}</table>
    <div class="btns"><button class="btn primary" data-new>New game</button><button class="btn" data-close>Admire the map</button></div>`);
  m.el.querySelector('[data-new]').addEventListener('click', () => { m.close(); if (online) goHome(); else showSetup(); });
  m.el.querySelector('[data-close]').addEventListener('click', m.close);
}

home.show();

window.toast = (m) => { try { toast(m); } catch(e) { console.log(m); } };
