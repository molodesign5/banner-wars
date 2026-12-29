import base from '../base/index.js';
import manifest from './manifest.json' with { type: 'json' };
import buildingsData from './buildings.json' with { type: 'json' };
import * as buildings from './rules/buildings.js';

export default {
  data: { ...base.data, manifest, buildings: buildingsData },
  rules: { ...base.rules, buildings },
};
