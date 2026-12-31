// Draws the strategic hex map on a canvas and turns pointer positions into territory ids / open slots.

import { total, movable, peekTileTemplate } from '../shared/rules.js';
import { drawBox, drawTile } from './drawHelpers.js';
import { axialToPixel, hexKey, openPlacementSlots, pixelToAxial, applyClassicHexLayout } from '../shared/hex.js';
import { createCamera } from './camera.js';
import { rulesFor } from '../shared/packs/index.js';
import { MAP_TERRAIN_SPRITE, TILE_KEYS, LEGACY_TILE_ALIASES } from '../shared/tileKeys.js';
import { activeSetupStep } from '../shared/engine/flowCursor.js';

const BADGE_R = 13;
const MAP_W = 960;
const MAP_H = 600;



const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const PARCHMENT = [214, 205, 176];

export const HEX_R = 64;
const HEX_BOX = HEX_R * (120 / 56);

// Convert territory list into axial coords (preserves explicit q/r; centers legacy 5x5 layout around 0,0)
export function layoutTerritoryHexes(territories, mapWidth = MAP_W, mapHeight = MAP_H) {
  const originX = mapWidth / 2, originY = mapHeight / 2;
  return applyClassicHexLayout(territories).map((t) => {
    const { x, y } = axialToPixel(t.q, t.r, HEX_R, originX, originY);
    return { ...t, q: t.q, r: t.r, x, y };
  });
}

function traceHexPath(ctx, cx, cy, radius) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    const px = cx + radius * Math.cos(a);
    const py = cy + radius * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function drawPlacementSlots(ctx, territories, hoverSlot, mapWidth = MAP_W, mapHeight = MAP_H) {
  const placed = new Set(territories.map((t) => hexKey(t.q, t.r)));
  for (const slot of openPlacementSlots(placed)) {
    const { x, y } = axialToPixel(slot.q, slot.r, HEX_R, mapWidth / 2, mapHeight / 2);
    const active = hoverSlot && hoverSlot.q === slot.q && hoverSlot.r === slot.r;
    ctx.save();
    traceHexPath(ctx, x, y, HEX_R);
    ctx.fillStyle = active ? 'rgba(246,207,99,0.22)' : 'rgba(242,236,216,0.06)';
    ctx.fill();
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = active ? 2.5 : 1.5;
    ctx.strokeStyle = active ? '#f6cf63' : 'rgba(242,236,216,0.35)';
    ctx.stroke();
    ctx.restore();
  }
}

