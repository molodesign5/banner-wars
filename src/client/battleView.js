// Renders the tactical battle (8x6 odd-r hex grid) and turns clicks/hovers into battle actions & previews.

import * as B from '../shared/battle.js';
import { rulesFor } from '../shared/packs/index.js';
import { BattleAnimator } from './battle/animator.js';
import { unitSummary, unitFacts } from './unitInfo.js';
import { esc } from './battle/constants.js';
import { hexCenter, hexMetrics, pixelToHex } from './battle/hex.js';
import { renderBattlePanel, renderBattleResult } from './battle/panel.js';
import { drawBattleBoard } from './battle/renderer.js';
import { createCamera } from './camera.js';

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
    this.infoStack = null;
    this.terrainInfo = null;
    this.pendingAction = null;
    this.hover = null;
    this.queued = null;
    this.b = null;
    this.vm = null;
    this.sprites = sprites;
    this.animator = new BattleAnimator(now => this.draw(now));
    this.unsubSprites = sprites?.subscribe(() => {
      if (this.b) this.draw();
    }) ?? null;

    this.camera = createCamera(this.canvas, () => { if (this.b) this.draw(); });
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
    const fsBtn = root.querySelector('#bFullscreen');
    const wrap = root.querySelector('.battle-wrap');
    if (fsBtn) fsBtn.addEventListener('click', () => {
      const on = wrap.classList.toggle('fs');
      fsBtn.textContent = on ? 'X' : '⛶';
      this.draw();
    });
    root.addEventListener('click', ev => this.onRootClick(ev));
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

    this.infoStack = null;
    this.terrainInfo = null;
    this.pendingAction = null;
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
    this.infoStack = null;
    this.terrainInfo = null;
    this.pendingAction = null;
    this.root.hidden = true;
    this.sel = null;
    this.infoStack = null;
    this.terrainInfo = null;
    this.pendingAction = null;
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

  buildPreview(b, focusOverride = null) {
    const focus = focusOverride ?? (this.hover ?? (this.pendingAction ? { x: this.pendingAction.x, y: this.pendingAction.y } : null));
    if (!focus) return null;
    const { x, y } = focus;
    const tileBadges = B.tileModifiers(b, x, y);
    const sel = this.sel ? B.getStack(b, this.sel) : null;
    const target = B.stackAt(b, x, y);

    if (!sel || !target || target.side === sel.side || sel.attacked) {
      const moveCost = sel && !target && this.vm.human ? B.reachable(b, sel).get(`${x},${y}`) : undefined;
      return { x, y, tileBadges, attack: null, counter: null, from: sel ? [sel.x, sel.y] : null, moveCost, unitType: sel ? sel.type : null };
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
    const charge = (R.units[sel.type].traits || []).includes('charge') && steps >= (R.combat.modifiers.cavalryChargeMinDist || 0);
    return { x, y, tileBadges, from, origin: [sel.x, sel.y], targetId: target.id, attack, counter, spread, melee: R.units[sel.type].range <= 1, charge, unitType: sel.type };
  }

  draw(now = performance.now()) {
    if (!this.b) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.save();
    this.camera.apply(this.ctx);
    drawBattleBoard(this.ctx, this.b, {
      selId: this.sel,
      hover: this.pendingAction ? { x: this.pendingAction.x, y: this.pendingAction.y } : this.hover,
      hex: this.metrics(this.b),
      tileBadges: this.buildTileBadges(this.b),
      preview: this.buildPreview(this.b, this.hover),
      pendingPreview: (this.pendingAction && this.hover) ? this.buildPreview(this.b, { x: this.pendingAction.x, y: this.pendingAction.y }) : null,
      vm: this.vm,
      sprites: this.sprites,
      units: rulesFor(this.b).units,
      infoCard: this.infoCardData(),
    });
    this.ctx.restore();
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

  infoCardData() {
    if (this.terrainInfo && this.b) {
      const { x, y } = this.terrainInfo;
      const R = rulesFor(this.b);
      const tile = R.terrain.tiles[this.b.tiles[y]?.[x]];
      const mods = B.tileModifiers(this.b, x, y);
      return {
        x, y,
        title: tile?.name ?? 'Terrain',
        facts: mods.length ? mods.map(m => ({ text: m.label, kind: m.kind })) : [{ text: 'No special modifiers', kind: '' }],
      };
    }
    if (!this.infoStack || !this.b) return null;
    const s = B.getStack(this.b, this.infoStack);
    if (!s || s.hp <= 0) { this.infoStack = null; return null; }
    const R = rulesFor(this.b);
    const facts = unitFacts(R, s.type);
    return {
      x: s.x, y: s.y,
      title: R.units[s.type].name,
      facts: facts.map(([text, kind]) => ({ text, kind })),
    };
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

  terrainInfoAt(ev) {
    if (!this.b) return null;
    const m = this.metrics(this.b);
    const world = this.camera ? this.camera.screenToWorld(ev) : { x: 0, y: 0 };
    const scale = Math.min(1, m.R / 44);
    const r = 11 * scale;
    for (let y = 0; y < this.b.h; y++) {
      for (let x = 0; x < this.b.w; x++) {
        const mods = B.tileModifiers(this.b, x, y);
        if (!mods.length) continue;
        const { px, py } = hexCenter(x, y, m);
        const cx = px;
        const cy = py + m.R - 9 * scale;
        if (Math.hypot(world.x - cx, world.y - cy) <= r) return { x, y };
      }
    }
    return null;
  }

  unitInfoAt(ev) {
    if (!this.b) return null;
    const m = this.metrics(this.b);
    const world = this.camera ? this.camera.screenToWorld(ev) : { x: 0, y: 0 };
    const scale = Math.min(1, m.R / 44);
    const r = 11 * scale;
    for (const s of this.b.stacks) {
      if (s.hp <= 0) continue;
      const { px, py } = hexCenter(s.x, s.y, m);
      const cx = px;
      const cy = py + m.R - 9 * scale;
      if (Math.hypot(world.x - cx, world.y - cy) <= r) return s.id;
    }
    return null;
  }

  tileFromEvent(ev) {
    const world = this.camera ? this.camera.screenToWorld(ev) : null;
    const px = world ? world.x : 0;
    const py = world ? world.y : 0;
    return pixelToHex(px, py, this.metrics(this.b));
  }

  onMove(ev) {
    if (!this.b) return;
    const { x, y } = this.tileFromEvent(ev);
    const inside = x >= 0 && y >= 0 && x < this.b.w && y < this.b.h;
    const next = inside ? { x, y } : null;
    if (this.hover?.x === next?.x && this.hover?.y === next?.y) return;
    this.hover = next;
    // Hover popup: describe the hovered tile even while a unit is selected,
    // so moving troops never hides the information about the target tile.
    this.canvas.title = '';
    this.draw();
    this.panel();
  }

  // Clicks on the battle cards: select/deselect the clicked stack (mirrors
  // clicking its hex on the board). Clicks inside a card body only interact
  // with the nested <details>; the info dot is handled in panel.js.
  onRootClick(ev) {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function') return;
    // Info button: show a floating card with the unit's characteristics,
    // anchored to the top-right of the corresponding unit on the board.
    const infoBtn = t.closest('.icard');
    if (infoBtn) {
      ev.stopPropagation();
      if (!this.b || !this.vm) return;
      const card = infoBtn.closest('.bcard');
      const id = (infoBtn.dataset && infoBtn.dataset.stack) || (card && card.dataset ? card.dataset.stack : null);
      if (!id) return;
      this.terrainInfo = null;
      this.pendingAction = null;
      this.infoStack = (this.infoStack === id) ? null : id;
      this.draw();
      return;
    }
    const card = t.closest('.bcard');
    if (!card) return;
    if (!this.b || !this.vm || !this.vm.human) return;
    const id = card.dataset ? card.dataset.stack : null;
    if (!id) return;
    const s = B.getStack(this.b, id);
    if (!s || s.hp <= 0) return;
    if (s.side === this.b.turn && !s.attacked) this.sel = s.id;
    else if (this.sel === s.id) this.sel = null;
    this.hideUnitInfo();
    this.draw();
    this.panel();
  }

  onClick(ev) {
    this.infoStack = null;
    this.terrainInfo = null;
    if (this.camera && this.camera.consumeDrag()) return;
    if (!this.b || !this.vm || !this.vm.human) return;
    const unit = this.unitInfoAt(ev);
    if (unit) {
      this.terrainInfo = null;
      this.pendingAction = null;
      this.infoStack = (this.infoStack === unit) ? null : unit;
      this.draw();
      return;
    }
    const tile = this.terrainInfoAt(ev);
    if (tile) {
      this.terrainInfo = tile;
      this.pendingAction = null;
      this.draw();
      return;
    }
    const b = this.b;
    const { x, y } = this.tileFromEvent(ev);
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) {
      this.pendingAction = null;
      this.sel = null;
      this.draw();
      this.panel();
      return;
    }

    const here = B.stackAt(b, x, y);
    const sel = this.sel ? B.getStack(b, this.sel) : null;

    // Confirm a pending projected action on a second click of the same tile.
    if (this.pendingAction && this.pendingAction.x === x && this.pendingAction.y === y) {
      if (this.pendingAction.type === 'move') {
        this.act({ type: 'BATTLE_MOVE', stack: this.pendingAction.stack, x, y });
      } else if (this.pendingAction.type === 'attack' && sel && here) {
        this.handleEnemyClick(b, sel, here);
      }
      this.pendingAction = null;
      this.draw();
      this.panel();
      return;
    }

    // Selecting a different friendly unit cancels any pending action.
    if (here && here.side === b.turn && (!sel || here.id !== sel.id)) {
      this.pendingAction = null;
      this.sel = here.id;
      this.draw();
      this.panel();
      return;
    }

    if (!sel) return;

    // Project (do not execute) a move or attack on first click.
    if (here && here.side !== b.turn) {
      const range = rulesFor(b).units[sel.type].range;
      const spot = B.hexDist(sel.x, sel.y, here.x, here.y) <= range ? [sel.x, sel.y] : findBestAttackSpot(b, sel, here, range);
      if (spot) {
        this.pendingAction = { type: 'attack', stack: sel.id, x, y, target: here.id };
        this.draw();
        this.panel();
        return;
      }
    }
    if (!here && B.reachable(b, sel).has(`${x},${y}`)) {
      this.pendingAction = { type: 'move', stack: sel.id, x, y };
      this.draw();
      this.panel();
      return;
    }

    // Otherwise cancel.
    this.pendingAction = null;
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
