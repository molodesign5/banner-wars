import { REGIONS, UNIT_KEYS, EVENTS, EVENT_CHANCE } from './data.ts';
import type { EventId, RegionKey, UnitCounts, UnitKey } from './data.ts';
import { rnd, pick } from './rng.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export interface RngState {
  s: number;
}

export interface EventPlayer {
  id: number;
  name: string;
  alive: boolean;
}

export interface EventTerritoryState {
  owner: number;
  name?: string;
  units: UnitCounts;
  locked: UnitCounts;
}

export interface ActiveEvent {
  id: EventId;
  title: string;
  text: string;
}

export interface EventGameState {
  rng: RngState;
  players: EventPlayer[];
  territories: Record<string, EventTerritoryState>;
  event: ActiveEvent | null;
  modifiers: {
    storm: boolean;
    discount: number;
    incomeDelta: Partial<Record<RegionKey, number>>;
  };
}

export type EventEffectFn = (st: EventGameState) => string | null;

// ------------------------------------------------------------------------------------------------
// Helpers & Event Effects
// ------------------------------------------------------------------------------------------------
const total = (u: UnitCounts): number => u.i + u.c + u.a;
const pn = (st: EventGameState, id: number): string =>
  id < 0 ? 'Neutral forces' : st.players[id].name;

function allTerritories(st: EventGameState): Array<EventTerritoryState & { id: string; name: string }> {
  return Object.entries(st.territories).map(([id, s]) => ({
    ...s,
    id,
    name: s.name ?? id,
  }));
}

export function removeUnits(t: EventTerritoryState, n: number): void {
  let left = n;
  for (const k of ['i', 'a', 'c'] as const) {
    const take = Math.min(left, t.units[k]);
    t.units[k] -= take;
    left -= take;
  }
  for (const k of UNIT_KEYS) {
    t.locked[k] = Math.min(t.locked[k], t.units[k]);
  }
}

export const EFFECTS: Readonly<Record<EventId, EventEffectFn>> = {
  raiders(st) {
    const c = allTerritories(st).filter(t => t.owner >= 0 && total(t.units) >= 3);
    if (!c.length) return null;

    const t = pick(st.rng, c);
    const s = st.territories[t.id];
    const tot = total(s.units);
    const kill = Math.min(tot - 1, Math.max(1, Math.floor(tot * 0.3)));
    removeUnits(s, kill);
    return `Ashland Reavers hit ${t.name}; ${pn(st, s.owner)} loses ${kill} units.`;
  },

  harvest(st) {
    const r = pick(st.rng, REGIONS);
    st.modifiers.incomeDelta[r.id] = (st.modifiers.incomeDelta[r.id] ?? 0) + 1;
    return `${r.name} enjoys a Golden Tithe: +1 income per territory this round.`;
  },

  drought(st) {
    const r = pick(st.rng, REGIONS);
    st.modifiers.incomeDelta[r.id] = (st.modifiers.incomeDelta[r.id] ?? 0) - 1;
    return `Blighted Fields strike ${r.name}: \u22121 income per territory this round.`;
  },

  deserters(st) {
    const list = allTerritories(st);
    const alive = st.players.filter(p => p.alive);
    if (!alive.length) return null;

    const tot = (id: number): number =>
      list.reduce((n, t) => n + (t.owner === id ? total(t.units) : 0), 0);

    let top = alive[0];
    for (const p of alive) {
      if (tot(p.id) > tot(top.id)) top = p;
    }

    const mine = list.filter(t => t.owner === top.id);
    if (!mine.length) return null;

    let big = mine[0];
    for (const t of mine) {
      if (total(t.units) > total(big.units)) big = t;
    }

    const s = st.territories[big.id];
    const n = total(s.units);
    const kill = Math.min(n - 1, Math.max(1, Math.floor(n * 0.1)));
    if (kill <= 0) return null;

    removeUnits(s, kill);
    return `Broken Oaths at ${big.name}: ${top.name} loses ${kill} units.`;
  },

  merchant(st) {
    st.modifiers.discount = 1;
    return 'A Guild Caravan arrives: recruiting costs 1 less per unit this round.';
  },

  storm(st) {
    st.modifiers.storm = true;
    return 'An Iron Tempest rolls in: Lancers cannot move or attack this round.';
  },

  relief(st) {
    const list = allTerritories(st);
    const alive = st.players.filter(p => p.alive);
    if (!alive.length) return null;

    const cnt = (p: EventPlayer): number => list.filter(t => t.owner === p.id).length;
    const min = Math.min(...alive.map(cnt));
    const p = pick(st.rng, alive.filter(x => cnt(x) === min));
    const mine = list.filter(t => t.owner === p.id);
    if (!mine.length) return null;

    const t = pick(st.rng, mine);
    st.territories[t.id].units.i += 3;
    return `Sworn Levy rallies to ${p.name}: +3 Shieldbearers appear in ${t.name}.`;
  },
};

export function rollEvent(
  st: EventGameState,
  logFn?: (st: EventGameState, msg: string) => void
): void {
  st.event = null;
  if (rnd(st.rng) > EVENT_CHANCE) return;

  const sum = EVENTS.reduce((s, e) => s + e.weight, 0);
  let r = rnd(st.rng) * sum;
  let ev = EVENTS[EVENTS.length - 1];

  for (const e of EVENTS) {
    r -= e.weight;
    if (r < 0) {
      ev = e;
      break;
    }
  }

  const text = EFFECTS[ev.id](st);
  if (!text) return;

  st.event = { id: ev.id, title: ev.title, text };
  if (typeof logFn === 'function') {
    logFn(st, `Event \u2014 ${ev.title}: ${text}`);
  }
}
