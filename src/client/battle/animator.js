// Tracks unit state changes and renders melee/ranged attack animations on the battle canvas.

import { TILE } from './constants.js';

const MELEE_DURATION = 270;
const RANGED_DURATION = 440;
const TRAVEL_DURATION = 190;

export class BattleAnimator {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.lastUnits = null;
    this.active = null;
    this.frameId = 0;
  }

  /** Compare the incoming battle state against the previous snapshot and trigger an attack animation if needed. */
  observe(b) {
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
        const victim = b.stacks.find(s => {
          const old = this.lastUnits.get(s.id);
          return old && old.side !== actor.side && old.hp > s.hp;
        });
        if (victim) {
          this.startAttack(actor, victim);
          break;
        }
      }
    }

    this.lastUnits = nowUnits;
  }

  startAttack(attacker, target) {
    this.stop();
    const melee = Math.abs(attacker.x - target.x) + Math.abs(attacker.y - target.y) <= 1;
    this.active = {
      from: { x: attacker.x, y: attacker.y },
      to: { x: target.x, y: target.y },
      melee,
      started: performance.now(),
      duration: melee ? MELEE_DURATION : RANGED_DURATION,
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

    const elapsed = now - a.started;
    const t = Math.max(0, Math.min(1, elapsed / TRAVEL_DURATION));
    const x1 = a.from.x * TILE + TILE / 2;
    const y1 = a.from.y * TILE + TILE / 2;
    const x2 = a.to.x * TILE + TILE / 2;
    const y2 = a.to.y * TILE + TILE / 2;
    const x = x1 + (x2 - x1) * t;
    const y = y1 + (y2 - y1) * t;

    ctx.save();
    const hitStart = a.melee ? 45 : TRAVEL_DURATION;
    if (elapsed >= hitStart) {
      drawHitRing(ctx, x2, y2, elapsed, hitStart, a.duration);
    }

    if (a.melee) {
      if (elapsed < 150) drawMeleeSlash(ctx, x2, y2, elapsed);
    } else if (elapsed < TRAVEL_DURATION) {
      drawProjectile(ctx, x, y, Math.atan2(y2 - y1, x2 - x1));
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
