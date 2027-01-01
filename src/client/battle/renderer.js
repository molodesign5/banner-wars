// Pure canvas rendering routines for the tactical hex grid, modifier badges, and unit stacks.

import * as B from '../../shared/battle.js';
import { drawTile, drawUnitStack } from '../drawHelpers.js';
import { GLYPH, TILE_COL, TILE_SPRITE, UNIT_SPRITE } from './constants.js';
import { hexCenter, hexMetrics, hexPolygon } from './hex.js';

export function drawBattleBoard(ctx, b, { selId, hover, hex, tileBadges, preview, pendingPreview, vm, sprites, units, infoCard }) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  const m = hex ?? hexMetrics(ctx.canvas.width, ctx.canvas.height, b.w, b.h);

  drawTiles(ctx, b, m, sprites);
  drawGrid(ctx, b, m);
  drawTileBadges(ctx, b, m, tileBadges);
  drawTerrainInfoBadges(ctx, b, m);
  drawReadyHighlights(ctx, b, m);

  const sel = selId ? B.getStack(b, selId) : null;
  const { canNow, canMove } = sel && vm.human
    ? drawSelectionOverlays(ctx, b, m, sel, units)
    : { canNow: new Set(), canMove: new Set() };

  if (hover && hover.x >= 0 && hover.y >= 0 && hover.x < b.w && hover.y < b.h) {
    traceHex(ctx, hover.x, hover.y, m, 2);
    ctx.strokeStyle = 'rgba(255, 245, 200, 0.85)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  if (preview?.from && sel && (preview.from[0] !== sel.x || preview.from[1] !== sel.y)) {
    traceHex(ctx, preview.from[0], preview.from[1], m, 3);
    ctx.strokeStyle = 'rgba(246, 207, 99, 0.9)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (const s of b.stacks) {
    if (s.hp <= 0) continue;
    let status = 'ready';
    if (Array.isArray(b.activatedStacks) && b.activatedStacks.includes(s.id)) status = 'spent';
    else if (s.id === selId) status = 'selected';
    drawStack(ctx, s, m, {
      selected: s.id === selId,
      hitNow: canNow.has(s.id),
      hitMove: canMove.has(s.id),
      active: s.side === b.turn,
      colour: vm.colors[s.side],
      sprites,
      units,
      status,
    });
  }

  // Keep the terrain info badge above the selected unit's yellow selection ring.
  if (selId) {
    const selStack = B.getStack(b, selId);
    if (selStack && selStack.hp > 0 && B.tileModifiers(b, selStack.x, selStack.y).length) {
      drawTerrainInfoBadge(ctx, m, selStack.x, selStack.y);
    }
  }

  drawUnitInfoBadges(ctx, b, m);

  if (preview) {
    drawPreviewTooltip(ctx, m, preview);
    if (preview.moveCost !== undefined && preview.from) {
      drawMoveProjection(ctx, m, preview);
    }
    if (preview.attack) {
      if (preview.origin && preview.from && (preview.origin[0] !== preview.from[0] || preview.origin[1] !== preview.from[1])) {
        drawMoveProjection(ctx, m, { from: preview.origin, x: preview.from[0], y: preview.from[1], unitType: preview.unitType });
      }
      drawAttackIcon(ctx, m, preview);
    }
  }

  if (pendingPreview) {
    if (pendingPreview.moveCost !== undefined && pendingPreview.from) {
      drawMoveProjection(ctx, m, pendingPreview);
    }
    if (pendingPreview.attack) {
      if (pendingPreview.origin && pendingPreview.from && (pendingPreview.origin[0] !== pendingPreview.from[0] || pendingPreview.origin[1] !== pendingPreview.from[1])) {
        drawMoveProjection(ctx, m, { from: pendingPreview.origin, x: pendingPreview.from[0], y: pendingPreview.from[1], unitType: pendingPreview.unitType });
      }
      drawAttackIcon(ctx, m, pendingPreview);
    }
  }

  if (infoCard) {
    drawInfoCard(ctx, m, infoCard);
  }
}

