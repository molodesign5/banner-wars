import base from '../base/index.js';
import manifest from './manifest.json' with { type: 'json' };

export default {
  data: { ...base.data, manifest, flow: {
    setupSteps: [
      { id: 'build_map', view: 'map', order: 'snake', allowedActions: ['PLACE_HEX'], quotaPerTurn: 1, pool: { plain: 7, forest: 5, hill: 4, river: 3, railway: 3, fortress: 2 } },
      { id: 'place_units', view: 'map', order: 'snake', allowedActions: ['PLACE_INITIAL_UNIT'], quotaPerTurn: 1, unitsPerPlayer: { infantry: 4, cavalry: 1 } }
    ],
    mapTurn: base.data.flow.mapTurn,
    battleTurn: base.data.flow.battleTurn,
  } },
  rules: { ...base.rules },
};
