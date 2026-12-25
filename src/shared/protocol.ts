// @ts-nocheck
// Wire protocol between the host (authority) and clients. Hand-rolled validators for now;
// swap for Zod schemas when the build moves to Vite + TypeScript (see docs/NETWORKING.md).

import { canonical } from './gamedef.js';

export const MSG_TYPES = new Set(['hello', 'sync', 'intent', 'steps', 'ack', 'resync', 'reject', 'lobby', 'error', 'ping', 'pong']);
export const MAX_NAME = 24;

/** Bytes that a player signs when sending an intent (bound to the game and a unique id). */
export const intentPayload = (gid, intentId, action) => canonical({ gid, intentId, action });

/** Bytes that the host signs for a step. */
export const stepPayload = s => canonical({
  epoch: s.epoch, rev: s.rev, by: s.by, action: s.action, intentId: s.intentId,
  isig: s.isig, prev: s.prev, digest: s.digest,
});

export const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, MAX_NAME);

const isStr = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isRev = v => Number.isInteger(v) && v >= 0 && v < 1e9;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

/** Returns an error string, or null when the message is well formed. */
export function checkMessage(m) {
  if (!isObj(m)) return 'Message must be an object.';
  if (!MSG_TYPES.has(m.t)) return 'Unknown message type.';
  switch (m.t) {
    case 'hello':
      if (!isStr(m.pubKey, 400)) return 'Bad public key.';
      if (typeof m.name !== 'string' || m.name.length > 64) return 'Bad name.';
      if (m.lastRev !== undefined && !isRev(m.lastRev)) return 'Bad lastRev.';
      break;
    case 'intent':
      if (!isStr(m.intentId, 64) || !isStr(m.sig, 200)) return 'Bad intent.';
      if (!isObj(m.action) || typeof m.action.type !== 'string') return 'Bad action.';
      if (JSON.stringify(m.action).length > 40000) return 'Action too large.';
      break;
    case 'ack': case 'resync':
      if (!isRev(m.rev ?? m.lastRev)) return 'Bad revision.';
      break;
    case 'steps':
      if (!Array.isArray(m.steps) || m.steps.length > 500) return 'Bad steps.';
      break;
    default: break;
  }
  return null;
}