function traceHex(ctx, x, y, m, inset = 0) {
  const pts = hexPolygon(x, y, m, inset);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function drawTiles(ctx, b, m, sprites) {
  const box = m.R * 2;
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const t = b.tiles[y][x];
      const { px, py } = hexCenter(x, y, m);

      ctx.save();
      traceHex(ctx, x, y, m, 0);
      ctx.clip();

      ctx.fillStyle = TILE_COL[t][(x + y) % 2];
      ctx.fillRect(px - m.R, py - m.R, box, box);

      const spriteKey = TILE_SPRITE[t];
      if (spriteKey) {
        drawTile(ctx, spriteKey, px - m.R, py - m.R, box, sprites, (c, fx, fy, fw, fh) => {
          drawTileFallback(c, t, fx, fy, fw, fh);
        });
      }
      ctx.restore();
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

function drawGrid(ctx, b, m) {
  ctx.strokeStyle = 'rgba(0,0,0,0.24)';
  ctx.lineWidth = 1.25;
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      traceHex(ctx, x, y, m, 0);
      ctx.stroke();
    }
  }
}

function drawTileBadges(ctx, b, m, tileBadges) {
  if (!tileBadges) return;
  ctx.save();
  ctx.font = '700 9px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const list = tileBadges.get(`${x},${y}`);
      if (!list?.length) continue;
      const { px, py } = hexCenter(x, y, m);
      const badge = list[0];
      const text = list.length > 1 ? `${badge.short}+` : badge.short;
      const measured = ctx.measureText(text);
      const textW = (measured && typeof measured.width === 'number') ? measured.width : text.length * 6;
      const pillW = Math.min(m.R * 1.45, Math.max(30, textW + 8));
      const pillH = 13;
      const by = py + m.R * 0.56;

      ctx.fillStyle = badge.kind === 'bonus'
        ? 'rgba(24, 92, 54, 0.86)'
        : 'rgba(128, 38, 34, 0.86)';
      drawRoundedRect(ctx, px - pillW / 2, by - pillH / 2, pillW, pillH, 4);
      ctx.fill();

      ctx.fillStyle = '#f6f8f5';
      ctx.fillText(text, px, by + 0.5);
    }
  }
  ctx.restore();
}

