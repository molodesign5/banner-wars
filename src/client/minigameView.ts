// Plays a mini-game on a canvas. The shared Runner is stepped at a fixed 60 Hz while every
// input is recorded as [frame, key]; the log is returned so the authority can replay it.

import { Runner, GAMES } from '../shared/minigames.ts';
import type { SpriteRenderer } from './drawHelpers.ts';

export type MinigameId = 'rail' | 'citadel';
export type MinigameInputKey = 'j' | 'a';
export type RecordedInput = [number, MinigameInputKey];

export interface PlayMinigameOptions {
  game: MinigameId;
  seed: number;
  color?: string;
}

export interface PlayMinigameOutput {
  inputs: RecordedInput[];
  result: any;
}

interface Obstacle {
  kind: 'gap' | 'crate' | 'spikes' | 'barrel' | 'guard' | string;
  x: number;
  w: number;
  h: number;
  dead?: boolean;
}

interface RunnerLike {
  completed: boolean;
  frame: number;
  x: number;
  y: number;
  lives: number;
  hits: number;
  invuln: number;
  atkT: number;
  done: boolean;
  obs: Obstacle[];
  g: {
    length: number;
    lives: number;
  };
  step: (input: { j: boolean; a: boolean }) => void;
  result: () => any;
}

type RunPhase = 'ready' | 'run' | 'over';

const W = 720;
const H = 360;
const GY = 270;
const PX = 150;

let activeRun: Promise<PlayMinigameOutput> | null = null;

/**
 * Plays one mini-game and resolves with { inputs, result }.
 * Only one run can be active: calling it again while a run is in progress returns the same promise
 * instead of starting a second run on top of the first.
 */
