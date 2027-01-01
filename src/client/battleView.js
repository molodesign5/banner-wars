// Renders the tactical battle (8x6 odd-r hex grid) and turns clicks/hovers into battle actions & previews.

import * as B from '../shared/battle.js';
import { rulesFor } from '../shared/packs/index.js';
import { describePhaseAction, isLimitedPhase } from '../shared/engine/flowCursor.js';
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
    this.updateHoverInfo();
    this.pendingAction = null;
    this.hover = null;
    this.queued = null;
    this.b = null;
    this.hoverPreview = null;
    this.hoverPreviewEnemy = null;
    this.diceSplit = null;
    this.mouse = { x: 0, y: 0 };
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
      this.updateHoverInfo();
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
    root.addEventListener('click', ev => {
      const stepBtn = ev.target.closest('[data-dice-step]');
      if (stepBtn) {
        ev.stopPropagation();
        const split = this.currentDiceSplit();
        if (!split) return;
        const action = stepBtn.dataset.diceStep;
        let atk = split.attackDice;
        if (action === 'atk-plus' || action === 'def-minus') atk = Math.min(split.pool, atk + 1);
        else if (action === 'atk-minus' || action === 'def-plus') atk = Math.max(0, atk - 1);
        this.diceSplit = { pool: split.pool, attackDice: atk, defenseDice: split.pool - atk };
        this.panel();
        return;
      }
      const btn = ev.target.closest('.battle-action-pill');
      if (!btn) return;
      if (btn.disabled) {
        const label = btn.dataset.unlockLabel;
        if (label && window.matchMedia('(hover: none)').matches) { if (typeof window.toast === 'function') window.toast(label); }
        return;
      }
      const type = btn.dataset.type;
      if (type === 'BATTLE_HOLD') {
        const stackId = this.sel;
        if (!stackId) return;
        this.act({ type: 'BATTLE_HOLD', stackId });
      } else if (type === 'BATTLE_RETREAT') {
        this.act({ type: 'BATTLE_RETREAT' });
      }
    });
  }

  updateHoverInfo() {
    const el = this.root.querySelector('#bHoverInfo');
    if (!el) return;
    if (this.terrainInfo && this.b) {
      const { x, y } = this.terrainInfo;
      const R = rulesFor(this.b);
      const tile = R.terrain.tiles[this.b.tiles[y]?.[x]];
      const mods = B.tileModifiers(this.b, x, y);
      const text = mods.length ? mods.map(m => m.label).join(' • ') : 'No special modifiers';
      el.textContent = `${tile?.name ?? 'Terrain'} — ${text}`;
    } else {
      el.textContent = 'Hover a hex to inspect terrain';
    }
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
    this.sprites?.loadPack?.(rulesFor(b));
    this.root.querySelector('#bResult').hidden = true;
    this.root.querySelector('.battle-wrap').hidden = false;
    this.root.hidden = false;

    if (this.sel) {
      const s = B.getStack(b, this.sel);
      if (!s || s.hp <= 0 || s.side !== b.turn) this.sel = null;
    }

    this.infoStack = null;
    this.terrainInfo = null;
    this.updateHoverInfo();
    this.pendingAction = null;
    this.hoverPreview = null;
    this.hoverPreviewEnemy = null;
    this.draw();
    this.panel();
    this.flushQueuedAttack(b);
  }

  showResult(b, vm) {
    this.b = b;
    this.vm = { ...vm, human: true };
    this.sprites?.loadPack?.(rulesFor(b));
    this.root.hidden = false;
    renderBattleResult(this.root, b, this.vm, rulesFor(b).units);
  }

  hide() {
    this.infoStack = null;
    this.terrainInfo = null;
    this.updateHoverInfo();
    this.pendingAction = null;
    this.hoverPreview = null;
    this.hoverPreviewEnemy = null;
    this.root.hidden = true;
    this.sel = null;
    this.infoStack = null;
    this.terrainInfo = null;
    this.updateHoverInfo();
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
    this.drawHoverPreview(this.ctx);
    this.ctx.restore();
    this.animator.draw(this.ctx, now);
  }

  drawHoverPreview(ctx) {
    const d = this.hoverPreview;
    if (!d || !this.b) return;
    const allowed = (this.b.flowManaged ? (this.b.battleFlow?.phases?.[this.b.cursor?.phaseIndex]?.allowedActions || []) : ['BATTLE_ATTACK']);
    const attackAllowed = allowed.includes('BATTLE_ATTACK');
    const mx = this.mouse?.x ?? 0;
    const my = this.mouse?.y ?? 0;
    ctx.save();
    ctx.font = '600 11px system-ui, sans-serif';
    const lines = [];
    if (d.hitChance !== undefined) {
      lines.push({ text: `Hit: ${Math.round(d.hitChance * 100)}% • Wound: ${Math.round((d.woundChance ?? 0) * 100)}%`, bold: true, color: '#ffe39a' });
    } else {
      const dmg = d.minDamage === d.maxDamage ? `${d.minDamage}` : `${d.minDamage}–${d.maxDamage}`;
      lines.push({ text: `Damage: ${dmg}`, bold: true, color: '#ffe39a' });
    }
    const targetStack = this.hoverPreviewEnemy ? B.getStack(this.b, this.hoverPreviewEnemy) : null;
    if (targetStack && Array.isArray(targetStack.models)) {
      let h = 0, l = 0, s = 0, c = 0, st = 0;
      for (const m of targetStack.models) {
        if (m.w === 0) h++; else if (m.w === 1) l++; else if (m.w === 2) s++; else if (m.w >= 3) c++;
        if (m.stunned) st++;
      }
      const wp = `H:${h} L:${l} S:${s} C:${c}${st > 0 ? ` ST:${st}` : ''}`;
      lines.push({ text: `Target: ${wp}`, bold: false, color: '#e2e8f0' });
    }
    if (d.modifiers?.length) lines.push({ text: d.modifiers.join(', '), bold: false, color: '#9fd0ff' });
    if (d.willCounter) {
      lines.push({ text: 'Melee counter possible', bold: false, color: '#ffb780' });
    } else {
      lines.push({ text: 'No counter', bold: false, color: '#aaa' });
    }
    if (!attackAllowed) lines.unshift({ text: 'Preview (Engagement)', bold: false, color: '#aaa' });
    let maxW = 0;
    for (const l of lines) maxW = Math.max(maxW, ctx.measureText(l.text).width || l.text.length * 6);
    const pad = 8, lh = 14;
    const bw = maxW + pad * 2;
    const bh = lines.length * lh + pad * 2;
    let bx = mx + 12, by = my + 12;
    if (bx + bw > this.canvas.width) bx = this.canvas.width - bw - 4;
    if (by + bh > this.canvas.height) by = this.canvas.height - bh - 4;
    if (bx < 4) bx = 4; if (by < 4) by = 4;
    ctx.fillStyle = 'rgba(14,18,24,0.92)';
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeRect(bx, by, bw, bh);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    lines.forEach((l, i) => {
      ctx.font = `${l.bold ? '800' : '600'} 11px system-ui, sans-serif`;
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, bx + pad, by + pad + lh * (i + 0.5));
    });
    if (!attackAllowed) ctx.globalAlpha = 0.6;
    ctx.restore();
  }

  currentDiceSplit() {
    const b = this.b;
    if (!b || b.diceSplitMode !== 'manual' || !this.vm?.human || !this.sel) return null;
    const sel = B.getStack(b, this.sel);
    if (!sel || sel.hp <= 0 || sel.side !== b.turn || sel.attacked) return null;
    const allowed = b.flowManaged ? (b.battleFlow?.phases?.[b.cursor?.phaseIndex]?.allowedActions || []) : ['BATTLE_ATTACK'];
    if (!allowed.includes('BATTLE_ATTACK')) return null;
    const adjTarget = this.pendingAction?.type === 'attack'
      ? B.getStack(b, this.pendingAction.target)
      : (this.hoverPreviewEnemy ? B.getStack(b, this.hoverPreviewEnemy) : null);
    if (!adjTarget || adjTarget.hp <= 0 || adjTarget.side === sel.side) return null;
    if (B.hexDist(sel.x, sel.y, adjTarget.x, adjTarget.y) !== 1) return null;
    const pool = B.combatDicePool(b, sel);
    if (!this.diceSplit || this.diceSplit.pool !== pool) {
      const atk = sel.charged ? pool : Math.ceil(pool / 2);
      this.diceSplit = { pool, attackDice: atk, defenseDice: pool - atk };
    }
    return this.diceSplit;
  }

  panel() {
    renderBattlePanel(
      this.root,
      this.b,
      this.vm,
      this.sel,
      rulesFor(this.b).units,
      this.buildPreview(this.b),
      this.currentDiceSplit(),
    );
    const section = rulesFor(this.b).data?.flow?.battleTurn;
    const phase = section?.phases?.[this.b.cursor?.phaseIndex];
    const limited = isLimitedPhase(phase);
    const endBtn = this.root.querySelector('#bEnd');
    if (endBtn) endBtn.style.display = limited ? 'none' : '';
    this.renderActionPills();
  }

  renderActionPills() {
    const b = this.b;
    if (!b) return;
    const vm = this.vm || {};
    const section = rulesFor(b).data?.flow?.battleTurn;
    const phase = section?.phases?.[b.cursor?.phaseIndex];
    const ab = (phase && (phase.actionBudget === 'all' || phase.actionBudget == null)) ? null : phase?.actionBudget;
    const human = !!vm.human;
    const ctrl = vm.ctrl;
    const selectedStackId = this.sel;
    const types = ['BATTLE_MOVE', 'BATTLE_ATTACK', 'BATTLE_ABILITY', 'BATTLE_HOLD', 'BATTLE_RETREAT'];
    const pills = types.map(type => {
      const info = describePhaseAction(section, b.cursor, type);
      if (!info.allowed && info.unlockLabel === null) return '';
      const isRetreat = type === 'BATTLE_RETREAT';
      const isMeta = isRetreat;
      let disabled = !info.allowed;
      if (!isMeta && !human) disabled = true;
      if (!isMeta && type === 'BATTLE_HOLD') {
        if (!selectedStackId || (b.activatedStacks || []).includes(selectedStackId)) disabled = true;
      }
      if (!isMeta && Number.isInteger(ab) && (b.cursor?.actionsUsed || 0) >= ab) disabled = true;
      if (isRetreat) disabled = !(info.allowed && human);
      const style = (!info.allowed && info.unlockLabel) ? 'opacity:0.45;cursor:not-allowed;' : '';
      const title = info.unlockLabel ? info.unlockLabel : '';
      const caption = (!info.allowed && info.unlockLabel) ? `<div class="muted" style="font-size:10px;">${esc(info.unlockLabel)}</div>` : '';
      const dataAct = type.toLowerCase();
      return `<button class="btn small battle-action-pill" data-act="${dataAct}" data-type="${type}" data-unlock-label="${esc(info.unlockLabel || '')}" ${disabled ? 'disabled' : ''} style="${style}" title="${esc(title)}" aria-label="${esc(info.unlockLabel ? info.unlockLabel : type)}">${type}${caption}</button>`;
    }).join('');
    const container = this.root.querySelector('#bInfo');
    if (container) {
      const old = container.querySelector('.action-buttons.battle-actions');
      if (old) old.remove();
      container.insertAdjacentHTML('beforeend', `<div class="action-buttons battle-actions" style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0;">${pills}</div>`);
    }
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
      const diceFields = q.attackDice !== undefined ? { attackDice: q.attackDice, defenseDice: q.defenseDice } : {};
      this.act({ type: 'BATTLE_ATTACK', stack: q.stack, target: q.target, ...diceFields });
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
    const rect = this.canvas.getBoundingClientRect();
    this.mouse = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    const { x, y } = this.tileFromEvent(ev);
    const inside = x >= 0 && y >= 0 && x < this.b.w && y < this.b.h;
    const next = inside ? { x, y } : null;
    if (this.hover?.x === next?.x && this.hover?.y === next?.y) {
      // update preview data even if same tile
    }
    this.hover = next;
    this.hoverPreview = null;
    const sel = this.sel ? B.getStack(this.b, this.sel) : null;
    const here = inside ? B.stackAt(this.b, x, y) : null;
    if (sel && here && here.side !== sel.side && sel.side === this.b.turn && !sel.attacked) {
      const R = rulesFor(this.b);
      const fn = R?.rules?.battle?.previewBattleAttack;
      if (fn) this.hoverPreview = fn(this.b, sel.id, here.id);
      this.hoverPreviewEnemy = here.id;
    } else {
      this.hoverPreviewEnemy = null;
    }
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
    this.updateHoverInfo();
    if (this.camera && this.camera.consumeDrag()) return;
    if (!this.b || !this.vm || !this.vm.human) return;
    const unit = this.unitInfoAt(ev);
    if (unit) {
      this.terrainInfo = null;
      this.pendingAction = null;
      this.infoStack = (this.infoStack === unit) ? null : unit;
      this.updateHoverInfo();
      this.draw();
      return;
    }
    const tile = this.terrainInfoAt(ev);
    if (tile) {
      this.terrainInfo = tile;
      this.pendingAction = null;
      this.updateHoverInfo();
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
    const allowed = (b.flowManaged ? (b.battleFlow?.phases?.[b.cursor?.phaseIndex]?.allowedActions || []) : ['BATTLE_MOVE', 'BATTLE_ATTACK']);
    if (here && here.side !== b.turn) {
      if (!allowed.includes('BATTLE_ATTACK')) {
        this.canvas.title = `Attack unavailable in ${b.battleFlow?.phases?.[b.cursor?.phaseIndex]?.label || 'this phase'}`;
        return;
      }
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
      if (!allowed.includes('BATTLE_MOVE')) {
        this.canvas.title = `Move unavailable in ${b.battleFlow?.phases?.[b.cursor?.phaseIndex]?.label || 'this phase'}`;
        return;
      }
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
    const split = this.currentDiceSplit();
    const diceFields = split ? { attackDice: split.attackDice, defenseDice: split.defenseDice } : {};
    if (B.hexDist(sel.x, sel.y, target.x, target.y) <= range) {
      this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: target.id, ...diceFields });
      return;
    }
    const spot = findBestAttackSpot(b, sel, target, range);
    if (!spot) return;
    const res = this.act({ type: 'BATTLE_MOVE', stack: sel.id, x: spot[0], y: spot[1] });
    if (res?.pending) {
      this.queued = { stack: sel.id, target: target.id, x: spot[0], y: spot[1], ...diceFields };
    } else if (res?.ok) {
      this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: target.id, ...diceFields });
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
