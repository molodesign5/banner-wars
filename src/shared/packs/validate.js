// Checks a raw pack before it is used. Returns a list of problems (empty = fine).

import { ops as baseEventOps } from './base/rules/events.js';
import baseUnits from './base/units.json' with { type: 'json' };
import { checkBonuses } from '../bonuses.js';
import { CADENCE, ORDER } from '../engine/flowCursor.js';

export const TRAITS = [...new Set(Object.values(baseUnits).flatMap(u => u.traits || []))];
export const EVENT_OPS = Object.keys(baseEventOps);
const FLOW_ACTIONS = new Set([
  'RECRUIT', 'BUILD', 'TRADE_BANK', 'MOVE', 'ATTACK', 'PLAY_MINIGAME', 'SKIP_MINIGAME', 'END_PHASE', 'END_TURN',
  'PLACE_TILE', 'PLACE_HEX', 'PLACE_INITIAL_UNIT', 'MINIGAME_RESULT', 'MINIGAME_SKIP', 'BATTLE_MOVE', 'BATTLE_ATTACK', 'BATTLE_HOLD',
  'BATTLE_PASS', 'BATTLE_END_TURN', 'BATTLE_RETREAT', 'BATTLE_AUTO', 'BATTLE_RESULT_CLOSE',
]);

/**
 * Validate the `flow` block inside pack data.
 * @param {{flow?: any}} raw - the raw pack data (may include a `flow` field)
 * @returns {string[]} list of error messages (empty = valid)
 */
