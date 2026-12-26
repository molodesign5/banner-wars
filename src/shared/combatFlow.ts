import { UNIT_KEYS } from './data.ts';
import { rndInt } from './rng.ts';
import * as B from './battle.ts';
import type { BattleState, UnitCounts, UnitKey, RngState } from './battle.ts';
import { simulate, rewardOf, cleanInputs } from './minigames.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type GamePhase = 'main' | 'battle' | 'minigame' | 'gameover';
export type MinigameType = 'rail' | 'citadel';

export interface Player {
  id: number;
  name: string;
  gold: number;
}

export interface TerritoryMeta {
  name?: string;
  terrain: string;
  fortress?: boolean;
}

export interface TerritoryState {
  owner: number;
  units: UnitCounts;
  locked: UnitCounts;
}

export interface PendingAttack {
  attacker: number;
  from: string;
  to: string;
  units: UnitCounts;
  queue: MinigameType[];
  instant?: boolean;
  attHpMult?: number;
  defHpMult?: number;
}

export interface CombatGameState {
  phase: GamePhase;
  rng: RngState;
  players: Player[];
  territories: Record<string, TerritoryState>;
  pending: PendingAttack | null;
  battle: BattleState | null;
  pendingMinigame: {
    game: MinigameType;
    seed: number;
    player: number;
  } | null;
  settings: {
    battleMode: 'manual' | 'auto';
  };
}

export type CombatBattleAction =
  | { type: 'BATTLE_MOVE'; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; stack: string }
  | { type: 'BATTLE_END_TURN' | 'BATTLE_RETREAT' | 'BATTLE_AUTO' };

export interface MinigameResultAction {
  inputs: unknown;
}

export interface CombatFlowDeps {
  log: (st: CombatGameState, msg: string) => void;
  checkWin: (st: CombatGameState) => void;
  meta: (st: CombatGameState, id: string) => TerritoryMeta;
  formatUnits?: (u: UnitCounts) => string;
}

// ------------------------------------------------------------------------------------------------
// Helpers & Combat Flow Factory
// ------------------------------------------------------------------------------------------------
const total = (u: UnitCounts): number => u.i + u.c + u.a;

const fmtUnits = (u: UnitCounts): string =>
  (UNIT_KEYS as readonly UnitKey[])
    .filter(k => u[k] > 0)
    .map(k => `${u[k]} ${k}`)
    .join(', ') || 'none';

const pn = (st: CombatGameState, id: number): string =>
  id < 0 ? 'Neutral forces' : st.players[id].name;

export function createCombatFlow({
  log,
  checkWin,
  meta,
  formatUnits = fmtUnits,
}: CombatFlowDeps) {
  const nameOf = (st: CombatGameState, id: string): string => meta(st, id)?.name ?? id;
  const keys = UNIT_KEYS as readonly UnitKey[];

  function capture(st: CombatGameState, units: UnitCounts): void {
    const pd = st.pending;
    if (!pd) return;

    const T = st.territories[pd.to];
    const prev = T.owner;
    T.owner = pd.attacker;
    T.units = { ...units };
    T.locked = { ...units };

    log(
      st,
      `${st.players[pd.attacker].name} captures ${nameOf(st, pd.to)}${prev >= 0 ? ` from ${pn(st, prev)}` : ''}.`
    );

    st.pending = null;
    st.battle = null;
    st.pendingMinigame = null;
    st.phase = 'main';
    checkWin(st);
  }

  function startBattle(st: CombatGameState): void {
    const pd = st.pending;
    if (!pd) return;

    const T = st.territories[pd.to];
    const targetMeta = meta(st, pd.to);
    const b = B.createBattle({
      attacker: pd.units,
      defender: T.units,
      terrain: targetMeta.terrain,
      fortress: targetMeta.fortress,
      seed: rndInt(st.rng, 2 ** 31),
      attHpMult: pd.attHpMult,
      defHpMult: pd.defHpMult,
      attackerId: pd.attacker,
      defenderId: T.owner,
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

  function finishBattle(st: CombatGameState): void {
    const b = st.battle;
    const pd = st.pending;
    if (!b || !pd || !b.result) return;

    const T = st.territories[pd.to];
    const F = st.territories[pd.from];
    const sa = B.survivors(b, 'A');
    const sd = B.survivors(b, 'D');
    const out = b.result.outcome;

    if (out === 'A') {
      log(st, `Victory for ${b.names.A} at ${nameOf(st, pd.to)}.`);
      capture(st, sa);
      return;
    }

    T.units = sd;
    for (const k of keys) {
      T.locked[k] = Math.min(T.locked[k], T.units[k]);
    }

    if (out === 'D') {
      log(st, `${b.names.D} hold ${nameOf(st, pd.to)}; the attackers are destroyed.`);
    } else {
      for (const k of keys) {
        F.units[k] += sa[k];
        F.locked[k] += sa[k];
      }
      log(st, `${b.names.A} fall back to ${nameOf(st, pd.from)} with ${formatUnits(sa)}.`);
    }

    st.pending = null;
    st.battle = null;
    st.phase = 'main';
    checkWin(st);
  }

  function advanceAttack(st: CombatGameState): void {
    const pd = st.pending;
    if (!pd) return;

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

  function doMinigame(st: CombatGameState, a: MinigameResultAction, skip: boolean): string | null {
    if (st.phase !== 'minigame') return 'No mini-game is waiting.';
    const mg = st.pendingMinigame;
    const pd = st.pending;
    if (!mg || !pd) return 'Missing pending attack state.';

    const me = st.players[pd.attacker];

    if (skip) {
      log(st, `${me.name} skips ${mg.game === 'rail' ? 'Caravan Raid' : 'Citadel Raid'}.`);
    } else {
      const inputs = cleanInputs(a.inputs);
      if (!inputs) return 'Invalid input log.';

      const res = simulate(mg.game, mg.seed, inputs);
      const rw = rewardOf(mg.game, res) as unknown as {
        tier: string;
        gold: number;
        instant?: boolean;
        defHpMult: number;
        attHpMult: number;
      };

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
          `Caravan Raid (${rw.tier}): ${me.name} seizes ${rw.gold} gold${stolen ? `, ${stolen} of it from ${pn(st, defOwner)}` : ''}.`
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

  function doBattle(st: CombatGameState, a: CombatBattleAction): string | null {
    if (st.phase !== 'battle') return 'No battle is in progress.';
    const b = st.battle;
    if (!b) return 'No active battle state.';

    let err: string | null = null;
    switch (a.type) {
      case 'BATTLE_MOVE':
        err = B.perform(b, { type: 'move', stack: a.stack, x: a.x, y: a.y });
        break;
      case 'BATTLE_ATTACK':
        err = B.perform(b, { type: 'attack', stack: a.stack, target: a.target });
        break;
      case 'BATTLE_HOLD':
        err = B.perform(b, { type: 'hold', stack: a.stack });
        break;
      case 'BATTLE_END_TURN':
        err = B.perform(b, { type: 'end' });
        break;
      case 'BATTLE_RETREAT':
        err = B.perform(b, { type: 'retreat' });
        break;
      case 'BATTLE_AUTO':
        B.autoResolve(b);
        break;
    }

    if (err) return err;
    if (b.result) finishBattle(st);
    return null;
  }

  return { advanceAttack, doMinigame, startBattle, doBattle, finishBattle };
}
