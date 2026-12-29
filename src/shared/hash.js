// Canonical JSON and a short digest, shared by the game definition and the pack registry.

/** Canonical JSON: sorted keys, so equal values always serialise to equal strings. */
/**
 * @param {any} v
 * @returns {string}
 */
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

/** 64-bit (two FNV-1a lanes) hex digest of any JSON value. For desync detection, not security. */
/**
 * @param {any} value
 * @returns {string}
 */
export function digest(value) {
  const s = canonical(value);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
    b ^= b >>> 13;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