export class MapView {
  constructor(canvas, { onClick, onHover, onLeave }, sprites = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sprites = sprites;
    this.hexes = layoutTerritoryHexes(rulesFor().territories);
    this.mapWidth = MAP_W;
    this.mapHeight = MAP_H;
    this.hexById = Object.fromEntries(this.hexes.map((h) => [h.id, h]));
    this.hoverSlot = null;
    this.placingTile = false;
    this.lastState = null;
    this.lastUi = null;
    this.pendingRot = 0;
    this.pendingSlot = null;
    this.actionBadges = [];

    this.unsubSprites = sprites?.subscribe(() => {
      if (this.lastState && this.lastUi) this.render(this.lastState, this.lastUi);
    }) ?? null;

    this.camera = createCamera(canvas, () => {
      if (this.lastState && this.lastUi) this.render(this.lastState, this.lastUi);
    });

    const pick = (ev) => {
      const action = this.actionAtEvent(ev);
      if (action) return { id: null, slot: null, action };

      const { q, r } = this.hexAtEvent(ev);
      const hit = this.hexes.find((h) => h.q === q && h.r === r) ?? null;
      const id = hit ? hit.id : null;
      let slot = !hit && this.placingTile && this.isOpenSlot(q, r) ? { q, r } : null;
      if (!id && !slot && this.lastState?.cursor?.stage === 'setup') {
        const step = activeSetupStep(this.lastState, rulesFor(this.lastState).flow);
        if (step?.id === 'build_map') {
          const R = rulesFor(this.lastState);
          const slots = R.rules?.movement?.validHexSlots ? R.rules.movement.validHexSlots(this.lastState) : [];
          if (slots.some(s => s.q === q && s.r === r)) slot = { q, r };
        }
      }
      return { id, slot, action: null };
    };

    canvas.addEventListener('click', (ev) => {
      if (this.camera.consumeDrag()) return;
      const { id, slot, action } = pick(ev);
      onClick(id, slot, action);
    });
    canvas.addEventListener('mousemove', (ev) => {
      const { id, slot, action } = pick(ev);
      if (canvas.style.cursor !== 'grabbing') {
        canvas.style.cursor = action ? 'pointer' : '';
      }
      onHover(id, ev, slot, action);
    });
    canvas.addEventListener('mouseleave', () => {
      if (canvas.style.cursor !== 'grabbing') {
        canvas.style.cursor = '';
      }
      onLeave();
    });
    canvas.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      onClick(null, null);
    });
  }

  destroy() {
    this.unsubSprites?.();
    this.camera.destroy();
  }

  syncHexes(st) {
    const R = rulesFor(st);
    this.mapWidth = R.config.mapWidth ?? MAP_W;
    this.mapHeight = R.config.mapHeight ?? MAP_H;
    const base = new Map(R.territories.map(t => [String(t.id), t]));
    const hexDefs = R.hexagones || R.data?.hexagones || {};
    const merged = Object.entries(st.territories).map(([id, s]) => {
      const m = { ...(base.get(id) ?? {}), ...s, id };
      const key = m.fortress ? 'fortress' : (m.railway ? 'railway' : m.terrain);
      const resolvedKey = LEGACY_TILE_ALIASES[key] || key;
      const def = hexDefs[resolvedKey] || Object.values(hexDefs).find(d => (d.terrain ?? d.id) === m.terrain && Boolean(d.fortress) === Boolean(m.fortress) && Boolean(d.railway) === Boolean(m.railway));
      if (!m.hexSprite) m.hexSprite = m.sprite || def?.sprite || 'hexTile';
      if (!m.sprite) m.sprite = m.hexSprite;
      if (!m.name) m.name = def?.name || m.terrain || id;
      return m;
    });
    this.hexes = layoutTerritoryHexes(merged, this.mapWidth, this.mapHeight);
    this.hexById = Object.fromEntries(this.hexes.map((h) => [h.id, h]));
  }

  fitToMap(st = this.lastState) {
    if (st) this.syncHexes(st);
    const canvasRect = this.canvas.getBoundingClientRect();
    const wrap = this.canvas.parentElement;
    const wrapRect = wrap?.getBoundingClientRect?.();
    const viewWidth = wrapRect && canvasRect.width > 0
      ? Math.min(this.canvas.width, wrap.clientWidth * this.canvas.width / canvasRect.width)
      : this.canvas.width;
    const viewHeight = wrapRect && canvasRect.height > 0
      ? Math.min(this.canvas.height, wrap.clientHeight * this.canvas.height / canvasRect.height)
      : this.canvas.height;
    const centerX = wrapRect && canvasRect.width > 0
      ? (wrapRect.left + wrap.clientWidth / 2 - canvasRect.left) * this.canvas.width / canvasRect.width
      : this.canvas.width / 2;
    const centerY = wrapRect && canvasRect.height > 0
      ? (wrapRect.top + wrap.clientHeight / 2 - canvasRect.top) * this.canvas.height / canvasRect.height
      : this.canvas.height / 2;
    if (!this.hexes.length) {
      this.camera.state.zoom = 1;
      this.camera.state.x = centerX - this.mapWidth / 2;
      this.camera.state.y = centerY - this.mapHeight / 2;
      if (this.lastState && this.lastUi) this.render(this.lastState, this.lastUi);
      return;
    }
    const pad = HEX_R * 1.18;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const h of this.hexes) {
      if (h.x - pad < minX) minX = h.x - pad;
      if (h.x + pad > maxX) maxX = h.x + pad;
      if (h.y - pad < minY) minY = h.y - pad;
      if (h.y + pad > maxY) maxY = h.y + pad;
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const zoom = Math.min(viewWidth / w, viewHeight / h);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    this.camera.state.zoom = Math.min(2.5, Math.max(0.1, zoom));
    this.camera.state.x = centerX - cx * this.camera.state.zoom;
    this.camera.state.y = centerY - cy * this.camera.state.zoom;
    if (this.lastState && this.lastUi) this.render(this.lastState, this.lastUi);
  }

  hexAtEvent(ev) {
    const { x, y } = this.camera.screenToWorld(ev);
    return pixelToAxial(x, y, HEX_R, this.mapWidth / 2, this.mapHeight / 2);
  }

  actionAtEvent(ev) {
    const { x, y } = this.camera.screenToWorld(ev);
    const rect = this.canvas.getBoundingClientRect();
    const cssToCanvas = this.canvas.width / rect.width;
    const minWorldHit = 22 * cssToCanvas / this.camera.state.zoom;
    return (this.actionBadges ?? []).find((b) => {
      const hitR = Math.max(b.r + 4, minWorldHit);
      return Math.hypot(x - b.x, y - b.y) <= hitR;
    }) ?? null;
  }

  territoryAtEvent(ev) {
    const { q, r } = this.hexAtEvent(ev);
    return this.hexes.find((h) => h.q === q && h.r === r) ?? null;
  }

  isOpenSlot(q, r) {
    const placed = new Set(this.hexes.map((h) => hexKey(h.q, h.r)));
    return openPlacementSlots(placed).some((s) => s.q === q && s.r === r);
  }

  /** ui = { selected, hover, moveTargets: Set, attackTargets: Set, showMovable: bool } */
  render(st, ui) {
    this.lastState = st;
    this.lastUi = ui;
    this.syncHexes(st);

    const ctx = this.ctx;
    this.drawSea(ctx);

    ctx.save();
    this.camera.apply(ctx);

    const setup = st?.cursor?.stage === 'setup';
    if (setup) {
      for (const h of this.hexes) this.drawTerritory(ctx, st, h, ui);
      const step = activeSetupStep(st, rulesFor(st).flow);
      const canAct = !!ui.setupCanAct;
      if (step?.id === 'build_map' && canAct) {
        const R = rulesFor(st);
        const slots = (R.rules?.movement?.validHexSlots ? R.rules.movement.validHexSlots(st) : []);
        const firstTile = this.hexes.length === 0;
        for (const s of slots) {
          const { x, y } = axialToPixel(s.q, s.r, HEX_R, this.mapWidth / 2, this.mapHeight / 2);
          ctx.save();
          traceHexPath(ctx, x, y, HEX_R);
          // With no tiles yet there is only one legal target. Give it a clear
          // filled landing pad so the first placement is obvious on phones.
          ctx.fillStyle = firstTile ? 'rgba(246,207,99,0.2)' : 'rgba(242,236,216,0.06)';
          ctx.fill();
          ctx.setLineDash(firstTile ? [] : [8, 6]);
          ctx.lineWidth = firstTile ? 4 : 2.5;
          ctx.strokeStyle = firstTile ? '#f6cf63' : 'rgba(242,236,216,0.65)';
          ctx.stroke();
          ctx.restore();
        }
        if (this.hoverSlot) {
          const { x, y } = axialToPixel(this.hoverSlot.q, this.hoverSlot.r, HEX_R, this.mapWidth / 2, this.mapHeight / 2);
          ctx.save();
          traceHexPath(ctx, x, y, HEX_R);
          ctx.fillStyle = 'rgba(246,207,99,0.22)';
          ctx.fill();
          ctx.restore();
        }
      }
      if (step?.id === 'place_units' && canAct) {
        const unownedExists = Object.values(st.territories).some(t => t.owner == null || t.owner < 0);
        for (const h of this.hexes) {
          const s = st.territories[h.id];
          if (!s) continue;
          const legal = unownedExists ? (s.owner == null || s.owner < 0) : (s.owner === st.cursor.activeSeat);
          if (!legal) continue;
          ctx.save();
          traceHexPath(ctx, h.x, h.y, HEX_R);
          ctx.setLineDash([6, 5]);
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#f6cf63';
          ctx.stroke();
          ctx.restore();
        }
      }
      this.actionBadges = [];
      ctx.restore();
      return;
    }

    if (this.placingTile) {
      drawPlacementSlots(ctx, this.hexes, this.hoverSlot, this.mapWidth, this.mapHeight);
    }
    if (this.placingTile && this.hoverSlot) {
      this.drawGhostTile(ctx, st, this.hoverSlot, this.pendingRot);
    }
    for (const h of this.hexes) {
      this.drawTerritory(ctx, st, h, ui);
    }

    this.actionBadges = this.computeActionBadges(ui);
    this.drawActionBadges(ctx, this.actionBadges);
    ctx.restore();
  }

  drawActionBadges(ctx, badges) {
    for (const b of badges) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.fillStyle = b.color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#18140f';
      ctx.stroke();

      ctx.fillStyle = '#fff';
      ctx.font = '700 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.icon, b.x, b.y + 0.5);
      ctx.restore();
    }
  }

  drawSea(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, this.mapHeight);
    g.addColorStop(0, '#173b4b'); g.addColorStop(1, '#0f2a37');
    ctx.fillStyle = g; ctx.fillRect(0, 0, this.mapWidth, this.mapHeight);
    ctx.strokeStyle = 'rgba(160,210,225,0.07)'; ctx.lineWidth = 1.5;
    for (let y = 18; y < MAP_H; y += 34) {
      ctx.beginPath();
    for (let x = 0; x <= this.mapWidth; x += 16) {
        const yy = y + Math.sin(x * 0.045 + y) * 3;
        if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    drawBox(ctx, 'compassRose', MAP_W - 118, MAP_H - 118, 96, 96, this.sprites, () => {});
  }

  drawTerritory(ctx, st, t, ui) {
    const s = st.territories[t.id];
    const { x, y } = t;
    const rotStep = s.rot > 5 ? Math.round(s.rot / 60) : (s.rot || 0);
    const rotRad = (((rotStep % 6) + 6) % 6) * (Math.PI / 3);

    const neutralColor = rulesFor(st).config.neutralColor;
    const color = (s.owner != null && s.owner >= 0) ? (st.players[s.owner]?.color ?? neutralColor) : neutralColor;
    const hexTint = (s.owner != null && s.owner >= 0)
      ? `rgb(${mix(hexRgb(color), PARCHMENT, 0.24).map(Math.round).join(',')})`
      : neutralColor;

    const fallbackHex = (c) => {
      traceHexPath(c, x, y, HEX_R);
      c.fillStyle = hexTint;
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = '#1d1a14';
      c.stroke();
    };

    const hexDefs = rulesFor(st).hexagones || rulesFor(st).data?.hexagones || {};
    const rawKey = t.fortress ? 'fortress' : (t.railway ? 'railway' : t.terrain);
    const hexKey = LEGACY_TILE_ALIASES[rawKey] || rawKey;
    const hexDef = hexDefs[hexKey] || Object.values(hexDefs).find(d => (d.terrain ?? d.id) === t.terrain && Boolean(d.fortress) === Boolean(t.fortress) && Boolean(d.railway) === Boolean(t.railway));
    const hexSpriteKey = t.hexSprite || t.sprite || hexDef?.sprite || 'hexTile';
    const label = t.name || hexDef?.name || t.terrain || t.id;
    drawBox(ctx, hexSpriteKey, x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, fallbackHex, hexTint);

    if (t.id === ui.selected) {
      drawBox(ctx, 'hexRingSelect', x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, () => {});
    } else if (ui.attackTargets && ui.attackTargets.has(t.id)) {
      drawBox(ctx, 'hexRingAttack', x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, () => {});
    } else if (ui.moveTargets && ui.moveTargets.has(t.id)) {
      drawBox(ctx, 'hexRingMove', x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, () => {});
    }

    // 2. Rotated tile artwork pass (60deg steps)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotRad);
    ctx.translate(-x, -y);
    ctx.lineJoin = 'round';

    // Terrain/fortress/railway are now rendered by the hexagon sprite itself.
    ctx.restore();

    if (s.buildings?.length) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x + 38, y + 34, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#5a3b22';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f2d18a';
      ctx.stroke();
      ctx.fillStyle = '#fff4d6';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.buildings.length), x + 38, y + 34);
      ctx.restore();
    }

    // 3. Upright name label, unit count badge, and movable dot
    ctx.save();
    ctx.font = '600 12px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(10,18,24,0.7)';
    ctx.strokeText(label, x, y - 22);
    ctx.fillStyle = '#f2ecd8';
    ctx.fillText(label, x, y - 22);

    const sel = t.id === ui.selected;
    ctx.beginPath();
    ctx.arc(x, y + 2, 15, 0, Math.PI * 2);
    const dark = mix(hexRgb(color), [10, 14, 20], 0.35);
    ctx.fillStyle = `rgb(${dark.map(Math.round).join(',')})`;
    ctx.fill();
    ctx.lineWidth = sel ? 3.5 : 2;
    ctx.strokeStyle = sel ? '#f4c658' : 'rgba(255,255,255,0.85)';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.fillText(String(total(s.units)), x, y + 3);

    if (ui.showMovable && s.owner === st.current && total(movable(s)) > 0 && total(s.units) > 1) {
      ctx.beginPath();
      ctx.arc(x + 12, y - 10, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#f4c658';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.stroke();
    }
    ctx.restore();
  }

  drawGhostTile(ctx, st, slot, rot = 0) {
    const { q, r } = slot;
    const { x, y } = axialToPixel(q, r, HEX_R, this.mapWidth / 2, this.mapHeight / 2);
    const template = peekTileTemplate(st.territories, q, r);
    const rotRad = (((rot % 6) + 6) % 6) * (Math.PI / 3);
    const tint = st.players[st.current]?.color ?? rulesFor(st).config.neutralColor;

    ctx.save();
    ctx.globalAlpha = 0.58;

    drawBox(ctx, 'hexTile', x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, (c) => {
      traceHexPath(c, x, y, HEX_R);
      c.fillStyle = tint;
      c.fill();
    }, tint);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotRad);
    ctx.translate(-x, -y);

    const terrainKey = MAP_TERRAIN_SPRITE[template.terrain];
    if (terrainKey) {
      drawTile(ctx, terrainKey, x - 44, y + 10, 22, this.sprites, () => {});
    }
    if (template.fortress) {
      drawTile(ctx, 'fortress', x + 23, y + 9, 18, this.sprites, () => {});
    }
    if (template.railway) {
      drawBox(ctx, 'caravan', x - 14, y + 23, 28, 28, this.sprites, () => {});
    }
    ctx.restore();

    // Gold dashed rim + upright orientation pip on the active edge (0..5)
    traceHexPath(ctx, x, y, HEX_R);
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#f6cf63';
    ctx.stroke();
    ctx.setLineDash([]);

    const edgeAngle = (Math.PI / 3) * (((rot % 6) + 6) % 6);
    const px = x + (HEX_R - 8) * Math.cos(edgeAngle);
    const py = y + (HEX_R - 8) * Math.sin(edgeAngle);
    ctx.beginPath();
    ctx.arc(px, py, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#f6cf63';
    ctx.fill();

    ctx.restore();
  }

  computeActionBadges(ui) {
    const badges = [];
    if (!ui?.selected || !ui.neighborActions?.size) return badges;
    const from = this.hexById[ui.selected];
    if (!from) return badges;

    for (const [toId, actions] of ui.neighborActions.entries()) {
      const to = this.hexById[toId];
      if (!to || !actions.length) continue;

      const mx = (from.x + to.x) * 0.5;
      const my = (from.y + to.y) * 0.5;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy) || 1;
      const tx = -dy / len;
      const ty = dx / len;
      const spacing = BADGE_R * 2 + 4;

      actions.forEach((action, idx) => {
        const offset = (idx - (actions.length - 1) / 2) * spacing;
        badges.push({
          ...action,
          x: mx + tx * offset,
          y: my + ty * offset,
          r: BADGE_R,
        });
      });
    }
    return badges;
  }

}
