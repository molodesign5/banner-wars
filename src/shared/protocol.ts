// Wire protocol between the host (authority) and clients. Hand-rolled validators for now;
// swap for Zod schemas when the build moves to Vite + TypeScript (see docs/NETWORKING.md).

import { canonical } from './gamedef.ts';

// ------------------------------------------------------------------------------------------------
// Domain Types & Interfaces
// ------------------------------------------------------------------------------------------------
export const MSG_TYPE_LIST = [
  'hello',
  'sync',
  'intent',
  'steps',
  'ack',
  'resync',
  'reject',
  'lobby',
  'error',
  'ping',
  'pong',
] as const;

export type MsgType = (typeof MSG_TYPE_LIST)[number];

export const MSG_TYPES: ReadonlySet<string> = new Set(MSG_TYPE_LIST);
export const MAX_NAME = 24;

export interface WireAction {
  type: string;
  [key: string]: unknown;
}

export interface SignedStepRecord {
  epoch: number;
  rev: number;
  by: number;
  action: WireAction;
  intentId: string;
  isig: string;
  prev: string;
  digest: string;
}

export type WireMessage =
  | { t: 'hello'; pubKey: string; name: string; lastRev?: number }
  | { t: 'intent'; intentId: string; sig: string; action: WireAction }
  | { t: 'ack' | 'resync'; rev?: number; lastRev?: number }
  | { t: 'steps'; steps: unknown[] }
  | { t: 'sync' | 'reject' | 'lobby' | 'error' | 'ping' | 'pong'; [key: string]: unknown };

// ------------------------------------------------------------------------------------------------
// Payload Serializers & Validators
// ------------------------------------------------------------------------------------------------
/** Bytes that a player signs when sending an intent (bound to the game and a unique id). */
export const intentPayload = (gid: string, intentId: string, action: unknown): string =>
  canonical({ gid, intentId, action });

/** Bytes that the host signs for a step. */
export const stepPayload = (s: SignedStepRecord): string =>
  canonical({
    epoch: s.epoch,
    rev: s.rev,
    by: s.by,
    action: s.action,
    intentId: s.intentId,
    isig: s.isig,
    prev: s.prev,
    digest: s.digest,
  });

export const cleanName = (s: unknown): string =>
  String(s ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, MAX_NAME);

const isStr = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

const isRev = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e9;

const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Returns an error string, or null when the message is well formed. */
export function checkMessage(m: unknown): string | null {
  if (!isObj(m)) return 'Message must be an object.';
  if (typeof m.t !== 'string' || !MSG_TYPES.has(m.t)) return 'Unknown message type.';

  switch (m.t as MsgType) {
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
    case 'ack':
    case 'resync':
      if (!isRev(m.rev ?? m.lastRev)) return 'Bad revision.';
      break;
    case 'steps':
      if (!Array.isArray(m.steps) || m.steps.length > 500) return 'Bad steps.';
      break;
    default:
      break;
  }
  return null;
}
