import { rulesFor } from './packs/index.js';
import { rndInt } from './rng.js';
import * as B from './battle.js';
import { simulate, rewardOf, cleanInputs } from './minigames.js';

import { total, fmtUnits, territoryTraits } from './rules/helpers.js';

const pn = (st, id) => (id < 0 ? 'Neutral forces' : st.players[id].name);

export function createCombatFlow({ log, checkWin, meta, formatUnits = fmtUnits }) {
  const checkGameWin = checkWin || (st => rulesFor(st).rules.turn.checkWin(st));
  const nameOf = (st, id) => meta(st, id)?.name ?? id;

  function capture(st, units) {
    const pd = st.pending;
    const T = st.territories[pd.to];
    const prev = T.owner;
    T.owner = pd.attacker;
    T.units = { ...units };
    T.locked = { ...units };
    const buildRules = rulesFor(st).rules?.buildings;
    if (buildRules?.onCapture && Object.prototype.hasOwnProperty.call(T, 'buildings')) {
      T.buildings = buildRules.onCapture({ territory: T, rng: st.rng, defs: rulesFor(st).buildings || rulesFor(st).data?.buildings || {} });
    }
    log(st, `${st.players[pd.attacker].name} captures ${nameOf(st, pd.to)}${prev >= 0 ? ` from ${pn(st, prev)}` : ''}.`);
    st.pending = null;
    st.battle = null;
    st.pendingMinigame = null;
    st.phase = 'main';
    checkGameWin(st);
  }

  function startBattle(st) {
    const pd = st.pending;
    const T = st.territories[pd.to];
    const targetMeta = territoryTraits(st, pd.to);
    const attackerMeta = territoryTraits(st, pd.from);
    const b = B.createBattle({
      pack: rulesFor(st).id,
      attacker: pd.units,
      defender: T.units,
      terrain: targetMeta.terrain,
      fortress: targetMeta.fortress,
      attackerEffects: attackerMeta.effects,
      defenderEffects: targetMeta.effects,
      seed: rndInt(st.rng, 2 ** 31),
      attHpMult: pd.attHpMult,
      defHpMult: pd.defHpMult,
      attackerId: pd.attacker,
      defenderId: T.owner,
      diceSplitMode: st.settings?.diceSplitMode,
      territory: pd.to,
      from: pd.from,
      names: { A: st.players[pd.attacker].name, D: pn(st, T.owner) },
    });
    st.battle = b;
    if (st.settings.battleMode === 'auto') {
      const before = { A: total(pd.units), D: total(T.units) };
      B.autoResolve(b);
      const sa = B.survivors(b, 'A');
      const sd = B.survivors(b, 'D');
      log(
        st,
        `Battle at ${nameOf(st, pd.to)} resolved automatically: attackers lose ${before.A - total(sa)}, defenders lose ${before.D - total(sd)}.`
      );
      finishBattle(st);
      return;
    }
    st.phase = 'battle';
  }

  function finishBattle(st) {
    const b = st.battle;
    const pd = st.pending;
    const T = st.territories[pd.to];
    const F = st.territories[pd.from];
    const sa = B.survivors(b, 'A');
    const sd = B.survivors(b, 'D');
    const out = b.result.outcome;
    if (out === 'A') {
      log(st, `Victory for ${b.names.A} at ${nameOf(st, pd.to)}.`);
      capture(st, sa);
    } else {
      T.units = sd;
      const R = rulesFor(st);
      for (const k of R.unitKeys) T.locked[k] = Math.min(T.locked[k], T.units[k]);
      if (out === 'D') {
        log(st, `${b.names.D} hold ${nameOf(st, pd.to)}; the attackers are destroyed.`);
      } else {
        for (const k of R.unitKeys) {
          F.units[k] += sa[k];
          F.locked[k] += sa[k];
        }
        log(st, `${b.names.A} fall back to ${nameOf(st, pd.from)} with ${formatUnits(sa, R)}.`);
      }
      st.pending = null;
      st.phase = 'main';
      checkGameWin(st);
    }
    // In auto mode no battle is played on screen, so skip the result screen and
    // leave the phase reached by normal combat resolution (main/gameover/minigame).
    if (st.settings?.battleMode === 'auto') {
      st.battle = null;
      st.battleResultReturn = null;
      return;
    }
    // Keep the completed battle available to the result screen. Closing it restores
    // the phase reached by normal combat resolution, including game over.
    st.battleResultReturn = st.phase;
    st.battle = b;
    st.phase = 'battleResult';
  }

  function advanceAttack(st) {
    const pd = st.pending;
    if (pd.queue.length) {
      st.phase = 'minigame';
      st.pendingMinigame = {
        game: pd.queue[0],
        seed: rndInt(st.rng, 2 ** 31),
        player: pd.attacker,
      };
      return;
    }
    st.pendingMinigame = null;
    if (pd.instant) {
      capture(st, pd.units);
      return;
    }
    startBattle(st);
  }

  function doMinigame(st, a, skip) {
    if (st.phase !== 'minigame') return 'No mini-game is waiting.';
    const mg = st.pendingMinigame;
    const pd = st.pending;
    const me = st.players[pd.attacker];
    if (skip) {
      log(st, `${me.name} skips ${mg.game === 'rail' ? 'Caravan Raid' : 'Citadel Raid'}.`);
    } else {
      const inputs = cleanInputs(a.inputs);
      if (!inputs) return 'Invalid input log.';
      const res = simulate(mg.game, mg.seed, inputs);
      const mgRules = rulesFor(st).rules?.miniGames;
      const def = mgRules?.games?.[mg.game];
      const rw = def ? def.apply({ result: res }) : rewardOf(mg.game, res);
      const tier = rw.tier;
      if (mg.game === 'rail') {
        const defOwner = st.territories[pd.to].owner;
        let stolen = 0;
        if (defOwner >= 0) {
          stolen = Math.min(rw.gold, st.players[defOwner].gold);
          st.players[defOwner].gold -= stolen;
        }
        me.gold += rw.gold;
        log(
          st,
          `Caravan Raid (${tier}): ${me.name} seizes ${rw.gold} gold${stolen ? `, ${stolen} of it from ${pn(st, defOwner)}` : ''}.`
        );
      } else if (rw.instant) {
        pd.instant = true;
        log(st, 'Citadel Raid (perfect): the gates are opened from inside!');
      } else if (rw.defHpMult < 1) {
        pd.defHpMult = rw.defHpMult;
        log(st, 'Citadel Raid (good): the garrison is shaken (\u221230% strength).');
      } else {
        pd.attHpMult = rw.attHpMult;
        log(st, 'Citadel Raid (failed): the raiders are battered (\u221215% strength).');
      }
    }
    pd.queue.shift();
    if (pd.instant) pd.queue = [];
    st.pendingMinigame = null;
    advanceAttack(st);
    return null;
  }

  function doBattle(st, a) {
    if (a.type === 'BATTLE_RESULT_CLOSE') {
      if (st.phase !== 'battleResult') return 'No battle result is waiting.';
      st.phase = st.battleResultReturn || 'main';
      st.battleResultReturn = null;
      st.battle = null;
      return null;
    }
    if (st.phase !== 'battle') return 'No battle is in progress.';
    const b = st.battle;
    let err = null;
    switch (a.type) {
      case 'BATTLE_MOVE': err = B.perform(b, { type: 'move', stack: a.stack, x: a.x, y: a.y }); break;
      case 'BATTLE_ATTACK': {
        const isHumanControlled = a.by != null && a.by >= 0 && !st.players?.[a.by]?.ai;
        err = B.perform(b, {
          type: 'attack',
          stack: a.stack,
          target: a.target,
          ...(a.attackDice !== undefined ? { attackDice: a.attackDice } : {}),
          ...(a.defenseDice !== undefined ? { defenseDice: a.defenseDice } : {}),
          isHumanControlled,
        });
        break;
      }
      case 'BATTLE_HOLD': err = B.perform(b, { type: 'hold', stack: a.stackId ?? a.stack }); break;
      case 'BATTLE_END_TURN': err = B.perform(b, { type: 'end' }); break;
      case 'BATTLE_PASS': err = B.perform(b, { type: 'end' }); break;
      case 'BATTLE_RETREAT': err = B.perform(b, { type: 'retreat' }); break;
      case 'BATTLE_AUTO': B.autoResolve(b); break;
    }
    if (err) return err;
    if (b.result) finishBattle(st);
    return null;
  }

  return { advanceAttack, doMinigame, startBattle, doBattle, finishBattle };
}
