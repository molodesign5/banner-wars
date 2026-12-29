// Renders the tactical battle (8x6 odd-r hex grid) and turns clicks/hovers into battle actions & previews.

import * as B from '../shared/battle.js';
import { rulesFor } from '../shared/packs/index.js';
import { BattleAnimator } from './battle/animator.js';
import { unitSummary } from './unitInfo.js';
import { hexMetrics, pixelToHex } from './battle/hex.js';
import { renderBattlePanel, renderBattleResult } from './battle/panel.js';
import { drawBattleBoard } from './battle/renderer.js';

/**
 * Renders a tactical battle and turns clicks into BATTLE_* actions.
 *
 *   update(battle, vm)   battle = the battle object (src/shared/battle.js)
 *                        vm = { human, ctrl, colors: {A, D}, territoryName }
 *                          human  true when the side to move is controlled by a person
 *                          ctrl   value placed in `by` of dispatched actions
 *   api.dispatch(action) called with { type: 'BATTLE_...', by, ... }; the game page forwards it to
 *                        the rules engine, the sandbox applies it directly to the battle.
 */
export class BattleView {
  constructor(root, api, sprites = null) {
    this.root = root;
    this.api = api;
    this.canvas = root.querySelector('#bCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.sel = null;
    this.hover = null;
    this.queued = null;
    this.b = null;
    this.vm = null;
    this.sprites = sprites;
    this.animator = new BattleAnimator(now => this.draw(now));
    this.unsubSprites = sprites?.subscribe(() => {
      if (this.b) this.draw();
    }) ?? null;

    this.canvas.addEventListener('click', ev => this.onClick(ev));
    this.canvas.addEventListener('mousemove', ev => this.onMove(ev));
    this.canvas.addEventListener('mouseleave', () => {
      if (!this.hover) return;
      this.hover = null;
      if (this.b) this.draw();
    });
    root.querySelector('#bResultClose').addEventListener('click', () => {
      if (this.vm?.onClose) this.vm.onClose();
      else this.act({ type: 'BATTLE_RESULT_CLOSE' });
    });
    root.querySelector('#bEnd').addEventListener('click', () => this.act({ type: 'BATTLE_END_TURN' }));
    root.querySelector('#bRetreat').addEventListener('click', () => this.act({ type: 'BATTLE_RETREAT' }));
    root.querySelector('#bAuto').addEventListener('click', () => this.act({ type: 'BATTLE_AUTO' }));
  }

  destroy() {
    this.animator.reset();
    this.unsubSprites?.();
  }

  act(a) {
    if (!this.vm || !this.vm.human) return null;
    return this.api.dispatch({ ...a, by: this.vm.ctrl });
  }

  update(b, vm) {
    this.animator.observe(b);
    this.b = b;
    this.vm = vm;
    this.root.querySelector('#bResult').hidden = true;
    this.root.querySelector('.battle-wrap').hidden = false;
    this.root.hidden = false;

    if (this.sel) {
      const s = B.getStack(b, this.sel);
      if (!s || s.hp <= 0 || s.side !== b.turn) this.sel = null;
    }

    this.draw();
    this.panel();
    this.flushQueuedAttack(b);
  }

  showResult(b, vm) {
    this.b = b;
    this.vm = { ...vm, human: true };
    this.root.hidden = false;
    renderBattleResult(this.root, b, this.vm, rulesFor(b).units);
  }

  hide() {
    this.root.hidden = true;
    this.sel = null;
    this.hover = null;
    this.queued = null;
    this.animator.reset();
  }

  sideColor(side) { return this.vm.colors[side]; }

  metrics(b = this.b) {
    return hexMetrics(this.canvas.width, this.canvas.height, b.w, b.h);
  }

  buildTileBadges(b) {
    const badges = new Map();
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        badges.set(`${x},${y}`, B.tileModifiers(b, x, y));
      }
    }
    return badges;
  }

  buildPreview(b) {
    if (!this.hover) return null;
    const { x, y } = this.hover;
    const tileBadges = B.tileModifiers(b, x, y);
    const sel = this.sel ? B.getStack(b, this.sel) : null;
    const target = B.stackAt(b, x, y);

    if (!sel || !target || target.side === sel.side || sel.attacked) {
      const moveCost = sel && !target && this.vm.human ? B.reachable(b, sel).get(`${x},${y}`) : undefined;
      return { x, y, tileBadges, attack: null, counter: null, from: null, moveCost };
    }

    const R = rulesFor(b);
    const range = R.units[sel.type].range;
    let from = null;
    if (B.hexDist(sel.x, sel.y, target.x, target.y) <= range) {
      from = [sel.x, sel.y];
    } else {
      from = findBestAttackSpot(b, sel, target, range);
    }
    if (!from) {
      return { x, y, tileBadges, attack: null, counter: null, from: null };
    }

    // Preview the attacker as it will be after moving: tile and charge distance.
    const steps = B.hexDist(sel.x, sel.y, from[0], from[1]);
    const attacker = steps ? { ...sel, x: from[0], y: from[1], moveDist: steps } : sel;
    const attack = B.explainDamage(b, attacker, from[0], from[1], target, false);
    const spread = Math.round(R.combat.modifiers.damageVariance * 50);
    const canCounter = B.hexDist(target.x, target.y, from[0], from[1]) <= R.units[target.type].range;
    const counter = canCounter ? B.explainDamage(b, target, target.x, target.y, attacker, true) : null;
    return { x, y, tileBadges, from, targetId: target.id, attack, counter, spread };
  }

  draw(now = performance.now()) {
    if (!this.b) return;
    drawBattleBoard(this.ctx, this.b, {
      selId: this.sel,
      hover: this.hover,
      hex: this.metrics(this.b),
      tileBadges: this.buildTileBadges(this.b),
      preview: this.buildPreview(this.b),
      vm: this.vm,
      sprites: this.sprites,
      units: rulesFor(this.b).units,
    });
    this.animator.draw(this.ctx, now);
  }

  panel() {
    renderBattlePanel(
      this.root,
      this.b,
      this.vm,
      this.sel,
      rulesFor(this.b).units,
      this.buildPreview(this.b),
    );
  }

  flushQueuedAttack(b) {
    const q = this.queued;
    if (!q) return;
    const s = B.getStack(b, q.stack);
    if (s && s.x === q.x && s.y === q.y) {
      this.queued = null;
      this.act({ type: 'BATTLE_ATTACK', stack: q.stack, target: q.target });
    } else if (!s || s.side !== b.turn) {
      this.queued = null;
    }
  }

  tileFromEvent(ev) {
    const r = this.canvas.getBoundingClientRect();
    const px = (ev.clientX - r.left) * (this.canvas.width / r.width);
    const py = (ev.clientY - r.top) * (this.canvas.height / r.height);
    return pixelToHex(px, py, this.metrics(this.b));
  }

  onMove(ev) {
    if (!this.b) return;
    const { x, y } = this.tileFromEvent(ev);
    const inside = x >= 0 && y >= 0 && x < this.b.w && y < this.b.h;
    const next = inside ? { x, y } : null;
    if (this.hover?.x === next?.x && this.hover?.y === next?.y) return;
    this.hover = next;
    // Hover popup, unless a selected unit is showing its attack preview.
    const stack = next && !this.sel ? B.stackAt(this.b, x, y) : null;
    this.canvas.title = stack ? unitSummary(rulesFor(this.b), stack.type) : '';
    this.draw();
    this.panel();
  }

  onClick(ev) {
    if (!this.b || !this.vm || !this.vm.human) return;
    const b = this.b;
    const { x, y } = this.tileFromEvent(ev);
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;

    const here = B.stackAt(b, x, y);
    const sel = this.sel ? B.getStack(b, this.sel) : null;

    if (here && here.side === b.turn) {
      this.sel = here.id;
      this.draw();
      this.panel();
      return;
    }
    if (!sel) return;

    if (here && here.side !== b.turn) {
      this.handleEnemyClick(b, sel, here);
      return;
    }
    if (!here && B.reachable(b, sel).has(`${x},${y}`)) {
      this.act({ type: 'BATTLE_MOVE', stack: sel.id, x, y });
      return;
    }

    this.sel = null;
    this.draw();
    this.panel();
  }

  handleEnemyClick(b, sel, target) {
    if (sel.attacked) return;
    const range = rulesFor(b).units[sel.type].range;
    if (B.hexDist(sel.x, sel.y, target.x, target.y) <= range) {
      this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: target.id });
      return;
    }
    const spot = findBestAttackSpot(b, sel, target, range);
    if (!spot) return;
    const res = this.act({ type: 'BATTLE_MOVE', stack: sel.id, x: spot[0], y: spot[1] });
    if (res?.pending) {
      this.queued = { stack: sel.id, target: target.id, x: spot[0], y: spot[1] };
    } else if (res?.ok) {
      this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: target.id });
    }
  }
}

// Find the cheapest reachable hex from which `target` is in attack range.
function findBestAttackSpot(b, sel, target, range) {
  let bestSpot = null;
  let bestCost = Infinity;
  for (const [k, c] of B.reachable(b, sel)) {
    const [tx, ty] = k.split(',').map(Number);
    if (B.hexDist(tx, ty, target.x, target.y) <= range && c < bestCost) {
      bestCost = c;
      bestSpot = [tx, ty];
    }
  }
  return bestSpot;
}
