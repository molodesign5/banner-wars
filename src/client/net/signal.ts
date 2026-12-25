// @ts-nocheck
// SignalSession: end-to-end encrypted signalling between the host and one client, carried over
// the Room relay. The Room (or anyone on the path) sees only opaque boxes.
//
//   1. Each side creates an ephemeral ECDH key and signs it with its long-term identity key,
//      bound to the negotiation id (sid) and to the intended peer. The other side verifies that
//      signature against the identity key the Room authenticated, so the Room cannot substitute
//      its own key (no man in the middle).
//   2. Both derive an AES-GCM key and exchange SDP/ICE as encrypted boxes.
//
// Payload types on the wire: { t:'rtc.key', sid, eph, sig } and { t:'rtc.enc', sid, iv, ct }.

import { canonical } from '../../shared/gamedef.js';
import { verifySig } from '../../shared/crypto.js';
import { createEphemeral, deriveKey, seal, open } from '../../shared/seal.js';

const keyPayload = (sid, eph, from, to) => canonical({ sid, eph, from, to });
export const newSid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

export class SignalSession {
  /**
   * @param role         'host' | 'client'
   * @param peerPubKey   the other side's identity key, as authenticated by the Room
   * @param send         (payload) => void, sends a relay payload to the peer
   */
  constructor({ sid, role, identity, peerPubKey, send }) {
    this.sid = sid; this.role = role; this.identity = identity; this.peerPubKey = peerPubKey; this.sendRaw = send;
    this.peerRole = role === 'host' ? 'client' : 'host';
    this.eph = null; this.key = null; this.started = false;
    this.onsignal = null; this.failed = null;
    this.ready = new Promise((res, rej) => { this._res = res; this._rej = rej; });
    this.ready.catch(() => {});
    this._chain = Promise.resolve();
  }

  /** The initiator (host) calls this; the responder replies when it receives the key. */
  async start() {
    this.eph = await createEphemeral();
    await this._sendKey();
  }

  async _sendKey() {
    const sig = await this.identity.sign(keyPayload(this.sid, this.eph.pub, this.role, this.peerPubKey));
    this.sendRaw({ t: 'rtc.key', sid: this.sid, eph: this.eph.pub, sig });
  }

  _fail(reason) {
    if (this.failed) return;
    this.failed = reason;
    this._rej(new Error(reason));
  }

  /** Feed every incoming rtc.* payload for this sid here. Processing is serialised. */
  handle(p) {
    this._chain = this._chain.then(() => this._handle(p)).catch(() => {});
    return this._chain;
  }

  async _handle(p) {
    if (!p || p.sid !== this.sid || this.failed) return;
    if (p.t === 'rtc.key') {
      if (this.key || this.started) return;
      this.started = true;
      if (typeof p.eph !== 'string' || p.eph.length > 400) return this._fail('Bad key');
      const ok = await verifySig(this.peerPubKey, keyPayload(this.sid, p.eph, this.peerRole, this.identity.pubKey), p.sig);
      if (!ok) return this._fail('Key signature does not match the peer identity');
      if (!this.eph) { this.eph = await createEphemeral(); await this._sendKey(); }
      this.key = await deriveKey(this.eph.priv, p.eph);
      this._res();
    } else if (p.t === 'rtc.enc') {
      if (!this.key) return;
      let obj;
      try { obj = await open(this.key, p, `${this.sid}|${this.peerRole}`); } catch { return; } // tampered or foreign: drop
      if (obj && typeof obj.kind === 'string' && this.onsignal) this.onsignal(obj.kind, obj.data);
    }
  }

  async send(kind, data) {
    await this.ready;
    const box = await seal(this.key, { kind, data }, `${this.sid}|${this.role}`);
    this.sendRaw({ t: 'rtc.enc', sid: this.sid, iv: box.iv, ct: box.ct });
  }
}
