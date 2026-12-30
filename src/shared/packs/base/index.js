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
import { baseFlowDefaults } from '../../engine/flowCursor.js';

export default {
  data: { manifest, units, combat, config, map, terrain, tiles, sprites, hexagones, flow: baseFlowDefaults() },
  rules: { battle, turn, movement, events, miniGames, buildings, ai: { fortressFactor: 1.35 } },
};