export function playMinigame({ game, seed, color = '#d2473f' }: PlayMinigameOptions): Promise<PlayMinigameOutput> {
  if (activeRun) return activeRun;
  // The control that started the run (e.g. a "Play" button) must not keep keyboard focus: Space and
  // Enter are game keys, and on a focused button they would "click" it again and restart the run.
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused instanceof HTMLElement) {
    focused.blur();
  }
  const root = document.getElementById('miniOverlay');
  if (!root) throw new Error('Missing required element: #miniOverlay');
  const canvas = root.querySelector<HTMLCanvasElement>('#miniCanvas');
  if (!canvas) throw new Error('Missing required element: #miniCanvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize 2D canvas context');
  const titleEl = root.querySelector<HTMLElement>('#miniTitle');
  const keysEl = root.querySelector<HTMLElement>('#miniKeys');
  const btnA = root.querySelector<HTMLElement>('#miniAttack');
  const btnJ = root.querySelector<HTMLElement>('#miniJump');
  if (!titleEl || !keysEl || !btnA || !btnJ) {
    throw new Error('Missing required mini-game HUD elements');
  }

  const g = GAMES[game];
  titleEl.textContent = g.title;
  keysEl.textContent = g.canAttack
    ? 'Space / ↑: jump    X / Enter: attack guards'
    : 'Space / ↑: jump';
  btnA.hidden = !g.canAttack;
  root.hidden = false;

  activeRun = new Promise<PlayMinigameOutput>(resolve => {
    const runner: RunnerLike = new Runner(game, seed);
    const inputs: RecordedInput[] = [];
    let pend: { j: boolean; a: boolean } = { j: false, a: false };
    let acc = 0;
    let last = performance.now();
    let phase: RunPhase = 'ready';
    const t0 = last;
    let endAt = 0;
    let raf = 0;
    const STEP = 1000 / 60;

    const press = (k: MinigameInputKey): void => {
      pend[k] = true;
    };
    const JUMP = ['Space', 'ArrowUp', 'KeyW'];
    const ATTACK = ['KeyX', 'KeyZ', 'Enter', 'KeyJ'];
    const onKey = (e: KeyboardEvent): void => {
      const isGameKey = JUMP.includes(e.code) || ATTACK.includes(e.code);
      if (!isGameKey) return;
      e.preventDefault();
      e.stopPropagation(); // never let a game key activate a button or scroll the page
      if (e.repeat) return;
      if (JUMP.includes(e.code)) press('j');
      else press('a');
    };
    // Space activates a focused button on key *release*, so the release must be swallowed too.
    const onKeyUp = (e: KeyboardEvent): void => {
      if (JUMP.includes(e.code) || ATTACK.includes(e.code)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onJump = (e: PointerEvent): void => {
      e.preventDefault();
      press('j');
    };
    const onAtk = (e: PointerEvent): void => {
      e.preventDefault();
      press('a');
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    btnJ.addEventListener('pointerdown', onJump);
    btnA.addEventListener('pointerdown', onAtk);

    function cleanup(): void {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      btnJ!.removeEventListener('pointerdown', onJump);
      btnA!.removeEventListener('pointerdown', onAtk);
      root!.hidden = true;
      activeRun = null;
    }

    function loop(now: number): void {
      acc += Math.min(100, now - last);
      last = now;
      if (phase === 'ready' && now - t0 > 1400) {
        phase = 'run';
        acc = 0;
      }
      if (phase === 'run') {
        while (acc >= STEP && !runner.done) {
          const inp = pend;
          pend = { j: false, a: false };
          if (inp.j) inputs.push([runner.frame, 'j']);
          if (inp.a) inputs.push([runner.frame, 'a']);
          runner.step(inp);
          acc -= STEP;
        }
        if (runner.done && !endAt) {
          endAt = now;
          phase = 'over';
        }
      } else {
        pend = { j: false, a: false };
      }
      draw(ctx!, runner, game, color, phase, now - t0);
      if (phase === 'over' && now - endAt > 1500) {
        cleanup();
        resolve({ inputs, result: runner.result() });
        return;
      }
      raf = requestAnimationFrame(loop);
    }
    raf = requestAnimationFrame(loop);
  });
  return activeRun;
}

// ------------------------------------------------------------------------------------------------
function draw(
  ctx: CanvasRenderingContext2D,
  r: RunnerLike,
  game: MinigameId,
  color: string,
  phase: RunPhase,
  elapsed: number,
  _sprites: SpriteRenderer | null = null,
): void {
  const cam = r.x - PX;
  if (game === 'rail') sceneRail(ctx, r, cam);
  else sceneCitadel(ctx, r, cam);
  for (const o of r.obs) {
    const sx = o.x - cam;
    if (sx > W + 60 || sx + o.w < -60) continue;
    drawObstacle(ctx, o, sx);
  }
  drawGoal(ctx, r, cam, game);
  drawPlayer(ctx, r, color);
  hud(ctx, r, phase, elapsed);
}

function sceneRail(ctx: CanvasRenderingContext2D, r: RunnerLike, cam: number): void {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0d1a3a');
  g.addColorStop(1, '#3a3260');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#e9e3c8';
  ctx.beginPath();
  ctx.arc(600, 60, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1c2748';
  ctx.beginPath();
  ctx.moveTo(0, GY);
  for (let x = 0; x <= W; x += 20) {
    ctx.lineTo(
      x,
      GY -
        70 -
        30 * Math.sin((x + cam * 0.15) * 0.011) -
        18 * Math.sin((x + cam * 0.15) * 0.031),
    );
  }
  ctx.lineTo(W, GY);
  ctx.closePath();
  ctx.fill();
  // train body
  ctx.fillStyle = '#4a515d';
  ctx.fillRect(0, GY, W, 14);
  ctx.fillStyle = '#343a45';
  ctx.fillRect(0, GY + 14, W, 70);
  ctx.fillStyle = '#262b34';
  for (let wx = -((cam % 260) + 260) % 260; wx < W; wx += 260) {
    ctx.fillRect(wx, GY, 4, 84);
  }
  // gaps
  for (const o of r.obs) {
    if (o.kind !== 'gap') continue;
    const sx = o.x - cam;
    if (sx > W || sx + o.w < 0) continue;
    ctx.fillStyle = '#0a0e1e';
    ctx.fillRect(sx, GY - 1, o.w, H);
  }
  // track
  ctx.fillStyle = '#16181f';
  ctx.fillRect(0, GY + 84, W, H - GY - 84);
  ctx.fillStyle = '#51463a';
  for (let tx = -((cam * 1.2) % 28); tx < W; tx += 28) {
    ctx.fillRect(tx, GY + 92, 14, 6);
  }
  ctx.fillStyle = '#7c8088';
  ctx.fillRect(0, GY + 90, W, 2);
}

function sceneCitadel(ctx: CanvasRenderingContext2D, r: RunnerLike, cam: number): void {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1a1032');
  g.addColorStop(1, '#5d2f4f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  for (let i = 0; i < 40; i++) ctx.fillRect((i * 97) % W, (i * 53) % 120, 2, 2);
  // distant towers
  ctx.fillStyle = '#2a1c40';
  for (let i = -1; i < 8; i++) {
    const x = i * 130 - ((cam * 0.2) % 130);
    ctx.fillRect(x, GY - 130, 46, 130);
    ctx.fillRect(x - 4, GY - 142, 54, 12);
    ctx.fillRect(x + 80, GY - 90, 38, 90);
  }
  // parapet behind the runner
  ctx.fillStyle = '#4b4360';
  for (let x = -((cam * 0.6) % 60) - 60; x < W; x += 60) {
    ctx.fillRect(x, GY - 22, 32, 22);
  }
  // walkway
  ctx.fillStyle = '#6b6378';
  ctx.fillRect(0, GY, W, H - GY);
  ctx.fillStyle = '#857d93';
  ctx.fillRect(0, GY, W, 5);
  ctx.strokeStyle = 'rgba(30,25,45,0.45)';
  ctx.lineWidth = 1;
  for (let y = GY + 24, row = 0; y < H; y += 22, row++) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
    for (let x = -((cam % 60) + (row % 2) * 30) - 60; x < W; x += 60) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 22);
      ctx.stroke();
    }
  }
  for (const o of r.obs) {
    if (o.kind !== 'gap') continue;
  }
}

function drawObstacle(ctx: CanvasRenderingContext2D, o: Obstacle, sx: number): void {
  const base = GY;
  switch (o.kind) {
    case 'crate':
      ctx.fillStyle = '#8b6035';
      ctx.fillRect(sx, base - o.h, o.w, o.h);
      ctx.strokeStyle = '#5a3c20';
      ctx.lineWidth = 2;
      ctx.strokeRect(sx + 1, base - o.h + 1, o.w - 2, o.h - 2);
      ctx.beginPath();
      ctx.moveTo(sx, base - o.h);
      ctx.lineTo(sx + o.w, base);
      ctx.moveTo(sx + o.w, base - o.h);
      ctx.lineTo(sx, base);
      ctx.stroke();
      break;
    case 'spikes':
      ctx.fillStyle = '#c9ced6';
      for (let i = 0; i < 4; i++) {
        const w = o.w / 4;
        ctx.beginPath();
        ctx.moveTo(sx + i * w, base);
        ctx.lineTo(sx + i * w + w / 2, base - o.h);
        ctx.lineTo(sx + (i + 1) * w, base);
        ctx.closePath();
        ctx.fill();
      }
      break;
    case 'barrel':
      ctx.fillStyle = '#7a4f2c';
      ctx.fillRect(sx, base - o.h, o.w, o.h);
      ctx.fillStyle = '#3d3d46';
      ctx.fillRect(sx, base - o.h + 6, o.w, 4);
      ctx.fillRect(sx, base - 10, o.w, 4);
      break;
    case 'guard':
      if (o.dead) {
        ctx.fillStyle = 'rgba(30,20,40,0.7)';
        ctx.fillRect(sx - 4, base - 6, o.w + 10, 6);
        break;
      }
      ctx.fillStyle = '#3b4252';
      ctx.fillRect(sx + 2, base - 56, 20, 56);
      ctx.fillStyle = '#d8b48d';
      ctx.beginPath();
      ctx.arc(sx + 12, base - 64, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#8f9aa8';
      ctx.beginPath();
      ctx.arc(sx + 12, base - 67, 10, Math.PI, 0);
      ctx.fill();
      ctx.fillStyle = '#a63d3d';
      ctx.fillRect(sx - 8, base - 54, 14, 40);
      ctx.strokeStyle = '#c9ced6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(sx + 24, base - 80);
      ctx.lineTo(sx + 24, base);
      ctx.stroke();
      break;
    default:
      break;
  }
}

function drawGoal(ctx: CanvasRenderingContext2D, r: RunnerLike, cam: number, game: MinigameId): void {
  const sx = r.g.length - cam;
  if (sx > W + 40) return;
  if (game === 'rail') {
    ctx.fillStyle = '#6b4a22';
    ctx.fillRect(sx, GY - 36, 54, 36);
    ctx.fillStyle = '#e5b43c';
    ctx.fillRect(sx + 4, GY - 32, 46, 8);
    ctx.fillStyle = '#e5b43c';
    ctx.fillRect(sx + 22, GY - 26, 10, 12);
  } else {
    ctx.strokeStyle = '#d8d2e0';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(sx, GY);
    ctx.lineTo(sx, GY - 120);
    ctx.stroke();
    ctx.fillStyle = '#e5b43c';
    ctx.beginPath();
    ctx.moveTo(sx, GY - 120);
    ctx.lineTo(sx + 52, GY - 104);
    ctx.lineTo(sx, GY - 88);
    ctx.closePath();
    ctx.fill();
  }
}

function drawPlayer(ctx: CanvasRenderingContext2D, r: RunnerLike, color: string): void {
  if (r.invuln > 0 && Math.floor(r.frame / 4) % 2 === 0) return;
  const x = PX;
  const y = GY - r.y;
  const run = r.y === 0 ? Math.sin(r.frame * 0.45) * 6 : 0;
  ctx.strokeStyle = '#1d2230';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + 6, y - 12);
  ctx.lineTo(x + 6 + run, y);
  ctx.moveTo(x + 12, y - 12);
  ctx.lineTo(x + 12 - run, y);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(x + 2, y - 28, 14, 18);
  ctx.fillStyle = '#e2bf9a';
  ctx.beginPath();
  ctx.arc(x + 9, y - 34, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1d2230';
  ctx.fillRect(x + 3, y - 40, 12, 3);
  if (r.atkT > 0) {
    ctx.strokeStyle = `rgba(255,255,255,${r.atkT / 10})`;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(x + 14, y - 22, 34, -1.1, 1.0);
    ctx.stroke();
  }
}

function hud(ctx: CanvasRenderingContext2D, r: RunnerLike, phase: RunPhase, elapsed: number): void {
  ctx.font = '700 22px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ff6a5c';
  ctx.fillText('♥'.repeat(Math.max(0, r.lives)) + '♡'.repeat(Math.max(0, r.g.lives - r.lives)), 14, 10);
  const pct = Math.min(1, r.x / r.g.length);
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(W - 214, 16, 200, 10);
  ctx.fillStyle = '#f0c75a';
  ctx.fillRect(W - 214, 16, 200 * pct, 10);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.fillStyle = '#fff';
  ctx.font = '800 54px Georgia, serif';
  let msg = '';
  if (phase === 'ready') msg = elapsed < 800 ? 'Get ready' : 'Go!';
  else if (phase === 'over') msg = r.completed ? (r.hits === 0 ? 'Perfect run!' : 'Made it!') : 'Failed';
  if (msg) {
    ctx.strokeText(msg, W / 2, H / 2 - 40);
    ctx.fillText(msg, W / 2, H / 2 - 40);
  }
}
