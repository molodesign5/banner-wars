// DOM rendering helpers for the battle sidebar panel and post-battle result overlay.

import * as B from '../../shared/battle.js';
import { rulesFor } from '../../shared/packs/index.js';
import { esc } from './constants.js';

const chipStyle = kind => kind === 'bonus'
  ? 'background:rgba(24,92,54,0.85);color:#e9f9ef;'
  : 'background:rgba(128,38,34,0.85);color:#fdeceb;';

const renderChip = (text, kind, title = '') =>
  `<span class="mod-chip" ${title ? `title="${esc(title)}"` : ''} style="display:inline-block;padding:1px 5px;margin:1px 3px 1px 0;border-radius:4px;font-size:11px;font-weight:700;${chipStyle(kind)}">${esc(text)}</span>`;

function battleLevelChips(b) {
  const R = rulesFor(b);
  const MODS = R.combat.modifiers;
  const chips = [];

  if (b.fortress && MODS.fortressDefMult && Math.abs(MODS.fortressDefMult - 1) >= 1e-6) {
    const pct = Math.round((MODS.fortressDefMult - 1) * 100);
    chips.push(renderChip(
      `FORT DMG ${pct > 0 ? '+' : ''}${pct}%`,
      MODS.fortressDefMult < 1 ? 'bonus' : 'malus',
      'Fortress cover (defenders)',
    ));
  }

  for (const [side, effects] of [['A', b.attackerEffects], ['D', b.defenderEffects]]) {
    const sideLabel = b.names[side];
    for (const [field, tag, isAtk] of [['atkMult', 'ATK', true], ['defMult', 'DMG', false]]) {
      const mult = effects?.[field] ?? 1;
      if (Math.abs(mult - 1) < 1e-6) continue;
      const pct = Math.round((mult - 1) * 100);
      const isBonus = isAtk ? mult > 1 : mult < 1;
      chips.push(renderChip(
        `${tag} ${pct > 0 ? '+' : ''}${pct}%`,
        isBonus ? 'bonus' : 'malus',
        `${sideLabel} site effect`,
      ));
    }
  }

  return chips.length ? `<div class="b-mods">${chips.join('')}</div>` : '';
}

function previewSummaryHtml(preview) {
  if (!preview) return '';
  if (preview.attack) {
    const hit = preview.attack;
    const dmg = Math.round(hit.total * 10) / 10;
    const pills = hit.factors
      .map(f => renderChip(`${f.label} ${f.pct > 0 ? '+' : ''}${f.pct}%`, f.kind))
      .join('');
    const back = preview.counter
      ? ` · Counter ~${Math.round(preview.counter.total * 10) / 10}`
      : '';
    return `<div class="b-preview"><b>~${dmg} dmg ±${preview.spread}%</b>${back}${pills ? `<div>${pills}</div>` : ''}</div>`;
  }
  if (preview.moveCost !== undefined) {
    const pills = (preview.tileBadges ?? [])
      .map(t => renderChip(`${t.label} (${t.short})`, t.kind))
      .join('');
    return `<div class="b-preview"><b>Move: ${preview.moveCost} MP</b><div>${pills}</div></div>`;
  }
  if (preview.tileBadges?.length) {
    const pills = preview.tileBadges
      .map(t => renderChip(`${t.label} (${t.short})`, t.kind))
      .join('');
    return `<div class="b-preview">${pills}</div>`;
  }
  return '';
}

