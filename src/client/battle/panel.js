// DOM rendering helpers for the battle sidebar panel and post-battle result overlay.

import { UNITS } from '../../shared/data.js';
import * as B from '../../shared/battle.js';
import { esc } from './constants.js';

export function renderBattlePanel(root, b, vm, selId) {
  const color = side => vm.colors[side];
  const tname = vm.territoryName || b.territory;
  const nameA = esc(b.names.A);
  const nameD = esc(b.names.D);

  root.querySelector('#bTitle').innerHTML =
    `<span class="dot" style="background:${color('A')}"></span>${nameA} <em>attacks</em> <span class="dot" style="background:${color('D')}"></span>${nameD}`;

  const turnName = b.turn === 'A' ? b.names.A : b.names.D;
  const extras = [b.terrain, b.fortress ? 'fortress' : ''].filter(Boolean).join(', ');
  root.querySelector('#bInfo').innerHTML =
    `<div><b>${esc(tname)}</b> (${esc(extras)})</div>
     <div>Round <b>${Math.min(b.round, b.maxRounds)}</b> of ${b.maxRounds}</div>
     <div class="turnline"><span class="dot" style="background:${color(b.turn)}"></span><b>${esc(turnName)}</b>\u2019s turn${vm.human || vm.waiting ? '' : ' (computer)'}</div>`;

  const row = s => {
    const canAct = s.side === b.turn && !s.attacked;
    const mark = canAct ? (s.moved ? 'moved · action left' : 'action left') : s.side === b.turn ? 'spent' : '';
    return `<div class="srow ${s.id === selId ? 'sel' : ''} ${canAct ? 'can-act' : ''}"><span class="dot" style="background:${color(s.side)}"></span>${UNITS[s.type].name} \u00d7${B.count(s)} <small>${Math.ceil(s.hp)}/${s.n0 * B.unitHp(s.type)} hp ${mark}</small></div>`;
  };
  root.querySelector('#bStacks').innerHTML = b.stacks.filter(s => s.hp > 0).map(row).join('');
  root.querySelector('#bLog').innerHTML = b.log.slice(-7).map(l => `<div>${esc(l)}</div>`).join('');

  const human = vm.human;
  root.querySelector('#bEnd').disabled = !human;
  root.querySelector('#bAuto').disabled = !human || !!vm.noAuto;
  root.querySelector('#bRetreat').disabled = !(human && b.turn === 'A');

  const selStack = selId ? B.getStack(b, selId) : null;
  const rangedHint = UNITS[selStack?.type]?.range > 1 ? ' Orange tiles: attack range.' : '';
  root.querySelector('#bHint').textContent = human
    ? (selId
        ? `Blue tiles: move. Click a ringed enemy to attack (dashed ring: move, then attack).${rangedHint}`
        : 'Select one of your units. Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.')
    : vm.waiting || 'The computer is playing\u2026';
}

export function renderBattleResult(root, b, vm) {
  root.querySelector('.battle-wrap').hidden = true;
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
      .map(([k, n]) => `${n} ${UNITS[k].name.toLowerCase()}`)
      .join(', ') || 'none';
    return `<p><strong>${esc(b.names[side])}:</strong> ${esc(label)} remaining</p>`;
  };
  root.querySelector('#bResultArmies').innerHTML = army('A') + army('D');
}
