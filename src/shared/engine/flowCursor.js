// Deterministic cursor helpers shared by map and tactical battle flows.

export const CADENCE = Object.freeze({
  ALL_IN_TURN: 'all_in_turn', ROUND_ROBIN: 'round_robin',
  SIMULTANEOUS: 'simultaneous', ALTERNATING: 'alternating',
});
export const ORDER = Object.freeze({ ROUND_ROBIN: 'round_robin', SNAKE: 'snake', SIMULTANEOUS: 'simultaneous' });

export function baseFlowDefaults() {
  return {
    setupSteps: [],
    mapTurn: { seatOrder: 'round_robin', phases: [{ id: 'main', label: 'Main', cadence: 'all_in_turn', actionBudget: 'all', allowedActions: ['RECRUIT', 'BUILD', 'MOVE', 'ATTACK'] }] },
    battleTurn: { seatOrder: 'alternating', maxRounds: 8, phases: [
      { id: 'battle_move', label: 'Move', cadence: 'alternating', actionBudget: 1, actionsPerTurn: 1, allowedActions: ['BATTLE_MOVE'] },
      { id: 'battle_strike', label: 'Engagement', cadence: 'alternating', actionBudget: 'all', actionsPerTurn: 1, allowedActions: ['BATTLE_ATTACK', 'BATTLE_HOLD', 'BATTLE_PASS', 'BATTLE_RETREAT'] },
    ] },
    classicOptions: { turnOrderBid: false, upkeepPerUnit: { infantry: 0, cavalry: 0, artillery: 0 }, bankTradeRatio: 0, playerTrading: false, fogOfWar: 'none', eventCardsDeck: false, reinforceBonusMode: 'full_region' },
  };
}

const flowFor = pack => pack?.flow || pack?.data?.flow || baseFlowDefaults();
const blockFor = (pack, cursor) => flowFor(pack)[cursor.section] || { phases: [] };
const phaseFor = (pack, cursor) => blockFor(pack, cursor).phases?.[cursor.phaseIndex] || {};
const liveSeats = c => c.seats.filter(id => c.alive[id] !== false);

export function makeSeatOrder(count, order = 'round_robin') {
  const seats = Array.from({ length: count }, (_, i) => i);
  return order === 'snake' && count > 1 ? seats.concat([...seats].reverse()) : seats;
}

export function createCursor(pack, state, section = 'mapTurn') {
  const count = state.players.length;
  const old = state.cursor || {};
  const block = flowFor(pack)[section] || { phases: [] };
  const seatOrder = old.seatOrder || makeSeatOrder(count, block.seatOrder);
  const activeSeat = old.activeSeat ?? state.current ?? 0;
  return {
    section, phaseIndex: old.phaseIndex ?? 0, round: old.round ?? state.round ?? 1,
    activeSeat, actionsUsed: old.actionsUsed ?? 0, seats: Array.from({ length: count }, (_, i) => i),
    alive: Object.fromEntries(state.players.map(p => [p.id, p.alive !== false])), seatOrder,
    seatOrderIndex: old.seatOrderIndex ?? Math.max(0, seatOrder.indexOf(activeSeat)),
    actedSeats: old.actedSeats || [], readySeats: old.readySeats || [], pendingOrders: old.pendingOrders || {},
  };
}

export function usesCustomMapFlow(pack) {
  const phases = flowFor(pack).mapTurn?.phases || [];
  return !(phases.length === 1 && phases[0].id === 'main' && phases[0].cadence === 'all_in_turn'
    && phases[0].actionBudget === 'all');
}

export function usesCustomBattleFlow(pack) {
  const phases = flowFor(pack).battleTurn?.phases || [];
  return !(phases.length === 1 && phases[0].id === 'battle_main' && phases[0].cadence === 'alternating'
    && phases[0].actionBudget === 'all');
}

