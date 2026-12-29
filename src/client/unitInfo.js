// Unit characteristics with bonuses and maluses, read from the pack.
import { ignoredModifiers } from '../shared/bonuses.js';

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = m => `${m > 1 ? '+' : ''}${Math.round((m - 1) * 100)}%`;

/** List of [text, 'good' | 'bad' | ''] for one unit, seen from that unit. */
export function unitFacts(R, k) {
  const u = R.units[k], mods = R.combat.modifiers, traits = u.traits || [];
  const out = [[`Cost ${u.cost} · Attack ${u.atk} · HP ${u.hp} · Move ${u.move} · Range ${u.range}`, '']];
  const dealt = (m, text) => { if (m !== 1) out.push([`Deals ${pct(m)} ${text}`, m > 1 ? 'good' : 'bad']); };
  const taken = (m, text) => { if (m !== 1) out.push([`Takes ${pct(m)} ${text}`, m < 1 ? 'good' : 'bad']); };
  if (traits.length) out.push([`Traits: ${traits.join(', ')}`, '']);
  if (u.damage) out.push([`Damage: ${Object.entries(u.damage).map(([t, s]) => `${Math.round(s * 100)}% ${t}`).join(', ')}`, '']);
  for (const o of R.unitKeys) {
    dealt(R.combat.matchup[k]?.[o] ?? 1, `vs ${R.units[o].name}`);
    taken(R.combat.matchup[o]?.[k] ?? 1, `from ${R.units[o].name}`);
  }
  for (const [t, m] of Object.entries(u.resist || {})) taken(m, `from ${t} damage`);
  if (traits.includes('charge')) dealt(mods.cavalryChargeMult, `after charging ${mods.cavalryChargeMinDist}+ hexes`);
  if (traits.includes('weakInMelee')) dealt(mods.artilleryMeleeMult, 'in melee');
  const ignored = [...ignoredModifiers(R, { type: k })];
  if (ignored.length) out.push([`Ignores: ${ignored.join(', ')}`, 'good']);
  for (const [id, b] of Object.entries(R.combat.bonuses || {})) {
    const when = Object.entries(b.when || {});
    for (const side of ['attacker', 'defender']) {
      const mine = when.filter(([c]) => c === `${side}Unit` || c === `${side}Trait` || (side === 'attacker' && c === 'damageType'));
      const fits = mine.every(([c, v]) => c === 'damageType' ? (u.damage || { physical: 1 })[v] > 0 : c.endsWith('Unit') ? v === k : traits.includes(v));
      if (!mine.length || !fits) continue;
      const rest = when.filter(w => !mine.includes(w)).map(([c, v]) => `${c} ${v}`).join(', ');
      const text = `(${b.label || id}${rest ? `, when ${rest}` : ''})`;
      (side === 'attacker' ? dealt : taken)(b.mult, text);
    }
  }
  return out;
}

/** Plain text for hover popups (title attribute). */
export const unitSummary = (R, k) => [R.units[k].name, ...unitFacts(R, k).map(f => f[0])].join('\n');

// Panels are re-rendered often, so remember which drop-downs are open.
const open = new Set();
if (typeof document !== 'undefined') {
  document.addEventListener('toggle', e => {
    const id = e.target.dataset?.unitInfo;
    if (id) open[e.target.open ? 'add' : 'delete'](id);
  }, true);
}

export function unitDetails(R, k, id) {
  const colour = { good: '#8be2a7', bad: '#ff9f96', '': 'inherit' };
  const rows = unitFacts(R, k).map(([t, kind]) => `<div style="color:${colour[kind]}">${esc(t)}</div>`).join('');
  return `<details data-unit-info="${esc(id)}" style="font-size:12px" ${open.has(id) ? 'open' : ''}>
    <summary title="${esc(unitSummary(R, k))}" style="cursor:pointer">${esc(R.units[k].name)} details</summary>${rows}</details>`;
}
