// Draws the strategic hex map on a canvas and turns pointer positions into territory ids / open slots.

import { TERRITORIES, MAP_W, MAP_H, NEUTRAL_COLOR } from '../shared/data.ts';
import { total, movable, peekTileTemplate } from '../shared/rules.ts';
import { drawBox, drawTile } from './drawHelpers.ts';
import { axialToPixel, hexKey, openPlacementSlots, pixelToAxial } from '../shared/hex.ts';
import type { SpriteRenderer } from './drawHelpers.ts';

type UnitCounts = Record<'i' | 'c' | 'a', number>;

export interface HexSlot {
  q: number;
  r: number;
}

export interface TerritoryHex {
  id: string;
  name: string;
  terrain: string;
  q: number;
  r: number;
  x: number;
  y: number;
  rot?: number;
  fortress?: boolean;
  railway?: boolean;
  [key: string]: any;
}

export interface MapTerritoryState {
  owner: number;
  units: UnitCounts;
  locked?: UnitCounts;
  rot?: number;
  [key: string]: any;
}

export interface MapPlayer {
  color: string;
  [key: string]: any;
}

export interface MapGameState {
  current: number;
  players: MapPlayer[];
  territories: Record<string, MapTerritoryState>;
  [key: string]: any;
}

export interface MapUiState {
  selected: string | null;
  hover: string | null;
  moveTargets?: Set<string>;
  attackTargets?: Set<string>;
  showMovable?: boolean;
}

export interface MapViewCallbacks {
  onClick: (id: string | null, slot: HexSlot | null) => void;
  onHover: (id: string | null, ev: MouseEvent, slot: HexSlot | null) => void;
  onLeave: () => void;
}

export interface MapSpriteStore extends SpriteRenderer {
  subscribe: (listener: () => void) => () => void;
}

const MAP_TERRAIN_SPRITE: Record<string, string> = {
  plain: 'meadow',
  forest: 'forest',
  hill: 'hill',
  river: 'water',
};

const hexRgb = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

