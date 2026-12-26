// Renders the tactical battle (8x6 grid) and turns clicks into battle actions.

import { UNITS } from '../shared/data.js';
import * as B from '../shared/battle.js';
import { drawTile, drawUnitStack } from './drawHelpers.js';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export type Side = 'A' | 'D';
export type UnitTypeKey = 'i' | 'c' | 'a';
export type TerrainTileKey = 'p' | 'f' | 'h' | 'w';

export interface BattleStack {
  id: string;
  side: Side;
  type: UnitTypeKey;
  x: number;
  y: number;
  hp: number;
  n0: number;
  moved?: boolean;
  attacked?: boolean;
}

export interface BattleState {
  w: number;
  h: number;
  turn: Side;
  round: number;
  maxRounds: number;
  territory: string;
  terrain: string;
  fortress?: boolean;
  tiles: TerrainTileKey[][];
  stacks: BattleStack[];
  names: Record<Side, string>;
  log: string[];
}

export interface BattleViewModel {
  human: boolean;
  ctrl: number | Side;
  colors: Record<Side, string>;
  territoryName?: string;
}

export type BattleClientAction =
  | { type: 'BATTLE_MOVE'; by: number | Side; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; by: number | Side; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; by: number | Side; stack: string }
  | { type: 'BATTLE_END_TURN' | 'BATTLE_RETREAT' | 'BATTLE_AUTO'; by: number | Side };

type BattleActionPayload =
  | { type: 'BATTLE_MOVE'; stack: string; x: number; y: number }
  | { type: 'BATTLE_ATTACK'; stack: string; target: string }
  | { type: 'BATTLE_HOLD'; stack: string }
  | { type: 'BATTLE_END_TURN' | 'BATTLE_RETREAT' | 'BATTLE_AUTO' };

export interface DispatchResult {
  ok: boolean;
  error?: string;
}

export interface BattleApi {
  dispatch(action: BattleClientAction): DispatchResult | null;
}

export interface SpriteStoreLike {
  subscribe(listener: () => void): () => void;
}

// ------------------------------------------------------------------------------------------------
// Constants & Helpers
// ------------------------------------------------------------------------------------------------
const TILE_SPRITE: Record<TerrainTileKey, string> = {
  p: 'meadow',
  f: 'forest',
  h: 'hill',
  w: 'water',
};

const UNIT_SPRITE: Record<string, string> = {
  i: 'infantry',
  infantry: 'infantry',
  c: 'cavalry',
  cavalry: 'cavalry',
  a: 'artillery',
  artillery: 'artillery',
};

const TILE = 84;

const TILE_COL: Record<TerrainTileKey, [string, string]> = {
  p: ['#7f9c64', '#789460'],
  f: ['#47714a', '#426a45'],
  h: ['#a58f60', '#9d8859'],
  w: ['#2f6f91', '#2b6887'],
};

const GLYPH: Record<UnitTypeKey, string> = { i: 'I', c: 'C', a: 'A' };

const ESC_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, c => ESC_MAP[c] ?? c);

