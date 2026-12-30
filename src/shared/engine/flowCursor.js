// Flow cursor for declarative multi-phase turn management.
// Supports: all_in_turn, round_robin, simultaneous, alternating, snake.
// Keeps st.cursor and b.cursor in sync via the same helper.

import { NEUTRAL } from '../rules/helpers.js';

// ============================================================================
// Base flow defaults — reproduces Milestone 1 behavior and provides the full
// declarative schema for Milestone 2 (setupSteps, mapTurn phases, battleTurn
// phases, classicOptions, endGame conditions).
// ============================================================================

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

// ============================================================================
// CADENCE / ORDER constants — used by pack validation and the cursor engine.
// ============================================================================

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

// ============================================================================
// Cursor creation
// ============================================================================

/** Build a FlowCursor from a pack's flow config and the initial game state. */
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

  // seatOrder for setup steps: round_robin or snake
  let seatOrder = [...Array(totalSeats).keys()];
  if (flow.setupSteps?.[stepIndex]?.order === 'snake') {
    // snake: 0,1,2,...,N-1,N-1,...,1,0,1,2,...
    const base = [...Array(totalSeats).keys()];
    seatOrder = totalSeats % 2 === 0
      ? base.concat(base.slice(1).reverse())
      : base.concat(base.slice(0, totalSeats - 1).reverse());
  }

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

// ============================================================================
// Action gating
// ============================================================================

/** Check whether a given action can run in the current cursor state. */
export function canRunAction(cursor, pack, action) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const allowedActions = phase.allowedActions || [];

  // Meta-actions are always permitted during their corresponding stage
  const metaActions = ['END_PHASE', 'BATTLE_PASS', 'BATTLE_RETREAT', 'SKIP_MINIGAME'];
  if (metaActions.includes(action.type)) {
    return { ok: true };
  }

  // Check action type is in allowed list for this phase
  if (!allowedActions.includes(action.type)) {
    return {
      ok: false,
      error: `Action "${action.type}" not allowed in phase "${phase.id}" (${phase.label}). Allowed: ${allowedActions.join(', ')}`,
    };
  }

  // Check action budget
  const actionBudget = phase.actionBudget;
  if (typeof actionBudget === 'number' && actionBudget > 0) {
    if (cursor.actionsUsed >= actionBudget) {
      return {
        ok: false,
        error: `Budget exhausted (used ${cursor.actionsUsed}/${actionBudget}). Send END_PHASE to advance.`,
      };
    }
  }

  // 'all' or null budget: unlimited until END_PHASE — always OK if action allowed
  return { ok: true };
}

/** Record an action into the cursor and return the updated cursor. */
export function recordAction(cursor, pack, action) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const cadence = phase.cadence || 'all_in_turn';

  const actionsUsed = (cursor.actionsUsed || 0) + 1;

  // Simultaneous cadence: accumulate per-seat pending orders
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

  // Other cadences just track usage
  return {
    ...cursor,
    actionsUsed,
  };
}

// ============================================================================
// Cursor advancement
// ============================================================================

/** Advance the cursor one step according to the cadence rules. */
export function advanceCursor(cursor, pack, actionIdx) {
  const flow = pack.flow || baseFlowDefaults();
  const phase = flow.phases?.[cursor.phaseIndex] || {};
  const cadence = phase.cadence || 'all_in_turn';
  const P = cursor.totalSeats;

  const actionBudget = phase.actionBudget;
  let actionsUsed = cursor.actionsUsed;

  // If budget is a number and we've hit it, advance seat (or phase if full cycle)
  if (typeof actionBudget === 'number' && actionBudget > 0 && actionsUsed >= actionBudget) {
    // Advance to next seat, wrapping around
    const nextSeat = (cursor.activeSeat + 1) % P;
    // If we've come full circle, advance phase index
    const nextPhaseIndex = (cursor.phaseIndex + 1) % (flow.phases?.length || 1);
    const nextStepIndex = cursor.stepIndex + 1;

    return {
      ...cursor,
      activeSeat: nextSeat,
      phaseIndex: nextPhaseIndex,
      stepIndex: nextStepIndex,
      actionsUsed: 0,
    };
  }

  // all_in_turn: after each action, advance active seat in snake order
  if (cadence === 'all_in_turn') {
    return {
      ...cursor,
      activeSeat: (cursor.activeSeat + 1) % P,
      actionsUsed: 0,
    };
  }

  // round_robin: advance to next seat; if we've wrapped, advance phase
  if (cadence === 'round_robin') {
    return {
      ...cursor,
      activeSeat: (cursor.activeSeat + 1) % P,
      actionsUsed: 0,
      // Phase advance handled when all seats have acted in the UI/turn logic
    };
  }

  // alternating (battle view): toggle between two seats
  if (cadence === 'alternating') {
    return {
      ...cursor,
      activeSeat: 1 - cursor.activeSeat,
      actionsUsed: 0,
    };
  }

  // simultaneous: handled by END_PHASE barrier; just reset per-seat tracking
  return cursor;
}

