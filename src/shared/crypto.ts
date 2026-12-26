// ECDSA P-256 identities and signatures on top of WebCrypto (browser, Node 18+, Workers).
// A player's identity is their public key serialised as a small JSON string (`pubKey`).

export interface PlayerIdentity {
  pubKey: string;
  sign(data: string): Promise<string>;
}

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const ALG: EcKeyGenParams & EcKeyImportParams = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGN: EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' };

export const toB64u = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export const fromB64u = (s: string): Uint8Array =>
  Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

/** Creates a fresh identity: { pubKey, sign(data) -> Promise<signature string> }. */
export async function createIdentity(): Promise<PlayerIdentity> {
  const kp = await subtle.generateKey(ALG, true, ['sign', 'verify']);
  const jwk = await subtle.exportKey('jwk', kp.publicKey);
  const pubKey = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });

  return {
    pubKey,
    async sign(data: string): Promise<string> {
      const signature = await subtle.sign(SIGN, kp.privateKey, enc.encode(data));
      return toB64u(new Uint8Array(signature));
    },
  };
}

const cache = new Map<string, CryptoKey>();

async function importPub(pubKey: string): Promise<CryptoKey> {
  let k = cache.get(pubKey);
  if (!k) {
    const jwk = { ...(JSON.parse(pubKey) as JsonWebKey), ext: true };
    k = await subtle.importKey('jwk', jwk, ALG, false, ['verify']);
    if (cache.size > 256) cache.clear();
    cache.set(pubKey, k);
  }
  return k;
}

export async function isValidPubKey(pubKey: unknown): Promise<boolean> {
  if (typeof pubKey !== 'string' || pubKey.length > 400) return false;
  try {
    await importPub(pubKey);
    return true;
  } catch {
    return false;
  }
}

export async function verifySig(pubKey: string, data: string, sig: unknown): Promise<boolean> {
  if (typeof sig !== 'string' || sig.length > 200) return false;
  try {
    const key = await importPub(pubKey);
    return await subtle.verify(SIGN, key, fromB64u(sig) as BufferSource, enc.encode(data));
  } catch {
    return false;
  }
}