function validateFlow(raw) {
  const errors = [];
  const flow = raw.flow;
  if (!flow) return errors; // no flow block is OK (will use defaults)

  // flow is required to be an object
  if (typeof flow !== 'object' || Array.isArray(flow)) {
    errors.push('flow must be an object if present.');
    return errors;
  }

  // setupSteps array (optional)
  if (flow.setupSteps !== undefined) {
    if (!Array.isArray(flow.setupSteps)) {
      errors.push('flow.setupSteps must be an array.');
    } else {
      for (const [i, step] of flow.setupSteps.entries()) {
        if (typeof step !== 'object' || step === null) {
          errors.push(`flow.setupSteps[${i}] must be an object.`);
          continue;
        }
        const allowedStepKeys = ['id', 'view', 'order', 'allowedActions', 'quotaPerTurn', 'pool', 'unitsPerPlayer'];
        for (const key of Object.keys(step)) {
          if (!allowedStepKeys.includes(key)) {
            errors.push(`flow.setupSteps[${i}]: unknown key "${key}".`);
          }
        }
        // Check allowedActions is an array of known action names
          if (step.allowedActions !== undefined && (!Array.isArray(step.allowedActions) || step.allowedActions.some(a => !FLOW_ACTIONS.has(a)))) {
            errors.push(`flow.setupSteps[${i}].allowedActions must contain known action names.`);
        }
        // Check order value
        if (step.order && !ORDER.SNAKE.includes(step.order) && !ORDER.ROUND_ROBIN.includes(step.order) && step.order !== 'simultaneous') {
          errors.push(`flow.setupSteps[${i}]: order must be "round_robin", "snake", or "simultaneous".`);
        }
        // Check quotaPerTurn is a positive integer or null
        if (step.quotaPerTurn !== undefined && (typeof step.quotaPerTurn !== 'number' || step.quotaPerTurn < 1)) {
          errors.push(`flow.setupSteps[${i}].quotaPerTurn must be a positive integer or null.`);
        }
      }
    }
  }

  // mapTurn or battleTurn must have phases
  const turnKeys = ['mapTurn', 'battleTurn'];
  let hasTurn = false;
  for (const key of turnKeys) {
    if (flow[key]) {
      hasTurn = true;
      const phaseBlock = flow[key];
      if (typeof phaseBlock !== 'object' || Array.isArray(phaseBlock)) {
        errors.push(`flow.${key} must be an object if present.`);
        continue;
      }
      // phases array is required
      if (!Array.isArray(phaseBlock.phases)) {
        errors.push(`flow.${key}.phases must be an array.`);
        continue;
      }
      if (phaseBlock.phases.length === 0) {
        errors.push(`flow.${key}.phases must not be empty.`);
      }
      // Validate each phase
      for (const [j, phase] of phaseBlock.phases.entries()) {
        if (typeof phase !== 'object' || phase === null) {
          errors.push(`flow.${key}.phases[${j}] must be an object.`);
          continue;
        }
        // cadence must be valid
        if (phase.cadence === undefined) {
          errors.push(`flow.${key}.phases[${j}]: cadence is required.`);
        } else if (!Object.values(CADENCE).includes(phase.cadence)) {
          errors.push(`flow.${key}.phases[${j}]: invalid cadence "${phase.cadence}". Must be one of: ${Object.values(CADENCE).join(', ')}`);
        }
        // actionBudget must be valid: 'all', null, or positive integer
        const budget = phase.actionBudget;
        if (budget !== 'all' && budget !== null && (!Number.isInteger(budget) || budget < 1)) {
          errors.push(`flow.${key}.phases[${j}]: actionBudget must be "all", null, or a positive integer. Got: ${budget}.`);
        }
        // allowedActions must be a non-empty array
        if (!Array.isArray(phase.allowedActions) || phase.allowedActions.length === 0) {
          errors.push(`flow.${key}.phases[${j}]: allowedActions must be a non-empty array.`);
        } else {
          for (const a of phase.allowedActions) if (!FLOW_ACTIONS.has(a)) errors.push(`flow.${key}.phases[${j}].allowedActions: unknown action "${a}".`);
        }
        // deferredResolution is optional boolean
        if (phase.deferredResolution !== undefined && typeof phase.deferredResolution !== 'boolean') {
          errors.push(`flow.${key}.phases[${j}]: deferredResolution must be a boolean if present.`);
        }
      }
    }
  }
  if (!hasTurn) {
    errors.push('Either flow.mapTurn or flow.battleTurn must be present.');
  }

  // classicOptions (optional, opt-in toggles)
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

  // endGame (optional)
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

/**
 * @param {{ units?: any, config?: any, map?: any, terrain?: any, tiles?: any }} raw
 * @param {any} [rules]
 * @returns {string[]}
 */
export function checkPack({ units = {}, combat = {}, config = {}, map = {}, terrain = {}, tiles = {}, flow = {} }, rules = null) {
  const errors = [];
  const allowedTraits = new Set([...TRAITS, ...(config.traits || [])]);
  const eventOps = Object.keys(rules?.events?.ops || baseEventOps);
  if (rules) {
    const requiredFns = [
      ['turn.createGame', rules.turn?.createGame],
      ['turn.controllerOf', rules.turn?.controllerOf],
      ['turn.checkWin', rules.turn?.checkWin],
      ['turn.nextTurn', rules.turn?.nextTurn],
      ['movement.checkMove', rules.movement?.checkMove],
      ['buildings.canBuild', rules.buildings?.canBuild],
      ['buildings.onCapture', rules.buildings?.onCapture],
    ];
    for (const [name, fn] of requiredFns) if (typeof fn !== 'function') errors.push(`Rules need function "${name}".`);
    if (!Array.isArray(rules.battle?.damageModifiers)) errors.push('Rules need a battle.damageModifiers array.');
    else for (const modifier of rules.battle.damageModifiers) {
      if (!modifier?.id || typeof modifier.apply !== 'function') errors.push('Every battle damage modifier needs an id and apply function.');
    }
    if (!rules.battle?.abilities || typeof rules.battle.abilities !== 'object') errors.push('Rules need a battle.abilities object.');
  }
  const keys = Object.keys(units);
  if (!keys.length || keys.length > 12) errors.push('A pack needs 1 to 12 units.');
  const roles = new Set(), starts = new Set();
  for (const k of keys) {
    const u = units[k];
    if (!/^[a-z][a-z0-9_]*$/i.test(k) || k in {}) errors.push(`Bad unit key "${k}".`);
    if (!u.name || !u.short) errors.push(`Unit ${k} needs a name and a short name.`);
    for (const f of ['cost', 'atk', 'hp', 'move', 'range']) if (!(u[f] > 0)) errors.push(`Unit ${k}: ${f} must be above 0.`);
    for (const t of u.traits || []) if (!allowedTraits.has(t)) errors.push(`Unit ${k}: unknown trait "${t}".`);
    if (u.role) { if (roles.has(u.role)) errors.push(`Two units have the role "${u.role}".`); roles.add(u.role); }
    for (const [side, [x, y]] of Object.entries(u.start || {})) {
      const inColumns = side === 'A' ? x === 0 || x === 1 : x === 6 || x === 7;
      if (!inColumns || !(y >= 0 && y < 6) || starts.has(`${x},${y}`)) errors.push(`Unit ${k}: bad or shared start tile.`);
      starts.add(`${x},${y}`);
    }
  }
  if (!roles.has('basic')) errors.push('One unit needs the role "basic".');
  for (const e of config.events || []) {
    if (!eventOps.includes(e.effect?.op)) errors.push(`Event ${e.id}: unknown effect.`);
    if (!e.text) errors.push(`Event ${e.id} has no text.`);
    if (!(e.weight >= 0)) errors.push(`Event ${e.id}: bad weight.`);
  }
  const regions = new Set((map.regions || []).map(r => r.id));
  if (!map.territories?.length) errors.push('The map has no territories.');
  for (const t of map.territories || []) if (!regions.has(t.region)) errors.push(`Territory ${t.id}: unknown region.`);
  if (!terrain.tiles?.p || !terrain.mix?.plain) errors.push('Terrain needs a "p" tile and a "plain" mix.');
  if (!tiles.pool?.length || !tiles.capital) errors.push('Tiles need a capital and a pool.');
  // Validate setup unit keys
  for (const step of (flow?.setupSteps || [])) {
    if (step?.unitsPerPlayer) {
      for (const k of Object.keys(step.unitsPerPlayer)) {
        if (!Object.prototype.hasOwnProperty.call(units || {}, k)) errors.push(`flow.setupSteps: unknown unit key "${k}" in unitsPerPlayer.`);
      }
    }
  }
  // Validate flow schema
  const flowErrors = validateFlow({ flow, ...config, ...map, ...tiles });
  errors.push(...flowErrors);
  errors.push(...checkBonuses(units, combat, allowedTraits));
  return errors;
}