function drawReadyHighlights(ctx, b, m) {
  // Soft green hexes identify living units that can still act this turn.
  for (const s of b.stacks) {
    if (s.hp <= 0 || s.side !== b.turn || s.attacked) continue;
    traceHex(ctx, s.x, s.y, m, 2);
    ctx.fillStyle = 'rgba(86, 190, 112, 0.2)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120, 225, 145, 0.65)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawSelectionOverlays(ctx, b, m, sel, units) {
  const canNow = new Set();
  const canMove = new Set();
  const moveAllowed = B.battleMoveAllowed ? B.battleMoveAllowed(b) : true;

  for (const k of B.reachable(b, sel).keys()) {
    const [x, y] = k.split(',').map(Number);
    traceHex(ctx, x, y, m, 2);
    if (moveAllowed) {
      ctx.fillStyle = 'rgba(80,170,255,0.38)';
      ctx.fill();
    } else {
      ctx.save();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = 'rgba(100,116,139,0.6)';
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(148,163,184,0.8)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    if (!sel.attacked) {
      for (const t of B.targetsFrom(b, sel, x, y)) canMove.add(t.id);
    }
  }

  const range = units[sel.type].range;
  if (!sel.attacked && range > 1) {
    const { px, py } = hexCenter(sel.x, sel.y, m);
    ctx.save();
    ctx.fillStyle = 'rgba(242, 145, 55, 0.18)';
    ctx.strokeStyle = 'rgba(242, 145, 55, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px, py, range * m.R * 1.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (!sel.attacked) {
    for (const t of B.targetsFrom(b, sel, sel.x, sel.y)) canNow.add(t.id);
  }

  return { canNow, canMove };
}

function drawStack(ctx, s, m, { selected, hitNow, hitMove, active, colour, sprites, units, status = 'ready' }) {
  const { px: cx, py } = hexCenter(s.x, s.y, m);
  const scale = Math.min(1, m.R / 44);
  const cy = py - 5 * scale;
  const radius = Math.round(27 * scale);

  ctx.save();
  if (status === 'spent') ctx.globalAlpha = 0.65;
  else ctx.globalAlpha = active && s.attacked ? 0.55 : 1;

  if (hitNow || hitMove) {
    ctx.lineWidth = hitNow ? 4.5 : 3;
    ctx.strokeStyle = hitNow ? '#ff4a3d' : 'rgba(255,150,70,0.9)';
    ctx.setLineDash(hitNow ? [] : [6, 5]);
    traceHex(ctx, s.x, s.y, m, 1);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const unitDef = units[s.type];
  const sideSprite = s.side === 'A' ? unitDef?.spriteAtk : unitDef?.spriteDef;
  const sideSuffix = s.side === 'A' ? '_atk' : '_def';
  const unitKey = sideSprite
    ? sideSprite
    : unitDef?.sprite
      ? (/[/.]/.test(unitDef.sprite) || String(unitDef.sprite).trim().startsWith('<') ? unitDef.sprite : `${unitDef.sprite}${sideSuffix}`)
      : `${UNIT_SPRITE[s.type] ?? s.type}${sideSuffix}`;
  const hexBox = m.R * 2.1;
  ctx.save();
  traceHex(ctx, s.x, s.y, m, 0);
  ctx.clip();
  drawUnitStack(ctx, unitKey, colour, cx - hexBox / 2, py - hexBox / 2, hexBox, sprites, c => {
    c.beginPath();
    c.arc(cx, cy, radius, 0, Math.PI * 2);
    c.fillStyle = colour;
    c.fill();
  });
  ctx.restore();

  traceHex(ctx, s.x, s.y, m, 1);
  ctx.lineWidth = selected ? 4 : 2.5;
  ctx.strokeStyle = selected ? '#f6cf63' : 'rgba(255,255,255,0.85)';
  ctx.stroke();

  // Corner type badge
  const bOff = Math.round(18 * scale);
  const bRad = Math.max(8, Math.round(10 * scale));
  ctx.fillStyle = 'rgba(8,14,20,0.6)';
  ctx.beginPath();
  ctx.arc(cx - bOff, cy - bOff, bRad, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${Math.max(9, Math.round(11 * scale))}px system-ui, sans-serif`;
  ctx.fillText(GLYPH[s.type] ?? units[s.type]?.short?.[0] ?? '?', cx - bOff, cy - bOff);

  // Stack count
  ctx.font = `800 ${Math.max(15, Math.round(22 * scale))}px system-ui, sans-serif`;
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.strokeText(String(B.count(s)), cx, cy + 1);
  ctx.fillText(String(B.count(s)), cx, cy + 1);

  // HP bar positioned above the hex's bottom modifier pill
  const max = s.n0 * s.unitHp;
  const w = Math.round(46 * scale);
  const h = Math.max(5, Math.round(6 * scale));
  const barY = cy + radius + 3;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(cx - w / 2, barY, w, h);
  const frac = Math.max(0, Math.min(1, s.hp / max));
  ctx.fillStyle = frac > 0.5 ? '#58c27d' : frac > 0.25 ? '#e5b43c' : '#dc5a4b';
  ctx.fillRect(cx - w / 2, barY, w * frac, h);

  // Stack status badge
  if (status === 'ready') {
    traceHex(ctx, s.x, s.y, m, 3);
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (status === 'selected') {
    traceHex(ctx, s.x, s.y, m, 3);
    ctx.strokeStyle = '#f6cf63';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  } else if (status === 'spent') {
    const pillX = cx + radius - 6 * scale;
    const pillY = cy - radius + 6 * scale;
    ctx.fillStyle = 'rgba(14,18,24,0.9)';
    ctx.beginPath();
    ctx.arc(pillX, pillY, 7 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#9fd0ff';
    ctx.font = `700 ${Math.round(10 * scale)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('✓', pillX, pillY + 0.5);
  }

  ctx.restore();
}

function drawPreviewTooltip(ctx, m, preview) {
  const lines = [];
  if (preview.attack) {
    lines.push({
      text: `DMG ~${Math.round(preview.attack.total * 10) / 10} ±${preview.spread}%`,
      color: '#ffe39a',
      bold: true,
    });
    for (const f of preview.attack.factors) {
      const sign = f.pct > 0 ? '+' : '';
      lines.push({
        text: `${f.label}: ${sign}${f.pct}%`,
        color: f.kind === 'bonus' ? '#8be2a7' : '#ff9f96',
        bold: false,
      });
    }
    if (preview.counter) {
      lines.push({
        text: `Counter ~${Math.round(preview.counter.total * 10) / 10}`,
        color: '#ffb780',
        bold: false,
      });
    }
  } else {
    if (preview.moveCost !== undefined) {
      lines.push({ text: `Move: ${preview.moveCost} MP`, color: '#9fd0ff', bold: true });
    }
    // for (const b of preview.tileBadges ?? []) {
    //   lines.push({
    //     text: `${b.label} (${b.short})`,
    //     color: b.kind === 'bonus' ? '#8be2a7' : '#ff9f96',
    //     bold: false,
    //   });
    // }
  }
  if (!lines.length) return;

  ctx.save();
  ctx.font = '600 11px system-ui, sans-serif';
  let maxW = 0;
  for (const l of lines) maxW = Math.max(maxW, (ctx.measureText(l.text)?.width ?? l.text.length * 6));
  const padX = 9;
  const padY = 7;
  const lineH = 15;
  const boxW = maxW + padX * 2;
  const boxH = lines.length * lineH + padY * 2;

  const { px, py } = hexCenter(preview.x, preview.y, m);
  const bx = Math.min(ctx.canvas.width - boxW - 6, Math.max(6, px + m.R * 0.7));
  const by = Math.min(ctx.canvas.height - boxH - 6, Math.max(6, py - boxH / 2));

  ctx.fillStyle = 'rgba(14, 18, 24, 0.9)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, bx, by, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => {
    ctx.font = `${l.bold ? '800' : '600'} 11px system-ui, sans-serif`;
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, bx + padX, by + padY + lineH * (i + 0.5));
  });
  ctx.restore();
}

function drawInfoCard(ctx, m, card) {
  const { px, py } = hexCenter(card.x, card.y, m);
  const scale = Math.min(1, m.R / 44);
  const radius = 27 * scale;
  const colour = { good: '#8be2a7', bad: '#ff9f96', '': 'inherit' };

  ctx.save();
  ctx.font = '600 10px system-ui, sans-serif';
  const maxTextW = 230;
  const wrapped = [];
  for (const f of card.facts) {
    const words = f.text.split(' ');
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if ((ctx.measureText(t)?.width ?? t.length * 6) > maxTextW && cur) {
        wrapped.push({ text: cur, kind: f.kind });
        cur = w;
      } else {
        cur = t;
      }
    }
    if (cur) wrapped.push({ text: cur, kind: f.kind });
  }

  ctx.font = '700 11px system-ui, sans-serif';
  const titleW = ctx.measureText(card.title)?.width ?? card.title.length * 6;
  let boxW = Math.min(m.R * 8, Math.max(titleW, maxTextW) * 0.6 + 16);
  boxW = Math.max(150, Math.min(260, Math.max(titleW + 16, 150)));
  // refine width based on wrapped lines
  let maxLineW = titleW;
  ctx.font = '600 10px system-ui, sans-serif';
  for (const w of wrapped) maxLineW = Math.max(maxLineW, ctx.measureText(w.text)?.width ?? w.text.length * 6);
  boxW = Math.min(280, maxLineW + 16);

  const lineH = 13;
  const titleH = 16;
  const boxH = titleH + wrapped.length * lineH + 12;

  let bx = px - radius - 6 - boxW;
  let by = py - radius - 4;
  if (bx + boxW > ctx.canvas.width - 6) bx = ctx.canvas.width - boxW - 6;
  if (bx < 6) bx = 6;
  if (by + boxH > ctx.canvas.height - 6) by = ctx.canvas.height - boxH - 6;
  if (by < 6) by = 6;

  ctx.fillStyle = 'rgba(14, 18, 24, 0.92)';
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, bx, by, boxW, boxH, 6);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '700 11px system-ui, sans-serif';
  ctx.fillStyle = '#f6cf63';
  ctx.fillText(card.title, bx + 8, by + 6);

  ctx.font = '600 10px system-ui, sans-serif';
  wrapped.forEach((w, i) => {
    ctx.fillStyle = colour[w.kind] || '#e8e8e8';
    ctx.fillText(w.text, bx + 8, by + 6 + titleH + i * lineH);
  });

  ctx.restore();
}

