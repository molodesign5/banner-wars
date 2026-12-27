// Renders the tactical battle (8x6 grid) and turns clicks into battle actions.

import { UNITS } from '../shared/data.js';
import * as B from '../shared/battle.js';
import { drawTile, drawUnitStack } from './drawHelpers.js';

const TILE_SPRITE = {
  p: 'meadow',
  f: 'forest',
  h: 'hill',
  w: 'water',
};

const UNIT_SPRITE = {
  i: 'infantry',
  infantry: 'infantry',
  c: 'cavalry',
  cavalry: 'cavalry',
  a: 'artillery',
  artillery: 'artillery',
};

const TILE = 84;
const TILE_COL = { p: ['#7f9c64', '#789460'], f: ['#47714a', '#426a45'], h: ['#a58f60', '#9d8859'], w: ['#2f6f91', '#2b6887'] };
const GLYPH = { i: 'I', c: 'C', a: 'A' };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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
    this.b = null; this.vm = null;
    this.lastUnits = null;
    this.animation = null;
    this.animationFrame = 0;
    this.sprites = sprites;
    this.unsubSprites = sprites?.subscribe(() => {
      if (this.b) this.draw();
    }) ?? null;
    this.canvas.addEventListener('click', ev => this.onClick(ev));
    root.querySelector('#bResultClose').addEventListener('click', () => {
      if (this.vm?.onClose) this.vm.onClose();
      else this.act({ type: 'BATTLE_RESULT_CLOSE' });
    });
    root.querySelector('#bEnd').addEventListener('click', () => this.act({ type: 'BATTLE_END_TURN' }));
    root.querySelector('#bRetreat').addEventListener('click', () => this.act({ type: 'BATTLE_RETREAT' }));
    root.querySelector('#bAuto').addEventListener('click', () => this.act({ type: 'BATTLE_AUTO' }));
  }
  
  destroy() {
    this.unsubSprites?.();
  }

  act(a) {
    if (!this.vm || !this.vm.human) return null;
    return this.api.dispatch({ ...a, by: this.vm.ctrl });
  }

  update(b, vm) {
    const nowUnits = new Map(b.stacks.map(s => [s.id, { x: s.x, y: s.y, hp: s.hp, attacked: s.attacked, side: s.side }]));
    if (this.lastUnits) {
      const actors = b.stacks.filter(s => {
        const old = this.lastUnits.get(s.id);
        return old && !old.attacked && s.attacked;
      });
      for (const actor of actors) {
        const victim = b.stacks.find(s => {
          const old = this.lastUnits.get(s.id);
          return old && old.side !== actor.side && old.hp > s.hp;
        });
        if (victim) {
          this.startAttackAnimation(actor, victim);
          break;
        }
      }
    }
    this.lastUnits = nowUnits;
    this.b = b; this.vm = vm;
    this.root.querySelector('#bResult').hidden = true;
    this.root.querySelector('.battle-wrap').hidden = false;
    this.root.hidden = false;
    if (this.sel) {
      const s = B.getStack(b, this.sel);
      if (!s || s.hp <= 0 || s.side !== b.turn) this.sel = null;
    }
    this.draw();
    this.panel();
    const q = this.queued;
    if (q) {
      const s = B.getStack(b, q.stack);
      if (s && s.x === q.x && s.y === q.y) {
        this.queued = null;
        this.act({ type: 'BATTLE_ATTACK', stack: q.stack, target: q.target });
      } else if (!s || s.side !== b.turn) this.queued = null;
    }
  }

  showResult(b, vm) {
    this.b = b; this.vm = { ...vm, human: true };
    const result = this.root.querySelector('#bResult');
    this.root.querySelector('.battle-wrap').hidden = true;
    result.hidden = false;
    const outcome = b.result.outcome;
    const title = outcome === 'A' ? `${b.names.A} win` : outcome === 'D' ? `${b.names.D} hold` : outcome === 'retreat' ? `${b.names.A} retreat` : 'Battle ends in a draw';
    this.root.querySelector('#bResultTitle').textContent = title;
    this.root.querySelector('#bResultSummary').textContent = `Battle for ${vm.territoryName}.`;
    this.root.querySelector('#bResultDefender').textContent = `Defender: ${b.names.D}.`;
    this.root.querySelector('#bResultLand').textContent = `Land lost: ${outcome === 'A' ? 'Yes — captured by the attackers.' : 'No — held by the defender.'}`;
    const army = side => {
      const survivors = B.survivors(b, side);
      const label = Object.entries(survivors).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${UNITS[k].name.toLowerCase()}`).join(', ') || 'none';
      return `<p><strong>${esc(b.names[side])}:</strong> ${esc(label)} remaining</p>`;
    };
    this.root.querySelector('#bResultArmies').innerHTML = army('A') + army('D');
  }

  hide() {
    this.root.hidden = true; this.sel = null; this.queued = null;
    this.animation = null;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.lastUnits = null;
  }

  startAttackAnimation(attacker, target) {
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    const melee = Math.abs(attacker.x - target.x) + Math.abs(attacker.y - target.y) <= 1;
    this.animation = {
      from: { x: attacker.x, y: attacker.y },
      to: { x: target.x, y: target.y },
      melee,
      started: performance.now(),
      duration: melee ? 270 : 440,
    };
    const frame = now => {
      if (!this.animation) return;
      if (now - this.animation.started >= this.animation.duration) {
        this.animation = null;
        this.animationFrame = 0;
        this.draw();
        return;
      }
      this.draw(now);
      this.animationFrame = requestAnimationFrame(frame);
    };
    this.animationFrame = requestAnimationFrame(frame);
  }

  sideColor(side) { return this.vm.colors[side]; }

  onClick(ev) {
    if (!this.b || !this.vm || !this.vm.human) return;
    const b = this.b;
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor((ev.clientX - r.left) * (this.canvas.width / r.width) / TILE);
    const y = Math.floor((ev.clientY - r.top) * (this.canvas.height / r.height) / TILE);
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
    const here = B.stackAt(b, x, y);
    const sel = this.sel ? B.getStack(b, this.sel) : null;

    if (here && here.side === b.turn) {
      this.sel = here.id; this.draw(); this.panel(); return;
    }
    if (!sel) return;
    if (here && here.side !== b.turn) {
      if (sel.attacked) return;
      const range = UNITS[sel.type].range;
      if (Math.abs(sel.x - here.x) + Math.abs(sel.y - here.y) <= range) {
        this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: here.id });
        return;
      }
      // Out of range: move to the cheapest tile from which the target is in range, then attack.
      let bestSpot = null, bestCost = Infinity;
      for (const [k, c] of B.reachable(b, sel)) {
        const [tx, ty] = k.split(',').map(Number);
        if (Math.abs(tx - here.x) + Math.abs(ty - here.y) <= range && c < bestCost) { bestCost = c; bestSpot = [tx, ty]; }
      }
      if (bestSpot) {
        const r1 = this.act({ type: 'BATTLE_MOVE', stack: sel.id, x: bestSpot[0], y: bestSpot[1] });
        if (r1?.pending) this.queued = { stack: sel.id, target: here.id, x: bestSpot[0], y: bestSpot[1] }; // online: wait for the host
        else if (r1?.ok) this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: here.id });
      }
      return;
    }
    if (!here && B.reachable(b, sel).has(x + ',' + y)) {
      this.act({ type: 'BATTLE_MOVE', stack: sel.id, x, y });
      return;
    }
    this.sel = null; this.draw(); this.panel();
  }

  draw(now = performance.now()) {
    const ctx = this.ctx, b = this.b;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const t = b.tiles[y][x];
        const px = x * TILE, py = y * TILE;

        // Keep the checkerboard base fill underneath so transparent PNGs sit on ground.
        ctx.fillStyle = TILE_COL[t][(x + y) % 2];
        ctx.fillRect(px, py, TILE, TILE);

        const spriteKey = TILE_SPRITE[t];
        if (spriteKey) {
          drawTile(ctx, spriteKey, px, py, TILE, this.sprites, (c, fx, fy, fw, fh) => {
            const cx = fx + fw / 2, cy = fy + fh / 2;
            c.fillStyle = 'rgba(15,25,15,0.32)';
            c.strokeStyle = 'rgba(15,25,15,0.32)';
            c.lineWidth = 3;
            if (t === 'f') {
              for (const [dx, dy] of [[-18, 14], [4, 18], [20, 8]]) {
                c.beginPath();
                c.moveTo(cx + dx - 9, cy + dy);
                c.lineTo(cx + dx, cy + dy - 22);
                c.lineTo(cx + dx + 9, cy + dy);
                c.closePath();
                c.fill();
              }
            } else if (t === 'h') {
              c.beginPath(); c.arc(cx - 10, cy + 14, 20, Math.PI, 0); c.stroke();
              c.beginPath(); c.arc(cx + 14, cy + 16, 14, Math.PI, 0); c.stroke();
            } else if (t === 'w') {
              c.strokeStyle = 'rgba(200,235,250,0.4)';
              for (const dy of [-12, 6, 24]) {
                c.beginPath();
                c.moveTo(cx - 26, cy + dy);
                c.quadraticCurveTo(cx - 13, cy + dy - 8, cx, cy + dy);
                c.quadraticCurveTo(cx + 13, cy + dy + 8, cx + 26, cy + dy);
                c.stroke();
              }
            }
          });
        }
      }
    }

    ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 1;
    for (let i = 0; i <= b.w; i++) { ctx.beginPath(); ctx.moveTo(i * TILE, 0); ctx.lineTo(i * TILE, b.h * TILE); ctx.stroke(); }
    for (let j = 0; j <= b.h; j++) { ctx.beginPath(); ctx.moveTo(0, j * TILE); ctx.lineTo(b.w * TILE, j * TILE); ctx.stroke(); }

    // Soft green tiles identify living units that can still act this turn.
    for (const s of b.stacks) {
      if (s.hp <= 0 || s.side !== b.turn || s.attacked) continue;
      const px = s.x * TILE, py = s.y * TILE;
      ctx.fillStyle = 'rgba(86, 190, 112, 0.2)';
      ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 4);
      ctx.strokeStyle = 'rgba(120, 225, 145, 0.6)';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 3, py + 3, TILE - 6, TILE - 6);
    }

    const sel = this.sel ? B.getStack(b, this.sel) : null;
    const canNow = new Set(), canMove = new Set();
    if (sel && this.vm.human) {
      for (const k of B.reachable(b, sel).keys()) {
        const [x, y] = k.split(',').map(Number);
        ctx.fillStyle = 'rgba(80,170,255,0.38)'; ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
        if (!sel.attacked) for (const t of B.targetsFrom(b, sel, x, y)) canMove.add(t.id);
      }
      const range = UNITS[sel.type].range;
      if (!sel.attacked && range > 1) {
        for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
          if (x === sel.x && y === sel.y) continue;
          if (Math.abs(sel.x - x) + Math.abs(sel.y - y) > range) continue;
          ctx.fillStyle = 'rgba(242, 145, 55, 0.3)';
          ctx.fillRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
        }
      }
      if (!sel.attacked) for (const t of B.targetsFrom(b, sel, sel.x, sel.y)) canNow.add(t.id);
    }
    for (const s of b.stacks) if (s.hp > 0) this.drawStack(ctx, s, s.id === this.sel, canNow.has(s.id), canMove.has(s.id), b);
    this.drawAttackAnimation(now);
  }

  drawAttackAnimation(now) {
    const a = this.animation;
    if (!a) return;
    const ctx = this.ctx;
    const elapsed = now - a.started;
    const travel = 190;
    const t = Math.max(0, Math.min(1, elapsed / travel));
    const x1 = a.from.x * TILE + TILE / 2, y1 = a.from.y * TILE + TILE / 2;
    const x2 = a.to.x * TILE + TILE / 2, y2 = a.to.y * TILE + TILE / 2;
    const x = x1 + (x2 - x1) * t, y = y1 + (y2 - y1) * t;

    ctx.save();
    const hitStart = a.melee ? 45 : travel;
    if (elapsed >= hitStart) {
      const p = Math.min(1, (elapsed - hitStart) / (a.duration - hitStart));
      const alpha = Math.max(0, 0.72 * (1 - p));
      ctx.fillStyle = `rgba(220, 35, 38, ${alpha * 0.48})`;
      ctx.beginPath(); ctx.arc(x2, y2, 12 + p * 22, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255, 66, 58, ${alpha})`;
      ctx.lineWidth = 4 * (1 - p) + 1;
      ctx.beginPath(); ctx.arc(x2, y2, 10 + p * 22, 0, Math.PI * 2); ctx.stroke();
    }

    if (a.melee) {
      if (elapsed < 150) {
        const p = Math.min(1, elapsed / 150);
        const spread = 8 + p * 15;
        ctx.lineCap = 'round';
        ctx.shadowColor = '#fff0d0'; ctx.shadowBlur = 10;
        ctx.strokeStyle = `rgba(255, 239, 211, ${1 - p * 0.45})`;
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(x2 - spread, y2 + spread); ctx.lineTo(x2 + spread, y2 - spread); ctx.stroke();
        ctx.strokeStyle = `rgba(255, 116, 86, ${0.9 - p * 0.5})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(x2 - spread, y2 - spread * 0.45); ctx.lineTo(x2 + spread, y2 + spread * 0.45); ctx.stroke();
      }
    } else if (elapsed < travel) {
      ctx.translate(x, y);
      ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
      ctx.shadowColor = '#ffd36a'; ctx.shadowBlur = 12;
      ctx.fillStyle = '#d98532';
      ctx.beginPath(); ctx.ellipse(0, 0, 10, 4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff1b0';
      ctx.beginPath(); ctx.arc(6, 0, 2.4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  drawStack(ctx, s, selected, hitNow, hitMove, b) {
    const cx = s.x * TILE + TILE / 2, cy = s.y * TILE + TILE / 2 - 4;
    const active = s.side === b.turn;
    const colour = this.sideColor(s.side);
    const radius = 29;

    ctx.save();
    ctx.globalAlpha = active && s.attacked ? 0.55 : 1;

    if (hitNow || hitMove) {
      ctx.lineWidth = hitNow ? 5 : 3;
      ctx.strokeStyle = hitNow ? '#ff4a3d' : 'rgba(255,150,70,0.9)';
      ctx.setLineDash(hitNow ? [] : [6, 5]);
      ctx.beginPath(); ctx.arc(cx, cy, 36, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }

    const baseKey = UNIT_SPRITE[s.type] ?? s.type;
    const roleSuffix = s.side === 'A' ? '_atk' : '_def';
    const unitKey = `${baseKey}${roleSuffix}`;
    drawUnitStack(
      ctx,
      unitKey,
      colour,
      cx - radius,
      cy - radius,
      radius * 2,
      this.sprites,
      (c) => {
        c.beginPath();
        c.arc(cx, cy, radius, 0, Math.PI * 2);
        c.fillStyle = colour;
        c.fill();
      }
    );

    // Selection/team ring stays on top of either the sprite or the fallback disc.
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.lineWidth = selected ? 5 : 3;
    ctx.strokeStyle = selected ? '#f6cf63' : 'rgba(255,255,255,0.9)';
    ctx.stroke();

    // Corner type badge
    ctx.fillStyle = 'rgba(8,14,20,0.55)';
    ctx.beginPath(); ctx.arc(cx - 20, cy - 20, 11, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 12px system-ui, sans-serif';
    ctx.fillText(GLYPH[s.type], cx - 20, cy - 20);

    // Stack count
    ctx.font = '800 24px system-ui, sans-serif';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.strokeText(String(B.count(s)), cx, cy + 1);
    ctx.fillText(String(B.count(s)), cx, cy + 1);

    // HP bar
    const max = s.n0 * 10, w = 52;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(cx - w / 2, cy + 33, w, 7);
    const frac = Math.max(0, Math.min(1, s.hp / max));
    ctx.fillStyle = frac > 0.5 ? '#58c27d' : frac > 0.25 ? '#e5b43c' : '#dc5a4b';
    ctx.fillRect(cx - w / 2, cy + 33, w * frac, 7);

    ctx.restore();
  }

  panel() {
    const b = this.b, info = this.vm;
    const root = this.root;
    const tname = info.territoryName || b.territory;
    const nameA = esc(b.names.A), nameD = esc(b.names.D);
    root.querySelector('#bTitle').innerHTML =
      `<span class="dot" style="background:${this.sideColor('A')}"></span>${nameA} <em>attacks</em> <span class="dot" style="background:${this.sideColor('D')}"></span>${nameD}`;
    const turnName = b.turn === 'A' ? b.names.A : b.names.D;
    const extras = [b.terrain, b.fortress ? 'fortress' : ''].filter(Boolean).join(', ');
    root.querySelector('#bInfo').innerHTML =
      `<div><b>${esc(tname)}</b> (${esc(extras)})</div>
       <div>Round <b>${Math.min(b.round, b.maxRounds)}</b> of ${b.maxRounds}</div>
       <div class="turnline"><span class="dot" style="background:${this.sideColor(b.turn)}"></span><b>${esc(turnName)}</b>\u2019s turn${info.human || info.waiting ? '' : ' (computer)'}</div>`;
    const row = s => {
      const canAct = s.side === b.turn && !s.attacked;
      const mark = canAct ? (s.moved ? 'moved · action left' : 'action left') : s.side === b.turn ? 'spent' : '';
      return `<div class="srow ${s.id === this.sel ? 'sel' : ''} ${canAct ? 'can-act' : ''}"><span class="dot" style="background:${this.sideColor(s.side)}"></span>${UNITS[s.type].name} \u00d7${B.count(s)} <small>${Math.ceil(s.hp)}/${s.n0 * 10} hp ${mark}</small></div>`;
    };
    root.querySelector('#bStacks').innerHTML = b.stacks.filter(s => s.hp > 0).map(row).join('');
    root.querySelector('#bLog').innerHTML = b.log.slice(-7).map(l => `<div>${esc(l)}</div>`).join('');
    const human = info.human;
    root.querySelector('#bEnd').disabled = !human;
    root.querySelector('#bAuto').disabled = !human || !!info.noAuto;
    root.querySelector('#bRetreat').disabled = !(human && b.turn === 'A');
    root.querySelector('#bHint').textContent = human
      ? (this.sel ? `Blue tiles: move. Click a ringed enemy to attack (dashed ring: move, then attack).${UNITS[B.getStack(b, this.sel)?.type]?.range > 1 ? ' Orange tiles: attack range.' : ''}`
                  : 'Select one of your units. Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.')
      : info.waiting || 'The computer is playing\u2026';
  }
}