/** Return a UI-safe clone that hides sealed simultaneous orders until the barrier closes. */
export function projectFlowState(state, viewerSeat, pack) {
  if (!state?.cursor?.pendingOrders) return state;
  const cursor = state.cursor;
  const phase = blockFor(pack, cursor).phases?.[cursor.phaseIndex];
  if (phase?.cadence !== 'simultaneous') return state;
  const revealed = cursor.seats?.every(id => cursor.readySeats?.includes(id));
  const pendingOrders = revealed ? cursor.pendingOrders : Object.fromEntries(
    Object.entries(cursor.pendingOrders).filter(([seat]) => Number(seat) === viewerSeat),
  );
  return { ...state, cursor: { ...cursor, pendingOrders } };
}

export function canRunAction(cursor, pack, action) {
  const phase = phaseFor(pack, cursor);
  const meta = cursor.section === 'battleTurn'
    ? ['END_PHASE', 'BATTLE_PASS', 'BATTLE_END_TURN', 'BATTLE_RETREAT', 'BATTLE_HOLD']
    : ['END_PHASE'];
  if (meta.includes(action.type)) return { ok: true };
  if (!(phase.allowedActions || []).includes(action.type)) return { ok: false, error: `Action "${action.type}" is not allowed in phase "${phase.id || ''}".` };
  if (Number.isInteger(phase.actionBudget) && cursor.actionsUsed >= phase.actionBudget) return { ok: false, error: `Action budget exhausted (${cursor.actionsUsed}/${phase.actionBudget}).` };
  return { ok: true };
}

export function recordAction(cursor, pack, action, seatId = cursor.activeSeat) {
  const phase = phaseFor(pack, cursor);
  const next = { ...cursor, actionsUsed: cursor.actionsUsed + 1 };
  if (phase.cadence === 'simultaneous') {
    next.pendingOrders = { ...cursor.pendingOrders, [seatId]: [...(cursor.pendingOrders[seatId] || []), structuredClone(action)] };
  }
  return next;
}

function nextIndex(cursor, from, direction, eligible, exclude = []) {
  const order = cursor.seatOrder;
  for (let n = 1; n <= order.length; n++) {
    const i = (from + n * direction + order.length) % order.length;
    if (eligible.includes(order[i]) && !exclude.includes(order[i])) return i;
  }
  return -1;
}

function advancePhase(cursor, pack, patch = {}) {
  const block = blockFor(pack, cursor);
  const phaseIndex = (cursor.phaseIndex + 1) % block.phases.length;
  const round = phaseIndex === 0 ? cursor.round + 1 : cursor.round;
  const eligible = liveSeats(cursor);
  const activeSeat = block.phases[phaseIndex]?.cadence === 'all_in_turn' ? cursor.activeSeat : eligible[0];
  return { ...cursor, ...patch, phaseIndex, round, activeSeat, actionsUsed: 0, seatOrderIndex: Math.max(0, cursor.seatOrder.indexOf(activeSeat)) };
}

/** Close the active seat's phase, or submit its simultaneous barrier commit. */
export function advanceCursor(cursor, pack, { seatId = cursor.activeSeat, force = false } = {}) {
  const block = blockFor(pack, cursor);
  const phase = phaseFor(pack, cursor);
  const eligible = liveSeats(cursor);
  if (!eligible.length || !block.phases.length) return cursor;
  if (phase.cadence === 'simultaneous' && !force) {
    const readySeats = [...new Set([...cursor.readySeats, seatId])];
    const waiting = eligible.find(id => !readySeats.includes(id));
    if (waiting !== undefined) return { ...cursor, readySeats, activeSeat: waiting, seatOrderIndex: Math.max(0, cursor.seatOrder.indexOf(waiting)) };
    return advancePhase(cursor, pack, { readySeats: [], pendingOrders: {}, actedSeats: [] });
  }
  const actedSeats = [...new Set([...cursor.actedSeats, seatId])];
  if (phase.cadence === 'all_in_turn') {
    if (cursor.phaseIndex + 1 < block.phases.length) return { ...cursor, phaseIndex: cursor.phaseIndex + 1, actionsUsed: 0 };
    const i = nextIndex(cursor, cursor.seatOrderIndex, 1, eligible);
    if (i < 0) return { ...cursor, actionsUsed: 0 };
    const wrapped = i <= cursor.seatOrderIndex;
    return { ...cursor, activeSeat: cursor.seatOrder[i], seatOrderIndex: i, phaseIndex: 0, round: cursor.round + (wrapped ? 1 : 0), actionsUsed: 0, actedSeats: [] };
  }
  if (eligible.every(id => actedSeats.includes(id))) return advancePhase(cursor, pack, { actedSeats: [], readySeats: [] });
  const i = nextIndex(cursor, cursor.seatOrderIndex, 1, eligible, actedSeats);
  return i < 0 ? advancePhase(cursor, pack, { actedSeats: [], readySeats: [] })
    : { ...cursor, activeSeat: cursor.seatOrder[i], seatOrderIndex: i, actedSeats, actionsUsed: 0 };
}

