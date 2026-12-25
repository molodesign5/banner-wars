// @ts-nocheck
// WebRtcLink: one RTCPeerConnection + ordered reliable data channel between host and a client.
// Signalling is injected (`signal(kind, data)`), so this class knows nothing about the Room.
// `rtc` is any object exposing RTCPeerConnection (the browser global, or a Node implementation
// such as werift, or a fake in tests).
//
// The host is always the offerer. ICE candidates are trickled as they are found.

const DEFAULT_FRAME = 15000;     // stay under the conservative SCTP message size
const MAX_FRAGMENTS = 120;       // 120 * 15000 chars ~ 1.8 MB per logical message
const DISCONNECT_GRACE_MS = 4000;

export class WebRtcLink {
  constructor({ role, rtc = globalThis, iceServers = [], signal, connectTimeoutMs = 8000, maxFrame = DEFAULT_FRAME }) {
    this.role = role; this.rtc = rtc; this.iceServers = iceServers; this.signal = signal;
    this.connectTimeoutMs = connectTimeoutMs; this.maxFrame = maxFrame;
    this.pc = null; this.dc = null;
    this.state = 'idle'; // idle | connecting | open | failed | closed
    this.onopen = null; this.onclose = null; this.onmessage = null;
    this._chain = Promise.resolve();
    this._remoteSet = false; this._pendingIce = [];
    this._frames = new Map();
    this._timer = null; this._grace = null;
    this._wasOpen = false;
  }

  _setup() {
    if (this.pc) return;
    this.state = 'connecting';
    const pc = new this.rtc.RTCPeerConnection({ iceServers: this.iceServers });
    this.pc = pc;
    pc.onicecandidate = e => {
      if (e && e.candidate) {
        const c = typeof e.candidate.toJSON === 'function' ? e.candidate.toJSON() : e.candidate;
        this.signal('ice', c);
      }
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') { clearTimeout(this._grace); this._grace = null; }
      else if (s === 'disconnected') {
        if (!this._grace) this._grace = setTimeout(() => this._fail('disconnected'), DISCONNECT_GRACE_MS);
      } else if (s === 'failed' || s === 'closed') this._fail(s);
    };
    if (this.role === 'client') pc.ondatachannel = e => this._adopt(e.channel);
    if (this.connectTimeoutMs > 0) this._timer = setTimeout(() => this._fail('timeout'), this.connectTimeoutMs);
  }

  /** Host: create the data channel and the offer. */
  start() {
    this._chain = this._chain.then(async () => {
      this._setup();
      this._adopt(this.pc.createDataChannel('game', { ordered: true }));
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      const d = this.pc.localDescription || offer;
      this.signal('offer', { type: d.type, sdp: d.sdp });
    }).catch(e => this._fail('start: ' + e.message));
    return this._chain;
  }

  /** Signalling input: 'offer' (client), 'answer' (host), 'ice' (both). Serialised. */
  handleSignal(kind, data) {
    this._chain = this._chain.then(async () => {
      if (this.state === 'failed' || this.state === 'closed') return;
      if (kind === 'offer' && this.role === 'client') {
        this._setup();
        await this.pc.setRemoteDescription(data);
        await this._flushIce();
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        const d = this.pc.localDescription || answer;
        this.signal('answer', { type: d.type, sdp: d.sdp });
      } else if (kind === 'answer' && this.role === 'host' && this.pc) {
        await this.pc.setRemoteDescription(data);
        await this._flushIce();
      } else if (kind === 'ice' && this.pc) {
        if (!this._remoteSet) this._pendingIce.push(data);
        else await this.pc.addIceCandidate(data).catch(() => {});
      }
    }).catch(e => this._fail('signal: ' + e.message));
    return this._chain;
  }

  async _flushIce() {
    this._remoteSet = true;
    const list = this._pendingIce; this._pendingIce = [];
    for (const c of list) await this.pc.addIceCandidate(c).catch(() => {});
  }

  _adopt(dc) {
    this.dc = dc;
    dc.onopen = () => {
      if (this.state === 'open' || this.state === 'failed' || this.state === 'closed') return;
      clearTimeout(this._timer); this._timer = null;
      this.state = 'open'; this._wasOpen = true;
      this.onopen && this.onopen();
    };
    dc.onclose = () => this._fail('channel closed');
    dc.onmessage = ev => this._recv(ev.data);
    if (dc.readyState === 'open') dc.onopen();
  }

  send(msg) {
    if (this.state !== 'open' || !this.dc) return false;
    let s;
    try { s = JSON.stringify(msg); } catch { return false; }
    try {
      if (s.length <= this.maxFrame) { this.dc.send(s); return true; }
      const n = Math.ceil(s.length / this.maxFrame);
      if (n > MAX_FRAGMENTS) return false;
      const id = Math.random().toString(36).slice(2, 10);
      for (let i = 0; i < n; i++) this.dc.send(JSON.stringify({ _f: id, i, n, d: s.slice(i * this.maxFrame, (i + 1) * this.maxFrame) }));
      return true;
    } catch { return false; }
  }

  _recv(data) {
    if (typeof data !== 'string') return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m && m._f !== undefined) {
      if (!Number.isInteger(m.i) || !Number.isInteger(m.n) || m.n < 1 || m.n > MAX_FRAGMENTS || m.i < 0 || m.i >= m.n || typeof m.d !== 'string') return;
      let f = this._frames.get(m._f);
      if (!f) {
        if (this._frames.size >= 8) this._frames.delete(this._frames.keys().next().value);
        f = { n: m.n, parts: new Array(m.n), got: 0 };
        this._frames.set(m._f, f);
      }
      if (f.parts[m.i] === undefined) { f.parts[m.i] = m.d; f.got++; }
      if (f.got === f.n) {
        this._frames.delete(m._f);
        try { this.onmessage && this.onmessage(JSON.parse(f.parts.join(''))); } catch { /* corrupt message: drop */ }
      }
      return;
    }
    this.onmessage && this.onmessage(m);
  }

  _fail(reason) {
    if (this.state === 'failed' || this.state === 'closed') return;
    const wasOpen = this._wasOpen;
    this.state = wasOpen ? 'closed' : 'failed';
    clearTimeout(this._timer); clearTimeout(this._grace);
    try { this.dc && (this.dc.onclose = null); this.dc && this.dc.close(); } catch { /* ignore */ }
    try { this.pc && this.pc.close(); } catch { /* ignore */ }
    this.onclose && this.onclose(reason, wasOpen);
  }

  close() { this._fail('closed locally'); }
}
