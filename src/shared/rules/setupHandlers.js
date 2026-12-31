// Setup (pre-game) action handlers for PLACE_HEX and PLACE_INITIAL_UNIT.

import { rulesFor } from '../packs/index.js';
import { buildHexTerritoryFields } from '../hex.js';
import { usesCustomMapFlow } from '../engine/flowCursor.js';
import { zero } from './helpers.js';
import { deriveHexAdjacency } from '../hex.js';
import { rndInt, shuffle } from '../rng.js';

function snakeAdvance(cursor, playerCount) {
  if (cursor.snakeDir === 1 && cursor.activeSeat === playerCount - 1) {
    cursor.snakeDir = -1;
    // stay on last seat for the turn at the peak
  } else if (cursor.snakeDir === -1 && cursor.activeSeat === 0) {
    cursor.snakeDir = 1;
    // stay on first seat for the turn at the valley
  } else {
    cursor.activeSeat += cursor.snakeDir;
  }
}

function stepDef(st, R) {
  const steps = st.setupSteps || R.flow?.setupSteps || [];
  return steps[st.cursor.stepIndex];
}

export function handleSetup(st, a, R) {
  const cursor = st.cursor;
  if (cursor?.stage !== 'setup') return 'Not in setup stage.';
  const step = stepDef(st, R);
  if (!step) return 'No setup step.';
  if (a.by !== cursor.activeSeat) return 'Not your turn.';
  if (!step.allowedActions.includes(a.type)) return 'Action not allowed in this step.';

  if (a.type === 'PLACE_HEX') {
    const q = a.q, r = a.r;
    if (!Number.isInteger(q) || !Number.isInteger(r)) return 'Invalid coordinates.';
    const terrain = a.terrain;
    if (typeof terrain !== 'string' || !(st.setupPool && st.setupPool[terrain] > 0)) return 'Invalid terrain.';
    const rotation = a.rotation === undefined ? 0 : a.rotation;
    if (!Number.isInteger(rotation) || rotation < 0 || rotation > 5) return 'Invalid rotation.';

    const id = `hex_${q}_${r}`;
    if (st.territories[id]) return 'Slot occupied.';

    const placed = Object.keys(st.territories);
    if (placed.length === 0) {
      if (q !== 0 || r !== 0) return 'First hex must be at (0,0).';
    } else {
      const dist = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      if (dist > 3) return 'Out of range.';
      let adjacent = false;
      for (const pid of placed) {
        const t = st.territories[pid];
        const dq = Math.abs(t.q - q), dr = Math.abs(t.r - r);
        const ds = Math.abs((t.q + t.r) - (q + r));
        if (Math.max(dq, dr, ds) === 1) { adjacent = true; break; }
      }
      if (!adjacent) return 'Not adjacent to a placed hex.';
    }

    const def = (R.hexagones || R.data?.hexagones || {})[terrain] || {};
    const fields = buildHexTerritoryFields(R, terrain);
    st.territories[id] = {
      owner: null, units: zero(R), locked: zero(R), q, r, rotation,
      name: fields.name ?? terrain,
      terrain: fields.terrain ?? terrain,
      fortress: fields.fortress,
      railway: fields.railway,
      income: fields.income ?? 1,
      sprite: fields.sprite,
      hexSprite: fields.hexSprite,
    };
    st.setupPool[terrain] -= 1;
    st.adj = deriveHexAdjacency(st.territories);

    cursor.actionsUsed = (cursor.actionsUsed || 0) + 1;
    cursor.stepActionCount = (cursor.stepActionCount || 0) + 1;
    const pc = st.players.length;
    const quota = step.quotaPerTurn || 1;
    if (cursor.actionsUsed >= quota) {
      cursor.actionsUsed = 0;
      snakeAdvance(cursor, pc);
    }

    // transition check
    const poolSum = Object.values(st.setupPool).reduce((a, b) => a + b, 0);
    if (poolSum <= 0) {
      const steps = st.setupSteps || R.flow?.setupSteps || [];
      const nextStep = steps[cursor.stepIndex + 1];
      const nextActive = !!nextStep && (
        (nextStep.allowedActions?.includes('PLACE_HEX') && !!st.setupPool) ||
        (nextStep.allowedActions?.includes('PLACE_INITIAL_UNIT') && !!st.setupUnits)
      );
      if (cursor.stepIndex + 1 < steps.length && nextActive) {
        cursor.stepIndex += 1;
        cursor.activeSeat = 0;
        cursor.snakeDir = 1;
        cursor.actionsUsed = 0;
        cursor.stepActionCount = 0;
      } else {
        // transition to main
        const hasPlaceUnits = !!st.setupUnits;
        st.setupPool = null;
        st.setupUnits = null;
        if (!hasPlaceUnits) {
          const CAMPAIGN = R.campaign;
          const ids = shuffle(st.rng, Object.keys(st.territories));
          const P = st.players.length;
          const per = Math.floor(CAMPAIGN.startingTerritories / P);
          const hasBuildings = !!(R.buildings && Object.keys(R.buildings).length);
          ids.forEach((id, idx) => {
            const owner = idx < per * P ? Math.floor(idx / per) : -1;
            const units = zero(R);
            const { basic, ranged } = R.roles;
            if (owner >= 0) {
              units[basic] = CAMPAIGN.startingUnits;
            } else {
              units[basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
              if (ranged && (st.territories[id]?.fortress || st.territories[id]?.terrain === 'fortress' || st.territories[id]?.hex === 'fortress')) units[ranged] = 1;
            }
            st.territories[id] = { ...st.territories[id], owner, units, locked: zero(R), ...(hasBuildings ? { buildings: st.territories[id]?.buildings ?? [] } : {}) };
          });
        }
        cursor.stage = 'main';
        cursor.section = 'mapTurn';
        cursor.stepIndex = 0;
        cursor.phaseIndex = 0;
        cursor.round = 1;
        cursor.activeSeat = 0;
        cursor.actionsUsed = 0;
        st.phase = 'main';
        if (usesCustomMapFlow(R)) {
          st.cursor = cursor;
        } else {
          st.cursor = null;
        }
        const turnMod = rulesFor(st).rules.turn;
        if (!usesCustomMapFlow(R)) {
          st.order = shuffle(st.rng, st.players.map(p => p.id));
          st.orderIdx = 0;
          st.current = st.order[0];
          turnMod.beginTurn(st, rulesFor(st));
        } else if (turnMod?.onGameStart) {
          turnMod.onGameStart(st, rulesFor(st));
        }
      }
    }
    return null;
  }

  if (a.type === 'PLACE_INITIAL_UNIT') {
    const territoryId = a.territoryId;
    const unitType = a.unitType;
    const count = a.count === undefined ? 1 : a.count;
    if (!Number.isInteger(count) || count < 1) return 'Invalid count.';
    if (step.quotaPerTurn === 1 && count !== 1) return 'Count must be 1.';
    const terr = st.territories[territoryId];
    if (!terr) return 'Unknown territory.';
    const seat = cursor.activeSeat;
    if (!st.setupUnits[seat] || !(unitType in st.setupUnits[seat])) return 'Invalid unit type.';
    if (st.setupUnits[seat][unitType] < count) return 'Not enough units.';

    const unownedExists = Object.values(st.territories).some(t => t.owner == null || t.owner < 0);
    if (unownedExists) {
      if (terr.owner != null && terr.owner >= 0) return 'Must claim an unowned hex.';
    } else {
      if (terr.owner !== seat) return 'Must reinforce owned hex.';
    }

    if (terr.owner == null || terr.owner < 0) terr.owner = seat;
    if (!terr.units) terr.units = zero(R);
    terr.units[unitType] = (terr.units[unitType] || 0) + count;
    st.setupUnits[seat][unitType] -= count;

    cursor.actionsUsed = (cursor.actionsUsed || 0) + 1;
    cursor.stepActionCount = (cursor.stepActionCount || 0) + 1;
    const pc = st.players.length;
    const quota = step.quotaPerTurn || 1;
    if (cursor.actionsUsed >= quota) {
      cursor.actionsUsed = 0;
      snakeAdvance(cursor, pc);
    }

    // transition to main?
    const allUnitsDone = st.setupUnits.every(u => Object.values(u).every(v => v <= 0));
    if (allUnitsDone) {
      st.setupPool = null;
      st.setupUnits = null;
      const CAMPAIGN = R.campaign;
      const { basic, ranged } = R.roles;
      for (const t of Object.values(st.territories)) {
        if (t.owner == null || t.owner < 0) {
          t.owner = -1;
          t.units = zero(R);
          t.units[basic] = CAMPAIGN.startingUnits + rndInt(st.rng, 3);
          if (ranged && (t.fortress || t.terrain === 'fortress' || t.hex === 'fortress')) t.units[ranged] = 1;
          t.locked = zero(R);
        }
      }
      cursor.stage = 'main';
      cursor.section = 'mapTurn';
      cursor.stepIndex = 0;
      cursor.phaseIndex = 0;
      cursor.round = 1;
      cursor.activeSeat = 0;
      cursor.actionsUsed = 0;
      st.phase = 'main';
      if (usesCustomMapFlow(R)) {
        st.cursor = cursor;
        const turnMod = rulesFor(st).rules.turn;
        if (turnMod?.onGameStart) turnMod.onGameStart(st, rulesFor(st));
        else { st.current = 0; }
      } else {
        st.cursor = null;
        const turnMod = rulesFor(st).rules.turn;
        st.order = shuffle(st.rng, st.players.map(p => p.id));
        st.orderIdx = 0;
        st.current = st.order[0];
        turnMod.beginTurn(st, rulesFor(st));
      }
    }
    return null;
  }

  return 'Unknown setup action.';
}