function drawTerrainInfoBadge(ctx, m, x, y) {
  const scale = Math.min(1, m.R / 44);
  const { px, py } = hexCenter(x, y, m);
  const cx = px;
  const cy = py + m.R - 9 * scale;
  const r = 9 * scale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14,18,24,0.85)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(246,207,99,0.9)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#f6cf63';
  ctx.font = `700 ${Math.round(11 * scale)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('i', cx, cy + 0.5);
  ctx.restore();
}

function drawTerrainInfoBadges(ctx, b, m) {
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const mods = B.tileModifiers(b, x, y);
      if (!mods.length) continue;
      drawTerrainInfoBadge(ctx, m, x, y);
    }
  }
}

function drawUnitInfoBadge(ctx, m, x, y) {
  const scale = Math.min(1, m.R / 44);
  const { px, py } = hexCenter(x, y, m);
  const cx = px;
  const cy = py + m.R - 9 * scale;
  const r = 9 * scale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14,18,24,0.85)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(246,207,99,0.9)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#f6cf63';
  ctx.font = `700 ${Math.round(11 * scale)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('i', cx, cy + 0.5);
  ctx.restore();
}

function drawUnitInfoBadges(ctx, b, m) {
  for (const s of b.stacks) {
    if (s.hp <= 0) continue;
    drawUnitInfoBadge(ctx, m, s.x, s.y);
  }
}



