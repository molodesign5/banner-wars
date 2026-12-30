// Flow cursor for declarative multi-phase turn management.
// Supports: all_in_turn, round_robin, simultaneous, alternating, snake.
// Keeps st.cursor and b.cursor in sync via the same helper.

import { NEUTRAL } from '../rules/helpers.js';

// Base flow defaults that reproduce Milestone 1 behavior.
export function baseFlowDefaults() {
  return {
    setupSteps: [],
    mapTurn: {
      seatOrder: 'round_robin',
      phases: [
        {
          id: 'main',
          label: 'Main',
          cadence: 'all_in_turn',
          actionBudget: 'all',
          allowedActions: ['RECRUIT', 'BUILD', 'MOVE', 'ATTACK'],
        },
      ],
    },
    battleTurn: {
      seatOrder: 'alternating',
      maxRounds: 8,
      phases: [
        {
          id: 'battle_main',
          label: 'Battle',
          cadence: 'alternating',
          actionBudget: 'all',
          allowedActions: ['BATTLE_MOVE', 'BATTLE_ATTACK', 'BATTLE_PASS', 'BATTLE_RETREAT'],
        },
      ],
    },
    classicOptions: {
      turnOrderBid: false,
      upkeepPerUnit: { infantry: 0, cavalry: 0, artillery: 0 },
      bankTradeRatio: 0,
      playerTrading: false,
      fogOfWar: 'none',
      eventCardsDeck: false,
      reinforceBonusMode: 'region_majority',
    },
    endGame: {
      conditions: [
        { type: 'territory_ratio', ratio: 0.6 },
        { type: 'last_standing' },
        { type: 'max_rounds', rounds: 80 },
        { type: 'victory_points', target: 0 },
      ],
      scoring: [
        { metric: 'territories', weight: 1 },
        { metric: 'fortresses', weight: 2 },
        { metric: 'buildings', weight: 1 },
        { metric: 'gold_per', divisor: 10, weight: 1 },
      ],
      tieBreakers: ['victory_points', 'territories', 'total_units', 'gold'],
    },
  };
}

export const CADENCE = {
  ALL_IN_TURN: 'all_in_turn',
  ROUND_ROBIN: 'round_robin',
  SIMULTANEOUS: 'simultaneous',
  ALTERNATING: 'alternating',
};

export const ORDER = {
  ROUND_ROBIN: 'round_robin',
  SNAKE: 'snake',
  SIMULTANEOUS: 'simultaneous',
};

export function createCursor(pack, initialSt) {
  const flow = pack.flow || baseFlowDefaults();
  const P = initialSt.players.length;
  const totalSeats = P;

  let stepIndex = 0;
  if (initialSt.cursor && initialSt.cursor.stepIndex !== undefined) {
    stepIndex = initialSt.cursor.stepIndex;
  }

  let phaseIndex = 0;
  if (initialSt.cursor && initialSt.cursor.phaseIndex !== undefined) {
    phaseIndex = initialSt.cursor.phaseIndex;
  }

  let snakeDir = 1;
  if (initialSt.cursor && initialSt.cursor.snakeDir !== undefined) {
    snakeDir = initialSt.cursor.snakeDir;
  }

  const readySeats = initialSt.cursor && initialSt.cursor.readySeats
    ? [...initialSt.cursor.readySeats]
    : [];
  const pendingOrders = initialSt.cursor && initialSt.cursor.pendingOrders
    ? { ...initialSt.cursor.pendingOrders }
    : {};

  const seatOrder = [...Array(totalSeats).keys()];

  return {
    stage: initialSt.cursor?.stage ?? 'main',
    stepIndex,
    phaseIndex,
    round: initialSt.cursor?.round ?? 1,
    activeSeat: initialSt.cursor?.activeSeat ?? 0,
    actionsUsed: initialSt.cursor?.actionsUsed ?? 0,
    snakeDir,
    readySeats,
    pendingOrders,
    totalSeats,
    seatOrder,
  };
}

export function canRunAction(cursor, pack, action) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const allowedActions = phase.allowedActions || [];

  const metaActions = ['END_PHASE', 'BATTLE_PASS', 'BATTLE_RETREAT', 'SKIP_MINIGAME'];
  if (metaActions.includes(action.type)) {
    return { ok: true };
  }

  if (!allowedActions.includes(action.type)) {
    return {
      ok: false,
      error: `Action "${action.type}" is not allowed in phase "${phase.id}" (${phase.label}). Allowed: ${allowedActions.join(', ')}`,
    };
  }

  const actionBudget = phase.actionBudget;
  if (typeof actionBudget === 'number' && actionBudget > 0) {
    if (cursor.actionsUsed >= actionBudget) {
      return {
        ok: false,
        error: `Action budget exhausted (used ${cursor.actionsUsed}/${actionBudget}). Send END_PHASE to advance.`,
      };
    }
  }

  return { ok: true };
}

export function recordAction(cursor, pack, action) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const cadence = phase.cadence || 'all_in_turn';

  const actionsUsed = (cursor.actionsUsed || 0) + 1;

  if (cadence === 'simultaneous') {
    const seatId = cursor.activeSeat;
    const existing = cursor.pendingOrders?.[seatId] || {};
    const updatedOrders = {
      ...existing,
      [action.type]: { ...(existing[action.type] || {}), ...action },
    };

    return {
      ...cursor,
      actionsUsed,
      pendingOrders: {
        ...cursor.pendingOrders,
        [seatId]: updatedOrders,
      },
    };
  }

  return {
    ...cursor,
    actionsUsed,
  };
}

export function advanceCursor(cursor, pack, actionIdx) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const cadence = phase.cadence || 'all_in_turn';
  const P = cursor.totalSeats;

  const actionBudget = phase.actionBudget;
  let actionsUsed = cursor.actionsUsed;

  if (typeof actionBudget === 'number' && actionsUsed >= actionBudget) {
    // Budget exhausted - advance
    return {
      ...cursor,
      activeSeat: (cursor.activeSeat + 1) % P,
      actionsUsed: 0,
      phaseIndex: cursor.phaseIndex + 1 < (flow.phases?.length || 1) ? cursor.phaseIndex + 1 : cursor.phaseIndex,
    };
  }

  if (cadence === 'all_in_turn') {
    return {
      ...cursor,
      activeSeat: (cursor.activeSeat + 1) % P,
      actionsUsed: 0,
    };
  }

  if (cadence === 'round_robin') {
    return {
      ...cursor,
      activeSeat: (cursor.activeSeat + 1) % P,
      actionsUsed: 0,
    };
  }

  if (cadence === 'alternating') {
    return {
      ...cursor,
      activeSeat: 1 - cursor.activeSeat,
      actionsUsed: 0,
    };
  }

  return cursor;
}