export function describePhaseAction(flowSection, cursor, actionType) {
  const phases = flowSection?.phases || [];
  const phaseIndex = cursor?.phaseIndex ?? 0;
  const active = phases[phaseIndex] || {};
  const allowedActions = active.allowedActions || [];
  const meta = cursor?.section === 'battleTurn'
    ? ['END_PHASE', 'BATTLE_PASS', 'BATTLE_END_TURN', 'BATTLE_RETREAT', 'BATTLE_HOLD']
    : ['END_PHASE'];
  if (allowedActions.includes(actionType) || meta.includes(actionType)) {
    return { allowed: true, unlockLabel: null };
  }
  const supporter = phases.find(p => (p.allowedActions || []).includes(actionType));
  if (!supporter) return { allowed: false, unlockLabel: null };
  return { allowed: false, unlockLabel: supporter.label ? `Available in ${supporter.label}` : 'Unavailable this phase' };
}

export function validateFlow(raw) {
  const errors = [];
  const flow = raw?.flow;
  if (flow === undefined) return errors;
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return ['flow must be an object.'];
  for (const key of ['mapTurn', 'battleTurn']) {
    const block = flow[key];
    if (block === undefined) continue;
    if (!block || typeof block !== 'object' || Array.isArray(block) || !Array.isArray(block.phases) || !block.phases.length) {
      errors.push(`flow.${key}.phases must be a non-empty array.`); continue;
    }
    for (const [i, phase] of block.phases.entries()) {
      if (!phase || typeof phase !== 'object') { errors.push(`flow.${key}.phases[${i}] must be an object.`); continue; }
      if (!Object.values(CADENCE).includes(phase.cadence)) errors.push(`flow.${key}.phases[${i}].cadence is invalid.`);
      if (phase.actionBudget !== 'all' && phase.actionBudget !== null && (!Number.isInteger(phase.actionBudget) || phase.actionBudget < 1)) errors.push(`flow.${key}.phases[${i}].actionBudget must be "all", null, or a positive integer.`);
      if (!Array.isArray(phase.allowedActions) || !phase.allowedActions.length || phase.allowedActions.some(a => typeof a !== 'string')) errors.push(`flow.${key}.phases[${i}].allowedActions must be a non-empty string array.`);
    }
  }
  return errors;
}

export function activeSetupStep(st, flow) {
  if (st?.setupSteps) {
    return st.setupSteps?.[st?.cursor?.stepIndex];
  }
  const steps = flow?.setupSteps || [];
  if (st?.cursor?.stepId != null) {
    const found = steps.find(x => x?.id === st.cursor.stepId);
    if (found) return found;
  }
  return steps[st?.cursor?.stepIndex];
}


export function isLimitedPhase(phase) {
  return (Number.isInteger(phase?.actionBudget) && phase.actionBudget > 0)
    || (Number.isInteger(phase?.actionsPerTurn) && phase.actionsPerTurn > 0);
}