// ============================================================================
// Validation — called from pack validate.js
// ============================================================================

/** Validate the `flow` block inside pack data. Returns a list of problem strings. */
export function validateFlow(raw) {
  const errors = [];
  const flow = raw.flow;
  if (!flow) return errors; // no flow block is OK (will use defaults)

  if (typeof flow !== 'object' || Array.isArray(flow)) {
    errors.push('flow must be an object if present.');
    return errors;
  }

  // ----- setupSteps (optional) -----
  if (flow.setupSteps !== undefined) {
    if (!Array.isArray(flow.setupSteps)) {
      errors.push('flow.setupSteps must be an array.');
    } else {
      for (const [i, step] of flow.setupSteps.entries()) {
        if (typeof step !== 'object' || step === null) {
          errors.push(`flow.setupSteps[${i}] must be an object.`);
          continue;
        }
        const allowedStepKeys = [
          'id', 'view', 'order', 'allowedActions', 'quotaPerTurn',
          'pool', 'unitsPerPlayer',
        ];
        for (const key of Object.keys(step)) {
          if (!allowedStepKeys.includes(key)) {
            errors.push(`flow.setupSteps[${i}]: unknown key "${key}".`);
          }
        }
        // order must be round_robin / snake / simultaneous
        if (step.order && !ORDER.SNAKE.includes(step.order) && step.order !== 'round_robin' && step.order !== 'simultaneous') {
          errors.push(`flow.setupSteps[${i}]: order must be "round_robin", "snake", or "simultaneous".`);
        }
        // quotaPerTurn: positive integer or null
        if (step.quotaPerTurn !== undefined && (typeof step.quotaPerTurn !== 'number' || step.quotaPerTurn < 1)) {
          errors.push(`flow.setupSteps[${i}].quotaPerTurn must be a positive integer or null.`);
        }
        // unitsPerPlayer: object if present
        if (step.unitsPerPlayer !== undefined && typeof step.unitsPerPlayer !== 'object') {
          errors.push(`flow.setupSteps[${i}].unitsPerPlayer must be an object if present.`);
        }
        // pool: object if present
        if (step.pool !== undefined && typeof step.pool !== 'object') {
          errors.push(`flow.setupSteps[${i}].pool must be an object if present.`);
        }
      }
    }
  }

  // ----- mapTurn (optional but recommended) -----
  if (flow.mapTurn) {
    if (typeof flow.mapTurn !== 'object' || Array.isArray(flow.mapTurn)) {
      errors.push('flow.mapTurn must be an object if present.');
    } else {
      const phaseBlock = flow.mapTurn;
      if (!Array.isArray(phaseBlock.phases)) {
        errors.push('flow.mapTurn.phases must be an array.');
      } else {
        for (const [j, phase] of phaseBlock.phases.entries()) {
          if (typeof phase !== 'object' || phase === null) {
            errors.push(`flow.mapTurn.phases[${j}] must be an object.`);
            continue;
          }
          // cadence must be valid
          if (phase.cadence === undefined) {
            errors.push(`flow.mapTurn.phases[${j}]: cadence is required.`);
          } else if (!Object.values(CADENCE).includes(phase.cadence)) {
            errors.push(`flow.mapTurn.phases[${j}]: invalid cadence "${phase.cadence}". Must be one of: ${Object.values(CADENCE).join(', ')}`);
          }
          // actionBudget validation
          const budget = phase.actionBudget;
          if (budget !== 'all' && budget !== 'all_in_turn' && budget !== null && (typeof budget !== 'number' || budget < 1)) {
            errors.push(`flow.mapTurn.phases[${j}]: actionBudget must be "all", "all_in_turn", null, or a positive integer. Got: ${budget}.`);
          }
          // allowedActions must be non-empty array of strings
          if (!Array.isArray(phase.allowedActions) || phase.allowedActions.length === 0) {
            errors.push(`flow.mapTurn.phases[${j}]: allowedActions must be a non-empty array.`);
          } else {
            for (const a of phase.allowedActions) {
              if (typeof a !== 'string') {
                errors.push(`flow.mapTurn.phases[${j}].allowedActions: each element must be a string.`);
                break;
              }
            }
          }
          // deferredResolution optional boolean
          if (phase.deferredResolution !== undefined && typeof phase.deferredResolution !== 'boolean') {
            errors.push(`flow.mapTurn.phases[${j}]: deferredResolution must be a boolean if present.`);
          }
        }
      }
    }
  }

  // ----- battleTurn (optional but recommended) -----
  if (flow.battleTurn) {
    if (typeof flow.battleTurn !== 'object' || Array.isArray(flow.battleTurn)) {
      errors.push('flow.battleTurn must be an object if present.');
    } else {
      const phaseBlock = flow.battleTurn;
      if (!Array.isArray(phaseBlock.phases)) {
        errors.push('flow.battleTurn.phases must be an array.');
      } else {
        for (const [j, phase] of phaseBlock.phases.entries()) {
          if (typeof phase !== 'object' || phase === null) {
            errors.push(`flow.battleTurn.phases[${j}] must be an object.`);
            continue;
          }
          if (phase.cadence === undefined) {
            errors.push(`flow.battleTurn.phases[${j}]: cadence is required.`);
          } else if (!Object.values(CADENCE).includes(phase.cadence)) {
            errors.push(`flow.battleTurn.phases[${j}]: invalid cadence "${phase.cadence}". Must be one of: ${Object.values(CADENCE).join(', ')}`);
          }
          const budget = phase.actionBudget;
          if (budget !== 'all' && budget !== 'all_in_turn' && budget !== null && (typeof budget !== 'number' || budget < 1)) {
            errors.push(`flow.battleTurn.phases[${j}]: actionBudget must be "all", "all_in_turn", null, or a positive integer. Got: ${budget}.`);
          }
          if (!Array.isArray(phase.allowedActions) || phase.allowedActions.length === 0) {
            errors.push(`flow.battleTurn.phases[${j}]: allowedActions must be a non-empty array.`);
          } else {
            for (const a of phase.allowedActions) {
              if (typeof a !== 'string') {
                errors.push(`flow.battleTurn.phases[${j}].allowedActions: each element must be a string.`);
                break;
              }
            }
          }
          if (phase.deferredResolution !== undefined && typeof phase.deferredResolution !== 'boolean') {
            errors.push(`flow.battleTurn.phases[${j}]: deferredResolution must be a boolean if present.`);
          }
        }
      }
    }
  }

  // ----- classicOptions (optional, opt-in toggles) -----
  if (flow.classicOptions) {
    const co = flow.classicOptions;
    if (co.turnOrderBid !== undefined && typeof co.turnOrderBid !== 'boolean') {
      errors.push('classicOptions.turnOrderBid must be a boolean if present.');
    }
    if (co.upkeepPerUnit && typeof co.upkeepPerUnit === 'object') {
      for (const [unit, upkeep] of Object.entries(co.upkeepPerUnit)) {
        if (typeof upkeep !== 'number') {
          errors.push(`classicOptions.upkeepPerUnit.${unit} must be a number if present.`);
        }
      }
    }
    if (co.bankTradeRatio !== undefined && (typeof co.bankTradeRatio !== 'number' || co.bankTradeRatio < 0)) {
      errors.push('classicOptions.bankTradeRatio must be a non-negative number if present.');
    }
    if (co.playerTrading !== undefined && typeof co.playerTrading !== 'boolean') {
      errors.push('classicOptions.playerTrading must be a boolean if present.');
    }
    if (co.fogOfWar !== undefined && co.fogOfWar !== 'none' && co.fogOfWar !== 'counts_hidden' && co.fogOfWar !== 'unexplored') {
      errors.push('classicOptions.fogOfWar must be one of: "none", "counts_hidden", "unexplored".');
    }
    if (co.eventCardsDeck !== undefined && typeof co.eventCardsDeck !== 'boolean') {
      errors.push('classicOptions.eventCardsDeck must be a boolean if present.');
    }
    if (co.reinforceBonusMode !== undefined && co.reinforceBonusMode !== 'full_region' && co.reinforceBonusMode !== 'region_majority' && co.reinforceBonusMode !== 'connected_capital') {
      errors.push('classicOptions.reinforceBonusMode must be one of: "full_region", "region_majority", "connected_capital".');
    }
  }

  // ----- endGame (optional) -----
  if (flow.endGame) {
    const eg = flow.endGame;
    if (eg.conditions && !Array.isArray(eg.conditions)) {
      errors.push('endGame.conditions must be an array if present.');
    } else {
      for (const [k, cond] of Object.entries(eg.conditions || [])) {
        if (typeof cond !== 'object' || cond === null) {
          errors.push(`endGame.conditions[${k}] must be an object if present.`);
          continue;
        }
        if (cond.type === undefined) {
          errors.push(`endGame.conditions[${k}]: type is required.`);
        } else {
          const validTypes = ['territory_ratio', 'last_standing', 'max_rounds', 'victory_points', 'custom'];
          if (!validTypes.includes(cond.type)) {
            errors.push(`endGame.conditions[${k}]: invalid type "${cond.type}".`);
          }
        }
        if (cond.rounds !== undefined && (typeof cond.rounds !== 'number' || cond.rounds < 1)) {
          errors.push(`endGame.conditions[${k}].rounds must be a positive integer if present.`);
        }
        if (cond.ratio !== undefined && (typeof cond.ratio !== 'number' || cond.ratio <= 0 || cond.ratio > 1)) {
          errors.push(`endGame.conditions[${k}].ratio must be a positive number <= 1 if present.`);
        }
        if (cond.target !== undefined && typeof cond.target !== 'number') {
          errors.push(`endGame.conditions[${k}].target must be a number if present.`);
        }
      }
    }
    if (eg.scoring && !Array.isArray(eg.scoring)) {
      errors.push('endGame.scoring must be an array if present.');
    }
    if (eg.tieBreakers && !Array.isArray(eg.tieBreakers)) {
      errors.push('endGame.tieBreakers must be an array if present.');
    }
  }

  return errors;
}