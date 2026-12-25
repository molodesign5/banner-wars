// Draws the strategic map on a canvas and turns pointer positions into territory ids.

import { TERRITORIES, MAP_W, MAP_H, NEUTRAL_COLOR } from '../shared/data.js';
import { GRID, CELL } from '../shared/mapgen.js';
import { hash2 } from '../shared/rng.js';
import { total, movable } from '../shared/rules.js';
import { drawTile } from './drawHelpers.js';

const MAP_TERRAIN_SPRITE = {
  forest: 'forest',
  hill: 'hill',
  river: 'water',
};

const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const TERRAIN_TINT = { forest: [[44, 92, 56], 0.2], hill: [[170, 140, 92], 0.16], river: [[70, 120, 150], 0.18], plain: [[0, 0, 0], 0] };
const PARCHMENT = [214, 205, 176];

export class MapView {
  constructor(canvas, { onClick, onHover, onLeave }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.off = document.createElement('canvas');
    this.off.width = GRID.cols; this.off.height = GRID.rows;
    this.octx = this.off.getContext('2d');
    this.img = this.octx.createImageData(GRID.cols, GRID.rows);

    const { cols, rows, cells } = GRID;
    this.border = new Uint8Array(cols * rows);
    this.shade = new Int8Array(cols * rows);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x, k = cells[i];
        if (k < 0) continue;
        let b = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          const k2 = nx < 0 || ny < 0 || nx >= cols || ny >= rows ? -1 : cells[ny * cols + nx];
          if (k2 !== k) { b = k2 < 0 ? 2 : Math.max(b, 1); if (b === 2) break; }
        }
        this.border[i] = b;
        this.shade[i] = Math.floor(hash2(x, y) * 9) - 4;
      }
    }

    const idAt = ev => {
      const r = canvas.getBoundingClientRect();
      const x = (ev.clientX - r.left) * (MAP_W / r.width);
      const y = (ev.clientY - r.top) * (MAP_H / r.height);
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return null;
      const k = cells[cy * cols + cx];
      return k >= 0 ? TERRITORIES[k].id : null;
    };
    canvas.addEventListener('click', ev => onClick(idAt(ev), ev));
    canvas.addEventListener('mousemove', ev => onHover(idAt(ev), ev));
    canvas.addEventListener('mouseleave', () => onLeave());
    canvas.addEventListener('contextmenu', ev => { ev.preventDefault(); onClick(null, ev); });
  }

  /** ui = { selected, hover, moveTargets: Set, attackTargets: Set, showMovable: bool } */
  render(st, ui) {
    const ctx = this.ctx;
    this.drawSea(ctx);
    this.paintLand(st, ui);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.off, 0, 0, MAP_W, MAP_H);
    for (const t of TERRITORIES) this.drawTerritory(ctx, st, t, ui);
  }

  paintLand(st, ui) {
    const { cols, rows, cells } = GRID;
    const base = TERRITORIES.map(t => {
      const o = st.territories[t.id].owner;
      let c = o >= 0 ? mix(hexRgb(st.players[o].color), PARCHMENT, 0.22) : hexRgb(NEUTRAL_COLOR);
      const [tc, ta] = TERRAIN_TINT[t.terrain];
      c = mix(c, tc, ta);
      if (t.id === ui.selected) c = mix(c, [255, 255, 255], 0.32);
      else if (ui.attackTargets && ui.attackTargets.has(t.id)) c = mix(c, [255, 196, 70], 0.4);
      else if (ui.moveTargets && ui.moveTargets.has(t.id)) c = mix(c, [130, 220, 255], 0.32);
      if (t.id === ui.hover) c = mix(c, [255, 255, 255], 0.14);
      return c;
    });
    const d = this.img.data;
    for (let i = 0; i < cols * rows; i++) {
      const k = cells[i], p = i * 4;
      if (k < 0) { d[p + 3] = 0; continue; }
      const c = base[k], s = this.shade[i], b = this.border[i];
      const f = b === 2 ? 0.38 : b === 1 ? 0.62 : 1;
      d[p] = Math.max(0, Math.min(255, (c[0] + s) * f));
      d[p + 1] = Math.max(0, Math.min(255, (c[1] + s) * f));
      d[p + 2] = Math.max(0, Math.min(255, (c[2] + s) * f));
      d[p + 3] = 255;
    }
    this.octx.putImageData(this.img, 0, 0);
  }

  drawSea(ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, MAP_H);
    g.addColorStop(0, '#173b4b'); g.addColorStop(1, '#0f2a37');
    ctx.fillStyle = g; ctx.fillRect(0, 0, MAP_W, MAP_H);
    ctx.strokeStyle = 'rgba(160,210,225,0.07)'; ctx.lineWidth = 1.5;
    for (let y = 18; y < MAP_H; y += 34) {
      ctx.beginPath();
      for (let x = 0; x <= MAP_W; x += 16) {
        const yy = y + Math.sin(x * 0.045 + y) * 3;
        if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
  }
  
  drawTerritory(ctx, st, t, ui) {
    const s = st.territories[t.id];
    const color = s.owner >= 0 ? st.players[s.owner].color : NEUTRAL_COLOR;
    const x = t.x, y = t.y;
    ctx.save();
    ctx.lineJoin = 'round';

    // Terrain glyph (left of badge)
    const terrainKey = MAP_TERRAIN_SPRITE[t.terrain];
    if (terrainKey) {
      drawTile(ctx, terrainKey, x - 44, y + 10, 22, this.sprites, (c) => {
        c.fillStyle = 'rgba(20,30,20,0.35)';
        c.strokeStyle = 'rgba(20,30,20,0.35)';
        c.lineWidth = 2;
        if (t.terrain === 'forest') {
          for (const dx of [-40, -32, -24]) {
            c.beginPath();
            c.moveTo(x + dx, y + 26);
            c.lineTo(x + dx + 5, y + 14);
            c.lineTo(x + dx + 10, y + 26);
            c.closePath();
            c.fill();
          }
        } else if (t.terrain === 'hill') {
          c.beginPath(); c.arc(x - 36, y + 26, 9, Math.PI, 0); c.stroke();
          c.beginPath(); c.arc(x - 24, y + 26, 7, Math.PI, 0); c.stroke();
        } else if (t.terrain === 'river') {
          for (const dy of [16, 23]) {
            c.beginPath();
            c.moveTo(x - 44, y + dy);
            c.quadraticCurveTo(x - 38, y + dy - 5, x - 32, y + dy);
            c.quadraticCurveTo(x - 26, y + dy + 5, x - 20, y + dy);
            c.stroke();
          }
        }
      });
    }

    // Fortress icon (right of badge)
    if (t.fortress) {
      drawTile(ctx, 'fortress', x + 23, y + 9, 18, this.sprites, (c) => {
        c.fillStyle = 'rgba(25,25,35,0.6)';
        c.fillRect(x + 24, y + 14, 16, 12);
        for (const dx of [24, 30, 36]) c.fillRect(x + dx, y + 10, 4, 5);
      });
    }

    // Railway icon (below badge)
    if (t.railway) {
      drawTile(ctx, 'railway', x - 20, y + 27, 16, this.sprites, (c) => {
        c.strokeStyle = 'rgba(25,25,35,0.55)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(x - 20, y + 33); c.lineTo(x + 20, y + 33);
        c.moveTo(x - 20, y + 37); c.lineTo(x + 20, y + 37);
        c.stroke();
        c.setLineDash([2, 5]);
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(x - 20, y + 35); c.lineTo(x + 20, y + 35);
        c.stroke();
        c.setLineDash([]);
      });
    }

    // Name
    ctx.font = '600 12px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(10,18,24,0.7)';
    ctx.strokeText(t.name, x, y - 22);
    ctx.fillStyle = '#f2ecd8';
    ctx.fillText(t.name, x, y - 22);

    // Badge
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

}
