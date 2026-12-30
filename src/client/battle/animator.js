// Tracks unit state changes and renders melee/ranged attack animations on the hex battle canvas.

import * as B from '../../shared/battle.js';
import { hexCenter, hexMetrics } from './hex.js';

const MELEE_DURATION = 270;
const RANGED_DURATION = 440;
const TRAVEL_DURATION = 190;

export class BattleAnimator {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.lastUnits = null;
    this.boardSize = { w: B.W, h: B.H };
    this.active = null;
    this.frameId = 0;
  }

  /** Compare the incoming battle state against the previous snapshot and trigger an attack animation if needed. */
  observe(b) {
    this.boardSize = { w: b.w, h: b.h };
    const nowUnits = new Map(b.stacks.map(s => [
      s.id,
      { x: s.x, y: s.y, hp: s.hp, attacked: s.attacked, side: s.side },
    ]));

    if (this.lastUnits) {
      const actors = b.stacks.filter(s => {
        const old = this.lastUnits.get(s.id);
        return old && !old.attacked && s.attacked;
      });
      for (const actor of actors) {
        let victim = null;
      for (const [id, old] of this.lastUnits) {
        if (old.side === actor.side || old.hp <= 0) continue;
        const now = nowUnits.get(id);
        if (!now || now.hp < old.hp) {
          victim = { id, x: old.x, y: old.y, side: old.side, hp: now ? now.hp : 0 };
          break;
        }
      }
        if (victim) {
          const now = nowUnits.get(victim.id);
          const killed = !now || now.hp <= 0;
          this.startAttack(actor, victim, killed);
          break;
        }
      }
    }

    this.lastUnits = nowUnits;
  }

  startAttack(attacker, target, killed = false) {
    this.stop();
    const melee = B.hexDist(attacker.x, attacker.y, target.x, target.y) <= 1;
    this.active = {
      from: { x: attacker.x, y: attacker.y },
      to: { x: target.x, y: target.y },
      melee,
      killed,
      started: performance.now(),
      duration: killed ? 2000 : (melee ? MELEE_DURATION : RANGED_DURATION),
    };

    const tick = now => {
      if (!this.active) return;
      if (now - this.active.started >= this.active.duration) {
        this.active = null;
        this.frameId = 0;
        this.onFrame();
        return;
      }
      this.onFrame(now);
      this.frameId = requestAnimationFrame(tick);
    };

    this.frameId = requestAnimationFrame(tick);
  }

  stop() {
    this.active = null;
    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
    }
  }

  reset() {
    this.stop();
    this.lastUnits = null;
  }

  draw(ctx, now) {
    const a = this.active;
    if (!a) return;

    const m = hexMetrics(ctx.canvas.width, ctx.canvas.height, this.boardSize.w, this.boardSize.h);
    const p1 = hexCenter(a.from.x, a.from.y, m);
    const p2 = hexCenter(a.to.x, a.to.y, m);
    const elapsed = now - a.started;
    const t = Math.max(0, Math.min(1, elapsed / TRAVEL_DURATION));
    const x = p1.px + (p2.px - p1.px) * t;
    const y = p1.py + (p2.py - p1.py) * t;

    ctx.save();
    const hitStart = a.melee ? 45 : TRAVEL_DURATION;
    if (elapsed >= hitStart) {
      drawHitRing(ctx, p2.px, p2.py, elapsed, hitStart, a.duration);
    }

    if (a.melee) {
      if (elapsed < 150) drawMeleeSlash(ctx, p2.px, p2.py, elapsed);
    } else if (elapsed < TRAVEL_DURATION) {
      drawProjectile(ctx, x, y, Math.atan2(p2.py - p1.py, p2.px - p1.px));
    }
    ctx.restore();
  }
}

function drawHitRing(ctx, x, y, elapsed, hitStart, duration) {
  const p = Math.min(1, (elapsed - hitStart) / (duration - hitStart));
  const alpha = Math.max(0, 0.72 * (1 - p));
  ctx.fillStyle = `rgba(220, 35, 38, ${alpha * 0.48})`;
  ctx.beginPath();
  ctx.arc(x, y, 12 + p * 22, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = `rgba(255, 66, 58, ${alpha})`;
  ctx.lineWidth = 4 * (1 - p) + 1;
  ctx.beginPath();
  ctx.arc(x, y, 10 + p * 22, 0, Math.PI * 2);
  ctx.stroke();
}

function drawMeleeSlash(ctx, x, y, elapsed) {
  const p = Math.min(1, elapsed / 150);
  const spread = 8 + p * 15;
  ctx.lineCap = 'round';
  ctx.shadowColor = '#fff0d0';
  ctx.shadowBlur = 10;

  ctx.strokeStyle = `rgba(255, 239, 211, ${1 - p * 0.45})`;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(x - spread, y + spread);
  ctx.lineTo(x + spread, y - spread);
  ctx.stroke();

  ctx.strokeStyle = `rgba(255, 116, 86, ${0.9 - p * 0.5})`;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x - spread, y - spread * 0.45);
  ctx.lineTo(x + spread, y + spread * 0.45);
  ctx.stroke();
}

function drawProjectile(ctx, x, y, angle) {
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.shadowColor = '#ffd36a';
  ctx.shadowBlur = 12;

  ctx.fillStyle = '#d98532';
  ctx.beginPath();
  ctx.ellipse(0, 0, 10, 4, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#fff1b0';
  ctx.beginPath();
  ctx.arc(6, 0, 2.4, 0, Math.PI * 2);
  ctx.fill();
}
