import base from '../base/index.js';
import { DEFAULT_HEX_POOL } from '../../tileKeys.js';
import manifest from './manifest.json' with { type: 'json' };

export default {
  data: { ...base.data, manifest, flow: {
    setupSteps: [
      { id: 'build_map', view: 'map', order: 'snake', allowedActions: ['PLACE_HEX'], quotaPerTurn: 1, pool: { ...DEFAULT_HEX_POOL } },
      { id: 'place_units', view: 'map', order: 'snake', allowedActions: ['PLACE_INITIAL_UNIT'], quotaPerTurn: 1, unitsPerPlayer: { i: 4, c: 1 } }
    ],
    mapTurn: base.data.flow.mapTurn,
    battleTurn: base.data.flow.battleTurn,
  } },
  rules: { ...base.rules },
};
