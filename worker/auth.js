// Session token: HMAC-signed { pubKey, exp }, required to create rooms and fetch ICE servers.
// Joining a room is still proven separately by the Room's signed challenge.
import { isValidPubKey, toB64u, fromB64u } from '../src/shared/crypto.js';

const TTL_MS = 15 * 60 * 1000;
const enc = new TextEncoder();
const hmacKey = env => crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export async function issue(env, pubKey) {
  if (!(await isValidPubKey(pubKey))) return null;
  const exp = Date.now() + TTL_MS;
  const body = toB64u(enc.encode(JSON.stringify({ pubKey, exp })));
  const sig = toB64u(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(body))));
  return { token: `${body}.${sig}`, exp };
}

export async function verifyRequest(request, env) {
  const [body, sig] = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').split('.');
  if (!body || !sig) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await hmacKey(env), fromB64u(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64u(body)));
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