const mix = (
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

const PARCHMENT: [number, number, number] = [214, 205, 176];

export const HEX_R = 64;
const HEX_BOX = HEX_R * (120 / 56);
const ORIGIN_X = MAP_W / 2;
const ORIGIN_Y = MAP_H / 2;

// Convert territory list into axial coords (preserves explicit q/r; centers legacy 6x4 fallback around 0,0)
export function layoutTerritoryHexes(territories: readonly Record<string, any>[]): TerritoryHex[] {
  return territories.map((t, idx) => {
    const col = (idx % 6) - 2;
    const row = Math.floor(idx / 6) - 1;
    const q: number = t.q !== undefined ? t.q : col - Math.floor(row / 2);
    const r: number = t.r !== undefined ? t.r : row;
    const { x, y } = axialToPixel(q, r, HEX_R, ORIGIN_X, ORIGIN_Y);
    return { ...(t as TerritoryHex), q, r, x, y };
  });
}

function traceHexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    const px = cx + radius * Math.cos(a);
    const py = cy + radius * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function drawPlacementSlots(
  ctx: CanvasRenderingContext2D,
  territories: Array<{ q: number; r: number }>,
  hoverSlot: HexSlot | null,
): void {
  const placed = new Set(territories.map(t => hexKey(t.q, t.r)));
  for (const slot of openPlacementSlots(placed)) {
    const { x, y } = axialToPixel(slot.q, slot.r, HEX_R, ORIGIN_X, ORIGIN_Y);
    const active = Boolean(hoverSlot && hoverSlot.q === slot.q && hoverSlot.r === slot.r);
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
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  sprites: MapSpriteStore | null;
  hexes: TerritoryHex[];
  hexById: Record<string, TerritoryHex>;
  hoverSlot: HexSlot | null;
  placingTile: boolean;
  lastState: MapGameState | null;
  lastUi: MapUiState | null;
  pendingRot: number;
  unsubSprites: (() => void) | null;

  constructor(
    canvas: HTMLCanvasElement,
    { onClick, onHover, onLeave }: MapViewCallbacks,
    sprites: MapSpriteStore | null = null,
  ) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;
    this.sprites = sprites;
    this.hexes = layoutTerritoryHexes(TERRITORIES);
    this.hexById = Object.fromEntries(this.hexes.map(h => [h.id, h]));
    this.hoverSlot = null;
    this.placingTile = false;
    this.lastState = null;
    this.lastUi = null;
    this.pendingRot = 0;

    this.unsubSprites =
      sprites?.subscribe(() => {
        if (this.lastState && this.lastUi) this.render(this.lastState, this.lastUi);
      }) ?? null;

    const pick = (ev: MouseEvent): { id: string | null; slot: HexSlot | null } => {
      const { q, r } = this.hexAtEvent(ev);
      const hit = this.hexes.find(h => h.q === q && h.r === r) ?? null;
      const id = hit ? hit.id : null;
      const slot = !hit && this.placingTile && this.isOpenSlot(q, r) ? { q, r } : null;
      return { id, slot };
    };

    canvas.addEventListener('click', ev => {
      const { id, slot } = pick(ev);
      onClick(id, slot);
    });
    canvas.addEventListener('mousemove', ev => {
      const { id, slot } = pick(ev);
      onHover(id, ev, slot);
    });
    canvas.addEventListener('mouseleave', () => onLeave());
    canvas.addEventListener('contextmenu', ev => {
      ev.preventDefault();
      onClick(null, null);
    });
  }

  destroy(): void {
    this.unsubSprites?.();
  }

  syncHexes(st: MapGameState): void {
    const merged = Object.entries(st.territories).map(([id, s]) => ({
      ...(this.hexById[id] ?? {}),
      ...s,
      id,
    }));
    this.hexes = layoutTerritoryHexes(merged);
    this.hexById = Object.fromEntries(this.hexes.map(h => [h.id, h]));
  }

  hexAtEvent(ev: MouseEvent): HexSlot {
    const rect = this.canvas.getBoundingClientRect();
    const mx = (ev.clientX - rect.left) * (this.canvas.width / rect.width);
    const my = (ev.clientY - rect.top) * (this.canvas.height / rect.height);
    return pixelToAxial(mx, my, HEX_R, ORIGIN_X, ORIGIN_Y);
  }

  territoryAtEvent(ev: MouseEvent): TerritoryHex | null {
    const { q, r } = this.hexAtEvent(ev);
    return this.hexes.find(h => h.q === q && h.r === r) ?? null;
  }

  isOpenSlot(q: number, r: number): boolean {
    const placed = new Set(this.hexes.map(h => hexKey(h.q, h.r)));
    return openPlacementSlots(placed).some((s: HexSlot) => s.q === q && s.r === r);
  }

  /** ui = { selected, hover, moveTargets: Set, attackTargets: Set, showMovable: bool } */
  render(st: MapGameState, ui: MapUiState): void {
    this.lastState = st;
    this.lastUi = ui;
    this.syncHexes(st);

    const ctx = this.ctx;
    this.drawSea(ctx);
    if (this.placingTile) {
      drawPlacementSlots(ctx, this.hexes, this.hoverSlot);
    }
    if (this.placingTile && this.hoverSlot) {
      this.drawGhostTile(ctx, st, this.hoverSlot, this.pendingRot);
    }
    for (const h of this.hexes) {
      this.drawTerritory(ctx, st, h, ui);
    }
  }

  drawSea(ctx: CanvasRenderingContext2D): void {
    const g = ctx.createLinearGradient(0, 0, 0, MAP_H);
    g.addColorStop(0, '#173b4b');
    g.addColorStop(1, '#0f2a37');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, MAP_W, MAP_H);
    ctx.strokeStyle = 'rgba(160,210,225,0.07)';
    ctx.lineWidth = 1.5;
    for (let y = 18; y < MAP_H; y += 34) {
      ctx.beginPath();
      for (let x = 0; x <= MAP_W; x += 16) {
        const yy = y + Math.sin(x * 0.045 + y) * 3;
        if (x === 0) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
    drawBox(ctx, 'compassRose', MAP_W - 118, MAP_H - 118, 96, 96, this.sprites, () => {});
  }

  drawTerritory(ctx: CanvasRenderingContext2D, st: MapGameState, t: TerritoryHex, ui: MapUiState): void {
    const s = st.territories[t.id];
    const { x, y } = t;
    const rawRot = s.rot ?? 0;
    const rotStep = rawRot > 5 ? Math.round(rawRot / 60) : rawRot;
    const rotRad = (((rotStep % 6) + 6) % 6) * (Math.PI / 3);

    const color = s.owner >= 0 ? st.players[s.owner].color : NEUTRAL_COLOR;
    const hexTint =
      s.owner >= 0
        ? `rgb(${mix(hexRgb(color), PARCHMENT, 0.24).map(Math.round).join(',')})`
        : NEUTRAL_COLOR;

    const fallbackHex = (c: CanvasRenderingContext2D): void => {
      traceHexPath(c, x, y, HEX_R);
      c.fillStyle = hexTint;
      c.fill();
      c.lineWidth = 2.5;
      c.strokeStyle = '#1d1a14';
      c.stroke();
    };

    // 1. Upright edge-to-edge hex plate
    drawBox(ctx, 'hexTile', x - HEX_BOX / 2, y - HEX_BOX / 2, HEX_BOX, HEX_BOX, this.sprites, fallbackHex, hexTint);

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

    const terrainKey = MAP_TERRAIN_SPRITE[t.terrain];
    if (terrainKey) {
      drawTile(ctx, terrainKey, x - 44, y + 10, 22, this.sprites, c => {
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
          c.beginPath();
          c.arc(x - 36, y + 26, 9, Math.PI, 0);
          c.stroke();
          c.beginPath();
          c.arc(x - 24, y + 26, 7, Math.PI, 0);
          c.stroke();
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

    if (t.fortress) {
      drawTile(ctx, 'fortress', x + 23, y + 9, 18, this.sprites, c => {
        c.fillStyle = 'rgba(25,25,35,0.6)';
        c.fillRect(x + 24, y + 14, 16, 12);
        for (const dx of [24, 30, 36]) c.fillRect(x + dx, y + 10, 4, 5);
      });
    }

    if (t.railway) {
      drawBox(ctx, 'caravan', x - 14, y + 23, 28, 28, this.sprites, c => {
        c.strokeStyle = 'rgba(25,25,35,0.55)';
        c.lineWidth = 1.5;
        c.beginPath();
        c.moveTo(x - 20, y + 33);
        c.lineTo(x + 20, y + 33);
        c.moveTo(x - 20, y + 37);
        c.lineTo(x + 20, y + 37);
        c.stroke();
        c.setLineDash([2, 5]);
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(x - 20, y + 35);
        c.lineTo(x + 20, y + 35);
        c.stroke();
        c.setLineDash([]);
      });
    }
    ctx.restore();

    // 3. Upright name label, unit count badge, and movable dot
    ctx.save();
    ctx.font = '600 12px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(10,18,24,0.7)';
    ctx.strokeText(t.name, x, y - 22);
    ctx.fillStyle = '#f2ecd8';
    ctx.fillText(t.name, x, y - 22);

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

    if (ui.showMovable && s.owner === st.current && total(movable(s as any)) > 0 && total(s.units) > 1) {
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

  drawGhostTile(ctx: CanvasRenderingContext2D, st: MapGameState, slot: HexSlot, rot: number = 0): void {
    const { q, r } = slot;
    const { x, y } = axialToPixel(q, r, HEX_R, ORIGIN_X, ORIGIN_Y);
    const template = peekTileTemplate(st.territories, q, r);
    const rotRad = (((rot % 6) + 6) % 6) * (Math.PI / 3);
    const tint = st.players[st.current]?.color ?? NEUTRAL_COLOR;

    ctx.save();
    ctx.globalAlpha = 0.58;

    drawBox(
      ctx,
      'hexTile',
      x - HEX_BOX / 2,
      y - HEX_BOX / 2,
      HEX_BOX,
      HEX_BOX,
      this.sprites,
      c => {
        traceHexPath(c, x, y, HEX_R);
        c.fillStyle = tint;
        c.fill();
      },
      tint,
    );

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
}
