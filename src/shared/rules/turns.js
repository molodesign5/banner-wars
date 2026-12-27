// Turn progression, income calculation, round rollover, and win/elimination checks.

import { rulesFor } from '../packs/index.js';
import { shuffle } from '../rng.js';
import { rollEvent } from '../events.js';
import { log, meta, zero } from './helpers.js';

export function computeIncome(st, pid) {
  const R = rulesFor(st);
  const CAMPAIGN = R.campaign;
  const entries = Object.entries(st.territories);
  let base = CAMPAIGN.baseIncome;
  let owned = 0;
  let totalClaimed = 0;

  for (const [id, s] of entries) {
    if (s.owner >= 0) totalClaimed++;
    if (s.owner !== pid) continue;
    owned++;
    const info = meta(st, id);
    const delta = info?.region ? (st.modifiers.incomeDelta[info.region] || 0) : 0;
    base += Math.max(0, (info?.income ?? 1) + delta);
  }

  let bonus = 0;
  for (const r of R.regions) {
    if (r.territories.every(id => st.territories[id]?.owner === pid)) {
      bonus += r.bonus;
    }
  }

  const alive = st.players.filter(p => p.alive);
  const avg = totalClaimed / Math.max(1, alive.length);
  const catchup = owned < avg * CAMPAIGN.catchupThreshold ? CAMPAIGN.catchupBonus : 0;
  return { base, bonus, catchup, total: base + bonus + catchup };
}

export function beginTurn(st) {
  const p = st.players[st.current];
  const inc = computeIncome(st, p.id);
  p.gold += inc.total;
  for (const t of Object.values(st.territories)) {
    if (t.owner === p.id) t.locked = zero(rulesFor(st));
  }
  const extra = [
    inc.bonus ? `region bonus ${inc.bonus}` : '',
    inc.catchup ? `catch-up +${inc.catchup}` : '',
  ].filter(Boolean).join(', ');
  log(st, `Round ${st.round}: ${p.name} collects ${inc.total} gold${extra ? ` (${extra})` : ''}.`);
}

export function nextTurn(st) {
  for (let guard = 0; guard < 64; guard++) {
    st.orderIdx++;
    if (st.orderIdx >= st.order.length) {
      if (!newRound(st)) return;
    }
    const pid = st.order[st.orderIdx];
    if (!st.players[pid].alive) continue;
    st.current = pid;
    beginTurn(st);
    return;
  }
}

function newRound(st) {
  st.round++;
  if (st.round > st.settings.maxRounds) {
    endByCap(st);
    return false;
  }
  st.order = shuffle(st.rng, st.players.filter(p => p.alive).map(p => p.id));
  st.orderIdx = 0;
  st.modifiers = { storm: false, discount: 0, incomeDelta: {} };
  rollEvent(st, log);
  return true;
}

function endByCap(st) {
  const counts = st.players.map(p =>
    Object.values(st.territories).filter(t => t.owner === p.id).length);
  let best = 0;
  st.players.forEach((p, i) => {
    if (counts[i] > counts[best]) best = i;
  });
  st.winner = best;
  st.phase = 'gameover';
  log(st, `The round limit is reached. ${st.players[best].name} holds the most land and wins.`);
}

export function checkWin(st) {
  const entries = Object.values(st.territories);
  const counts = new Array(st.players.length).fill(0);
  for (const t of entries) {
    if (t.owner >= 0) counts[t.owner]++;
  }
  st.players.forEach((p, i) => {
    if (p.alive && counts[i] === 0) {
      p.alive = false;
      log(st, `${p.name} has been eliminated!`);
    }
  });
  const alive = st.players.filter(p => p.alive);
  const need = Math.ceil(entries.length * st.settings.winPct);
  const top = alive.find(p => counts[p.id] >= need);
  if (alive.length <= 1 || top) {
    const w = top || alive[0];
    st.winner = w.id;
    st.phase = 'gameover';
    log(st, `${w.name} wins the war!`);
  }
}