export function renderBattlePanel(root, b, vm, selId, units, preview = null) {
  const color = side => vm.colors[side];
  const tname = vm.territoryName || b.territory;
  const nameA = esc(b.names.A);
  const nameD = esc(b.names.D);

  root.querySelector('#bTitle').innerHTML =
    `<span class="dot" style="background:${color('A')}"></span>${nameA} <em>attacks</em> <span class="dot" style="background:${color('D')}"></span>${nameD}`;

  const turnName = b.turn === 'A' ? b.names.A : b.names.D;
  const flowPhase = b.cursor && b.battleFlow?.phases?.[b.cursor.phaseIndex];
  const isStrike = flowPhase && ((flowPhase.id === 'battle_strike') || ((flowPhase.allowedActions || []).includes('BATTLE_ATTACK') && !(flowPhase.allowedActions || []).includes('BATTLE_MOVE')));
  const remainingStacks = isStrike ? (b.stacks || []).filter(s => s.hp > 0 && !(b.activatedStacks || []).includes(s.id)).length : null;
  const flowBudget = flowPhase
    ? (isStrike ? `${remainingStacks} stacks left` : (flowPhase.actionBudget === 'all' || flowPhase.actionBudget == null ? 'Unlimited' : `${Math.max(0, flowPhase.actionBudget - b.cursor.actionsUsed)} / ${flowPhase.actionBudget}`))
    : null;
  const extras = [b.terrain, b.fortress ? 'fortress' : ''].filter(Boolean).join(', ');
  root.querySelector('#bInfo').innerHTML =
    `<div><b>${esc(tname)}</b> (${esc(extras)})</div>
     ${battleLevelChips(b)}
     <div>Round <b>${Math.min(b.round, b.maxRounds)}</b> of ${b.maxRounds}</div>
     <div class="turnline"><span class="dot" style="background:${color(b.turn)}"></span><b>${esc(turnName)}</b>\u2019s turn${vm.human || vm.waiting ? '' : ' (computer)'}</div>
     ${flowPhase ? `<div class="turnline">Round ${Math.min(b.round, b.maxRounds)} • <b>${esc(flowPhase.label || flowPhase.id)}</b> • ${isStrike ? '1 strike / turn' : esc(flowBudget) + ' actions'} • ${esc(flowBudget)}</div>` : ''}
     ${previewSummaryHtml(preview)}`;

  const card = s => {
    const canAct = s.side === b.turn && !s.attacked;
    const mark = canAct ? (s.moved ? 'moved · action left' : 'action left') : (s.side === b.turn ? 'spent' : '');
    const tileChips = B.tileModifiers(b, s.x, s.y)
      .map(t => renderChip(t.short, t.kind, t.label))
      .join('');
    const name = esc(units[s.type].name);
    return `<div class="bcard ${s.id === selId ? 'sel' : ''} ${canAct ? 'can-act' : ''}" data-stack="${esc(s.id)}">
      <div class="bcard-top">
        <span class="dot" style="background:${color(s.side)}"></span>
        <span class="bcard-name">${name} ×${B.count(s)}</span>
        <span class="bcard-hp">${Math.ceil(s.hp)}/${s.n0 * s.unitHp} hp</span>
        <span class="bcard-state">${esc(mark)}</span>
        ${tileChips ? `<span class="b-mods">${tileChips}</span>` : ''}
        <button type="button" class="icard" data-stack="${esc(s.id)}" aria-label="Unit details for ${name}">i</button>
      </div>
    </div>`;
  };
  root.querySelector('#bStacks').innerHTML = b.stacks.filter(s => s.hp > 0).map(card).join('');
  root.querySelector('#bLog').innerHTML = b.log.slice(-7).map(l => `<div>${esc(l)}</div>`).join('');

  const human = vm.human;
  root.querySelector('#bEnd').textContent = b.flowManaged ? 'End phase' : 'End turn';
  root.querySelector('#bEnd').disabled = !human;
  root.querySelector('#bAuto').disabled = !human || !!vm.noAuto;
  root.querySelector('#bRetreat').disabled = !(human && b.turn === 'A');

  const selStack = selId ? B.getStack(b, selId) : null;
  const rangedHint = units[selStack?.type]?.range > 1 ? ' Orange hexes: attack range.' : '';
  root.querySelector('#bHint').textContent = human
    ? (selId
        ? `Tap a card to select its unit. Blue hexes: move. Click a ringed enemy to attack (dashed ring: move, then attack).${rangedHint}`
        : 'Tap a card to select one of your units; the info dot expands unit details. Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.')
    : vm.waiting || 'The computer is playing\u2026';
}

export function renderBattleResult(root, b, vm, units) {
  root.querySelector('.battle-wrap').hidden = false;
  root.querySelector('#bResult').hidden = false;

  const outcome = b.result.outcome;
  const title = outcome === 'A'
    ? `${b.names.A} win`
    : outcome === 'D'
      ? `${b.names.D} hold`
      : outcome === 'retreat'
        ? `${b.names.A} retreat`
        : 'Battle ends in a draw';

  root.querySelector('#bResultTitle').textContent = title;
  root.querySelector('#bResultSummary').textContent = `Battle for ${vm.territoryName}.`;
  root.querySelector('#bResultDefender').textContent = `Defender: ${b.names.D}.`;
  root.querySelector('#bResultLand').textContent = `Land lost: ${outcome === 'A' ? 'Yes — captured by the attackers.' : 'No — held by the defender.'}`;

  const army = side => {
    const survivors = B.survivors(b, side);
    const label = Object.entries(survivors)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${units[k].name.toLowerCase()}`)
      .join(', ') || 'none';
    return `<p><strong>${esc(b.names[side])}:</strong> ${esc(label)} remaining</p>`;
  };
  root.querySelector('#bResultArmies').innerHTML = army('A') + army('D');
}
