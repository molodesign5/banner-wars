import base from '../base/index.js';
import manifest from './manifest.json' with { type: 'json' };

export default {
  data: { ...base.data, manifest, flow: {
    setupSteps: [
      { id: 'build_map', view: 'map', order: 'snake', allowedActions: ['PLACE_HEX'], quotaPerTurn: 1, pool: { plain: 7, forest: 5, hill: 4, river: 3, railway: 3, fortress: 2 } },
      { id: 'place_units', view: 'map', order: 'snake', allowedActions: ['PLACE_INITIAL_UNIT'], quotaPerTurn: 1, unitsPerPlayer: { infantry: 4, cavalry: 1 } }
    ],
    mapTurn: {
      seatOrder: 'round_robin',
      phases: [
        { id: 'buy', label: 'Recruitment', cadence: 'simultaneous', actionBudget: null, allowedActions: ['RECRUIT', 'BUILD', 'TRADE_BANK'] },
        { id: 'move', label: 'Maneuver', cadence: 'round_robin', actionBudget: 1, allowedActions: ['MOVE'] },
        { id: 'combat', label: 'Assault', cadence: 'round_robin', actionBudget: 'all', allowedActions: ['ATTACK', 'PLAY_MINIGAME', 'SKIP_MINIGAME'] }
      ]
    },
    battleTurn: {
      seatOrder: 'alternating',
      maxRounds: 8,
      phases: [
        { id: 'battle_move', label: 'Positioning', cadence: 'alternating', actionBudget: 1, allowedActions: ['BATTLE_MOVE', 'BATTLE_PASS', 'BATTLE_RETREAT'] },
        { id: 'battle_strike', label: 'Engagement', cadence: 'alternating', actionBudget: 'all', allowedActions: ['BATTLE_ATTACK', 'BATTLE_PASS', 'BATTLE_RETREAT'] }
      ]
    },
    classicOptions: {
      turnOrderBid: false,
      upkeepPerUnit: { infantry: 0, cavalry: 0, artillery: 0 },
      bankTradeRatio: 4,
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
        { type: 'victory_points', target: 10 }
      ],
      scoring: [
        { metric: 'territories', weight: 1 },
        { metric: 'fortresses', weight: 2 },
        { metric: 'buildings', weight: 1 },
        { metric: 'gold_per', divisor: 10, weight: 1 }
      ],
      tieBreakers: ['victory_points', 'territories', 'total_units', 'gold']
    }
  } },
  rules: { ...base.rules },
};
