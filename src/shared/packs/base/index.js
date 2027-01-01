import manifest from './manifest.json' with { type: 'json' };
import units from './units.json' with { type: 'json' };
import combat from './combat.json' with { type: 'json' };
import config from './config.json' with { type: 'json' };
import map from './map.json' with { type: 'json' };
import terrain from './terrain.json' with { type: 'json' };
import tiles from './tiles.json' with { type: 'json' };
import sprites from './sprites.json' with { type: 'json' };
import hexagones from './hexagones.json' with { type: 'json' };
import * as battle from './rules/battle.js';
import * as turn from './rules/turn.js';
import * as movement from './rules/movement.js';
import * as events from './rules/events.js';
import * as miniGames from './rules/minigames.js';
import * as buildings from './rules/buildings.js';
import { DEFAULT_HEX_POOL } from '../../tileKeys.js';

export const WOUND_THRESHOLDS = {
  stunned: 2,
  light: 4,
  serious: 6,
  critical: 8,
  killed: 10,
};

const flow = {
  setupSteps: [
    { id: 'build_map', view: 'map', order: 'snake', allowedActions: ['PLACE_HEX'], quotaPerTurn: 1, pool: { ...DEFAULT_HEX_POOL } },
    { id: 'place_units', view: 'map', order: 'snake', allowedActions: ['PLACE_INITIAL_UNIT'], quotaPerTurn: 1, unitsPerPlayer: { i: 4, c: 1 } }
  ],
  mapTurn: {
    seatOrder: 'round_robin',
    phases: [
      { id: 'buy', label: 'Recruitment', cadence: 'simultaneous', actionBudget: null, allowedActions: ['RECRUIT', 'BUILD'] },
      { id: 'move', label: 'Maneuver', cadence: 'round_robin', actionBudget: 1, allowedActions: ['MOVE'] },
      { id: 'combat', label: 'Assault', cadence: 'round_robin', actionBudget: 'all', allowedActions: ['ATTACK', 'MINIGAME_RESULT', 'MINIGAME_SKIP'] }
    ]
  },
  battleTurn: {
    seatOrder: 'alternating',
    maxRounds: 8,
    phases: [
      { id: 'battle_move', label: 'Positioning', cadence: 'alternating', actionBudget: 1, allowedActions: ['BATTLE_MOVE', 'BATTLE_PASS', 'BATTLE_RETREAT'] },
      { id: 'battle_strike', label: 'Engagement', cadence: 'alternating', actionBudget: 'all', allowedActions: ['BATTLE_ATTACK', 'BATTLE_HOLD', 'BATTLE_PASS', 'BATTLE_RETREAT'] }
    ]
  },
  classicOptions: {
    turnOrderBid: false,
    upkeepPerUnit: { infantry: 0, cavalry: 0, artillery: 0 },
    bankTradeRatio: 0,
    playerTrading: false,
    fogOfWar: 'none',
    eventCardsDeck: true,
    reinforceBonusMode: 'region_majority'
  },
  endGame: {
    conditions: [
      { type: 'territory_ratio', ratio: 0.6 },
      { type: 'last_standing' },
      { type: 'max_rounds', rounds: 80 },
      { type: 'victory_points', target: 18 }
    ]
  },
};

export default {
  data: { manifest, units, combat, config, map, terrain, tiles, sprites, hexagones, flow, WOUND_THRESHOLDS },
  rules: { battle, turn, movement, events, miniGames, buildings, ai: { fortressFactor: 1.35 } },
};
