// ECDSA P-256 identities and signatures on top of WebCrypto (browser, Node 18+, Workers).
// A player's identity is their public key serialised as a small JSON string (`pubKey`).

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };

export const toB64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

/** Creates a fresh identity: { pubKey, sign(data) -> Promise<signature string> }. */
export async function createIdentity(storage = null, key = 'bw:key') {
  // With a storage (e.g. sessionStorage) the same identity survives a reload, so a player keeps their seat.
  let kp = null;
  try {
    const saved = storage && JSON.parse(storage.getItem(key));
    if (saved) kp = { publicKey: saved, privateKey: await subtle.importKey('jwk', saved, ALG, false, ['sign']) };
  } catch { kp = null; }
  let jwk = kp?.publicKey;
  if (!kp) {
    kp = await subtle.generateKey(ALG, true, ['sign', 'verify']);
    jwk = await subtle.exportKey('jwk', kp.publicKey);
    storage?.setItem(key, JSON.stringify(await subtle.exportKey('jwk', kp.privateKey)));
  }
  const pubKey = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return {
    pubKey,
    async sign(data) {
      return toB64u(new Uint8Array(await subtle.sign(SIGN, kp.privateKey, enc.encode(data))));
    },
  };
}

const cache = new Map();
async function importPub(pubKey) {
  let k = cache.get(pubKey);
  if (!k) {
    k = await subtle.importKey('jwk', { ...JSON.parse(pubKey), ext: true }, ALG, false, ['verify']);
    if (cache.size > 256) cache.clear();
    cache.set(pubKey, k);
  }
  return k;
}

export async function isValidPubKey(pubKey) {
  if (typeof pubKey !== 'string' || pubKey.length > 400) return false;
  try { await importPub(pubKey); return true; } catch { return false; }
}

export async function verifySig(pubKey, data, sig) {
  if (typeof sig !== 'string' || sig.length > 200) return false;
  try {
    return await subtle.verify(SIGN, await importPub(pubKey), fromB64u(sig), enc.encode(data));
  } catch { return false; }
}
