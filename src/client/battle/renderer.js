// Pure canvas rendering routines for the tactical battle grid and unit stacks.

import { UNITS } from '../../shared/data.js';
import * as B from '../../shared/battle.js';
import { drawTile, drawUnitStack } from '../drawHelpers.js';
import { GLYPH, TILE, TILE_COL, TILE_SPRITE, UNIT_SPRITE } from './constants.js';

export function drawBattleBoard(ctx, b, { selId, vm, sprites }) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  drawTiles(ctx, b, sprites);
  drawGrid(ctx, b);
  drawReadyHighlights(ctx, b);

  const sel = selId ? B.getStack(b, selId) : null;
  const { canNow, canMove } = sel && vm.human
    ? drawSelectionOverlays(ctx, b, sel)
    : { canNow: new Set(), canMove: new Set() };

  for (const s of b.stacks) {
    if (s.hp <= 0) continue;
    drawStack(ctx, s, {
      selected: s.id === selId,
      hitNow: canNow.has(s.id),
      hitMove: canMove.has(s.id),
      active: s.side === b.turn,
      colour: vm.colors[s.side],
      sprites,
    });
  }
}

function drawTiles(ctx, b, sprites) {
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const t = b.tiles[y][x];
      const px = x * TILE;
      const py = y * TILE;

      // Keep the checkerboard base fill underneath so transparent PNGs sit on ground.
      ctx.fillStyle = TILE_COL[t][(x + y) % 2];
      ctx.fillRect(px, py, TILE, TILE);

      const spriteKey = TILE_SPRITE[t];
      if (!spriteKey) continue;
      drawTile(ctx, spriteKey, px, py, TILE, sprites, (c, fx, fy, fw, fh) => {
        drawTileFallback(c, t, fx, fy, fw, fh);
      });
    }
  }
}

function drawTileFallback(c, t, fx, fy, fw, fh) {
  const cx = fx + fw / 2;
  const cy = fy + fh / 2;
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
}

function drawGrid(ctx, b) {
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= b.w; i++) {
    ctx.beginPath();
    ctx.moveTo(i * TILE, 0);
    ctx.lineTo(i * TILE, b.h * TILE);
    ctx.stroke();
  }
  for (let j = 0; j <= b.h; j++) {
    ctx.beginPath();
    ctx.moveTo(0, j * TILE);
    ctx.lineTo(b.w * TILE, j * TILE);
    ctx.stroke();
  }
}

function drawReadyHighlights(ctx, b) {
  // Soft green tiles identify living units that can still act this turn.
  for (const s of b.stacks) {
    if (s.hp <= 0 || s.side !== b.turn || s.attacked) continue;
    const px = s.x * TILE;
    const py = s.y * TILE;
    ctx.fillStyle = 'rgba(86, 190, 112, 0.2)';
    ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 4);
    ctx.strokeStyle = 'rgba(120, 225, 145, 0.6)';
    ctx.lineWidth = 2;
    ctx.strokeRect(px + 3, py + 3, TILE - 6, TILE - 6);
  }
}

function drawSelectionOverlays(ctx, b, sel) {
  const canNow = new Set();
  const canMove = new Set();

  for (const k of B.reachable(b, sel).keys()) {
    const [x, y] = k.split(',').map(Number);
    ctx.fillStyle = 'rgba(80,170,255,0.38)';
    ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
    if (!sel.attacked) {
      for (const t of B.targetsFrom(b, sel, x, y)) canMove.add(t.id);
    }
  }

  const range = UNITS[sel.type].range;
  if (!sel.attacked && range > 1) {
    ctx.fillStyle = 'rgba(242, 145, 55, 0.3)';
    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        if (x === sel.x && y === sel.y) continue;
        if (Math.abs(sel.x - x) + Math.abs(sel.y - y) > range) continue;
        ctx.fillRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
      }
    }
  }

  if (!sel.attacked) {
    for (const t of B.targetsFrom(b, sel, sel.x, sel.y)) canNow.add(t.id);
  }

  return { canNow, canMove };
}

function drawStack(ctx, s, { selected, hitNow, hitMove, active, colour, sprites }) {
  const cx = s.x * TILE + TILE / 2;
  const cy = s.y * TILE + TILE / 2 - 4;
  const radius = 29;

  ctx.save();
  ctx.globalAlpha = active && s.attacked ? 0.55 : 1;

  if (hitNow || hitMove) {
    ctx.lineWidth = hitNow ? 5 : 3;
    ctx.strokeStyle = hitNow ? '#ff4a3d' : 'rgba(255,150,70,0.9)';
    ctx.setLineDash(hitNow ? [] : [6, 5]);
    ctx.beginPath();
    ctx.arc(cx, cy, 36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const baseKey = UNIT_SPRITE[s.type] ?? s.type;
  const unitKey = `${baseKey}${s.side === 'A' ? '_atk' : '_def'}`;
  drawUnitStack(ctx, unitKey, colour, cx - radius, cy - radius, radius * 2, sprites, c => {
    c.beginPath();
    c.arc(cx, cy, radius, 0, Math.PI * 2);
    c.fillStyle = colour;
    c.fill();
  });

  // Selection/team ring stays on top of either the sprite or the fallback disc.
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.lineWidth = selected ? 5 : 3;
  ctx.strokeStyle = selected ? '#f6cf63' : 'rgba(255,255,255,0.9)';
  ctx.stroke();

  // Corner type badge
  ctx.fillStyle = 'rgba(8,14,20,0.55)';
  ctx.beginPath();
  ctx.arc(cx - 20, cy - 20, 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.fillText(GLYPH[s.type] ?? UNITS[s.type]?.short?.[0] ?? '?', cx - 20, cy - 20);

  // Stack count
  ctx.font = '800 24px system-ui, sans-serif';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.strokeText(String(B.count(s)), cx, cy + 1);
  ctx.fillText(String(B.count(s)), cx, cy + 1);

  // HP bar
  const max = s.n0 * B.unitHp(s.type);
  const w = 52;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(cx - w / 2, cy + 33, w, 7);
  const frac = Math.max(0, Math.min(1, s.hp / max));
  ctx.fillStyle = frac > 0.5 ? '#58c27d' : frac > 0.25 ? '#e5b43c' : '#dc5a4b';
  ctx.fillRect(cx - w / 2, cy + 33, w * frac, 7);

  ctx.restore();
}
