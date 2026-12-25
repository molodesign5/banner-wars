// @ts-nocheck
// Authenticated encryption helpers (ECDH P-256 -> AES-GCM-256) on top of WebCrypto.
// Used to encrypt WebRTC signalling (SDP and ICE candidates reveal IP addresses) so that the
// Room relay only ever sees opaque boxes. Keys are ephemeral: one pair per negotiation.

import { toB64u, fromB64u } from './crypto.js';

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

/** Returns { pub: string (public JWK as JSON), priv: CryptoKey }. */
export async function createEphemeral() {
  const kp = await subtle.generateKey(ECDH, true, ['deriveKey']);
  const jwk = await subtle.exportKey('jwk', kp.publicKey);
  return { pub: JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }), priv: kp.privateKey };
}

export async function deriveKey(priv, peerPub) {
  const pub = await subtle.importKey('jwk', { ...JSON.parse(peerPub), ext: true }, ECDH, false, []);
  return subtle.deriveKey({ name: 'ECDH', public: pub }, priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypts a JSON value. `aad` is authenticated but not encrypted (binds the box to its context). */
export async function seal(key, value, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, enc.encode(JSON.stringify(value)));
  return { iv: toB64u(iv), ct: toB64u(new Uint8Array(ct)) };
}

/** Decrypts a box; throws if it was tampered with or the context (`aad`) differs. */
export async function open(key, box, aad) {
  if (!box || typeof box.iv !== 'string' || typeof box.ct !== 'string' || box.ct.length > 200000) throw new Error('Bad box');
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(box.iv), additionalData: enc.encode(aad) }, key, fromB64u(box.ct));
  return JSON.parse(dec.decode(pt));
}
