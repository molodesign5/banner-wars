// Mini-game triggers and rewards for the base pack.

import { tierOf } from '../../../minigames.js';

// Order = play order.
/** @type {{ game: string, when: (t: any) => boolean }[]} */
export const triggers = [
  { game: 'rail', when: t => t.railway },
  { game: 'citadel', when: t => t.fortress },
];

// `apply({ result })` turns a simulated result into the reward values the
// engine applies (gold for rail, instant capture / strength multipliers for citadel).
/** @type {Record<string, { title: string, apply: (ctx: any) => any }>} */
export const games = {
  rail: {
    title: 'Rail Dash',
    apply({ result }) {
      const tier = tierOf(result);
      if (tier === 'perfect') return { tier, gold: 8, text: '8 gold from the supply train' };
      if (tier === 'good') return { tier, gold: 5, text: '5 gold from the supply train' };
      const gold = Math.floor(result.progress * 4);
      return { tier, gold, text: `${gold} gold from the supply train` };
    },
  },
  citadel: {
    title: 'Citadel Raid',
    apply({ result }) {
      const tier = tierOf(result);
      if (tier === 'perfect') return { tier, instant: true, defHpMult: 1, attHpMult: 1, text: 'the fortress falls at once (no battle)' };
      if (tier === 'good') return { tier, instant: false, defHpMult: 0.7, attHpMult: 1, text: 'defenders start at 70% strength' };
      return { tier, instant: false, defHpMult: 1, attHpMult: 0.85, text: 'attackers start at 85% strength' };
    },
  },
};