function qs<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing required BattleView element: ${selector}`);
  return el;
}

// ------------------------------------------------------------------------------------------------
// BattleView
// ------------------------------------------------------------------------------------------------
export class BattleView {
  private readonly root: HTMLElement;
  private readonly api: BattleApi;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly sprites: SpriteStoreLike | null;
  private readonly unsubSprites: (() => void) | null;

  private sel: string | null = null;
  private b: BattleState | null = null;
  private vm: BattleViewModel | null = null;

  constructor(root: HTMLElement, api: BattleApi, sprites: SpriteStoreLike | null = null) {
    this.root = root;
    this.api = api;
    this.canvas = qs<HTMLCanvasElement>(root, '#bCanvas');

    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;

    this.sprites = sprites;
    this.unsubSprites =
      sprites?.subscribe(() => {
        if (this.b) this.draw();
      }) ?? null;

    this.canvas.addEventListener('click', ev => this.onClick(ev));
    qs(root, '#bEnd').addEventListener('click', () => this.act({ type: 'BATTLE_END_TURN' }));
    qs(root, '#bRetreat').addEventListener('click', () => this.act({ type: 'BATTLE_RETREAT' }));
    qs(root, '#bAuto').addEventListener('click', () => this.act({ type: 'BATTLE_AUTO' }));
  }

  destroy(): void {
    this.unsubSprites?.();
  }

  private act(a: BattleActionPayload): DispatchResult | null {
    if (!this.vm || !this.vm.human) return null;
    return this.api.dispatch({ ...a, by: this.vm.ctrl });
  }

  update(b: BattleState, vm: BattleViewModel): void {
    this.b = b;
    this.vm = vm;
    this.root.hidden = false;

    if (this.sel) {
      const s = B.getStack(b, this.sel) as BattleStack | null;
      if (!s || s.hp <= 0 || s.side !== b.turn) this.sel = null;
    }

    this.draw();
    this.panel();
  }

  hide(): void {
    this.root.hidden = true;
    this.sel = null;
  }

  private sideColor(side: Side): string {
    return this.vm?.colors[side] ?? '#888888';
  }

  private onClick(ev: MouseEvent): void {
    if (!this.b || !this.vm || !this.vm.human) return;
    const b = this.b;
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor(((ev.clientX - r.left) * (this.canvas.width / r.width)) / TILE);
    const y = Math.floor(((ev.clientY - r.top) * (this.canvas.height / r.height)) / TILE);

    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;

    const here = B.stackAt(b, x, y) as BattleStack | null;
    const sel = this.sel ? (B.getStack(b, this.sel) as BattleStack | null) : null;

    if (here && here.side === b.turn) {
      this.sel = here.id;
      this.draw();
      this.panel();
      return;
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
      let bestSpot: [number, number] | null = null;
      let bestCost = Infinity;
      const reachableMap = B.reachable(b, sel) as Map<string, number>;

      for (const [k, c] of reachableMap) {
        const [tx, ty] = k.split(',').map(Number);
        if (Math.abs(tx - here.x) + Math.abs(ty - here.y) <= range && c < bestCost) {
          bestCost = c;
          bestSpot = [tx, ty];
        }
      }

      if (bestSpot) {
        const r1 = this.act({ type: 'BATTLE_MOVE', stack: sel.id, x: bestSpot[0], y: bestSpot[1] });
        if (r1?.ok) {
          this.act({ type: 'BATTLE_ATTACK', stack: sel.id, target: here.id });
        }
      }
      return;
    }

    const reachableMap = B.reachable(b, sel) as Map<string, number>;
    if (!here && reachableMap.has(`${x},${y}`)) {
      this.act({ type: 'BATTLE_MOVE', stack: sel.id, x, y });
      return;
    }

    this.sel = null;
    this.draw();
    this.panel();
  }

  draw(): void {
    const b = this.b;
    if (!b) return;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let y = 0; y < b.h; y++) {
      for (let x = 0; x < b.w; x++) {
        const t = b.tiles[y][x];
        const px = x * TILE;
        const py = y * TILE;

        // Keep the checkerboard base fill underneath so transparent PNGs sit on ground.
        ctx.fillStyle = TILE_COL[t][(x + y) % 2];
        ctx.fillRect(px, py, TILE, TILE);

        const spriteKey = TILE_SPRITE[t];
        if (spriteKey) {
          drawTile(
            ctx,
            spriteKey,
            px,
            py,
            TILE,
            this.sprites,
            (c: CanvasRenderingContext2D, fx: number, fy: number, fw: number, fh: number) => {
              const cx = fx + fw / 2;
              const cy = fy + fh / 2;
              c.fillStyle = 'rgba(15,25,15,0.32)';
              c.strokeStyle = 'rgba(15,25,15,0.32)';
              c.lineWidth = 3;

              if (t === 'f') {
                for (const [dx, dy] of [
                  [-18, 14],
                  [4, 18],
                  [20, 8],
                ] as const) {
                  c.beginPath();
                  c.moveTo(cx + dx - 9, cy + dy);
                  c.lineTo(cx + dx, cy + dy - 22);
                  c.lineTo(cx + dx + 9, cy + dy);
                  c.closePath();
                  c.fill();
                }
              } else if (t === 'h') {
                c.beginPath();
                c.arc(cx - 10, cy + 14, 20, Math.PI, 0);
                c.stroke();
                c.beginPath();
                c.arc(cx + 14, cy + 16, 14, Math.PI, 0);
                c.stroke();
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
            },
          );
        }
      }
    }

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

    const sel = this.sel ? (B.getStack(b, this.sel) as BattleStack | null) : null;
    const canNow = new Set<string>();
    const canMove = new Set<string>();

    if (sel && this.vm?.human) {
      const reachableMap = B.reachable(b, sel) as Map<string, number>;
      for (const k of reachableMap.keys()) {
        const [x, y] = k.split(',').map(Number);
        ctx.fillStyle = 'rgba(80,170,255,0.38)';
        ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
        if (!sel.attacked) {
          const targets = B.targetsFrom(b, sel, x, y) as BattleStack[];
          for (const t of targets) canMove.add(t.id);
        }
      }
      if (!sel.attacked) {
        const targets = B.targetsFrom(b, sel, sel.x, sel.y) as BattleStack[];
        for (const t of targets) canNow.add(t.id);
      }
    }

    for (const s of b.stacks) {
      if (s.hp > 0) {
        this.drawStack(ctx, s, s.id === this.sel, canNow.has(s.id), canMove.has(s.id), b);
      }
    }
  }

  private drawStack(
    ctx: CanvasRenderingContext2D,
    s: BattleStack,
    selected: boolean,
    hitNow: boolean,
    hitMove: boolean,
    b: BattleState,
  ): void {
    const cx = s.x * TILE + TILE / 2;
    const cy = s.y * TILE + TILE / 2 - 4;
    const active = s.side === b.turn;
    const colour = this.sideColor(s.side);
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
      (c: CanvasRenderingContext2D) => {
        c.beginPath();
        c.arc(cx, cy, radius, 0, Math.PI * 2);
        c.fillStyle = colour;
        c.fill();
      },
    );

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
    ctx.fillText(GLYPH[s.type], cx - 20, cy - 20);

    // Stack count
    ctx.font = '800 24px system-ui, sans-serif';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.strokeText(String(B.count(s)), cx, cy + 1);
    ctx.fillText(String(B.count(s)), cx, cy + 1);

    // HP bar
    const max = s.n0 * 10;
    const w = 52;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(cx - w / 2, cy + 33, w, 7);

    const frac = Math.max(0, Math.min(1, s.hp / max));
    ctx.fillStyle = frac > 0.5 ? '#58c27d' : frac > 0.25 ? '#e5b43c' : '#dc5a4b';
    ctx.fillRect(cx - w / 2, cy + 33, w * frac, 7);

    ctx.restore();
  }

  private panel(): void {
    const b = this.b;
    const info = this.vm;
    if (!b || !info) return;

    const root = this.root;
    const tname = info.territoryName || b.territory;
    const nameA = esc(b.names.A);
    const nameD = esc(b.names.D);

    qs(root, '#bTitle').innerHTML =
      `<span class="dot" style="background:${this.sideColor('A')}"></span>${nameA} <em>attacks</em> <span class="dot" style="background:${this.sideColor('D')}"></span>${nameD}`;

    const turnName = b.turn === 'A' ? b.names.A : b.names.D;
    const extras = [b.terrain, b.fortress ? 'fortress' : ''].filter(Boolean).join(', ');

    qs(root, '#bInfo').innerHTML =
      `<div><b>${esc(tname)}</b> (${esc(extras)})</div>
       <div>Round <b>${Math.min(b.round, b.maxRounds)}</b> of ${b.maxRounds}</div>
       <div class="turnline"><span class="dot" style="background:${this.sideColor(b.turn)}"></span><b>${esc(turnName)}</b>’s turn${info.human ? '' : ' (computer)'}</div>`;

    const row = (s: BattleStack): string => {
      const mark = s.side === b.turn ? (s.attacked ? 'done' : s.moved ? 'moved' : 'ready') : '';
      return `<div class="srow ${s.id === this.sel ? 'sel' : ''}"><span class="dot" style="background:${this.sideColor(s.side)}"></span>${UNITS[s.type].name} ×${B.count(s)} <small>${Math.ceil(s.hp)}/${s.n0 * 10} hp ${mark}</small></div>`;
    };

    qs(root, '#bStacks').innerHTML = b.stacks
      .filter(s => s.hp > 0)
      .map(row)
      .join('');

    qs(root, '#bLog').innerHTML = b.log
      .slice(-7)
      .map(l => `<div>${esc(l)}</div>`)
      .join('');

    const human = info.human;
    qs<HTMLButtonElement>(root, '#bEnd').disabled = !human;
    qs<HTMLButtonElement>(root, '#bAuto').disabled = !human;
    qs<HTMLButtonElement>(root, '#bRetreat').disabled = !(human && b.turn === 'A');
    qs(root, '#bHint').textContent = human
      ? this.sel
        ? 'Blue tiles: move. Click a ringed enemy to attack (dashed ring: move, then attack).'
        : 'Select one of your units. Infantry beat artillery, artillery beat cavalry, cavalry beat infantry.'
      : 'The computer is playing…';
  }
}