function drawMoveProjection(ctx, m, preview) {
  const from = hexCenter(preview.from[0], preview.from[1], m);
  const to = hexCenter(preview.x, preview.y, m);
  const scale = Math.min(1, m.R / 44);
  ctx.save();
  ctx.strokeStyle = 'rgba(159, 208, 255, 0.9)';
  ctx.fillStyle = 'rgba(159, 208, 255, 0.9)';
  ctx.lineWidth = 3 * scale;
  ctx.beginPath();
  ctx.moveTo(from.px, from.py);
  ctx.lineTo(to.px, to.py);
  ctx.stroke();
  const angle = Math.atan2(to.py - from.py, to.px - from.px);
  const head = 8 * scale;
  ctx.beginPath();
  ctx.moveTo(to.px, to.py);
  ctx.lineTo(to.px - head * Math.cos(angle - Math.PI / 6), to.py - head * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(to.px - head * Math.cos(angle + Math.PI / 6), to.py - head * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
  const r = 16 * scale;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.arc(to.px, to.py, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(159, 208, 255, 0.25)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(159, 208, 255, 0.9)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#9fd0ff';
  ctx.font = `700 ${Math.round(12 * scale)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const glyph = preview.unitType ? (GLYPH[preview.unitType] ?? String(preview.unitType).toUpperCase().slice(0,1)) : 'U';
  ctx.fillText(glyph, to.px, to.py + 1);
  ctx.restore();
}

function drawAttackIcon(ctx, m, preview) {
  const to = hexCenter(preview.x, preview.y, m);
  const scale = Math.min(1, m.R / 44);
  const r = 18 * scale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(to.px, to.py, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(180, 40, 40, 0.75)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 120, 120, 0.95)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${Math.round(16 * scale)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const icon = preview.charge ? 'C' : (preview.melee ? 'M' : 'R');
  ctx.fillText(icon, to.px, to.py + 1);
  ctx.restore();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
