// Shared helpers for the WebRTC / fallback tests: an in-memory Room network and a fake
// RTCPeerConnection implementation whose failures can be switched on and off.
import { createIdentity } from '../dist/shared/crypto.js';
import { RoomCore } from '../dist/shared/room-core.js';
import { HostSession } from '../dist/client/net/host-session.js';
import { RemoteSession } from '../dist/client/net/remote-session.js';
import { RoomClient, RelayClientTransport, RelayHostHub } from '../dist/client/net/relay.js';
import { FallbackClientTransport } from '../dist/client/net/fallback.js';

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Sockets that talk to a RoomCore, like WebSockets would to the Durable Object. */
export class FakeNet {
  constructor(core) { this.core = core; this.inFlight = 0; this.n = 0; this.sockets = new Map(); core.hooks.close = id => this._serverClose(id); }
  socket() {
    const id = 'c' + (++this.n), net = this;
    const sock = {
      id, onmessage: null, onclose: null, closed: false,
      send(raw) {
        if (this.closed) throw new Error('closed');
        net.inFlight++;
        queueMicrotask(async () => { try { await net.core.message(id, raw); } finally { net.inFlight--; } });
      },
      close() { if (this.closed) return; this.closed = true; net.core.close(id); net.sockets.delete(id); this.onclose && this.onclose(); },
    };
    this.sockets.set(id, sock);
    this.core.connect(id, raw => {
      this.inFlight++;
      queueMicrotask(() => { this.inFlight--; if (!sock.closed) sock.onmessage && sock.onmessage({ data: raw }); });
    });
    return sock;
  }
  _serverClose(id) {
    const s = this.sockets.get(id);
    if (s && !s.closed) {
      this.core.close(id); this.sockets.delete(id);
      queueMicrotask(() => { if (!s.closed) { s.closed = true; s.onclose && s.onclose(); } });
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Fake WebRTC: just enough of RTCPeerConnection for WebRtcLink.
// ------------------------------------------------------------------------------------------------
export class FakeRtcWorld {
  constructor() {
    this.pcs = new Map(); this.n = 0; this.inFlight = 0;
    this.blocked = false;         // true: negotiation never completes (symmetric NAT, firewall)
    this.maxMessage = 16384;      // dc.send throws above this, like a real SCTP limit
    this.delivered = 0;           // messages that crossed a data channel
    this.pairs = [];              // established pairs, for severing
    this.created = 0;
  }
  get RTCPeerConnection() { const w = this; return class extends FakePc { constructor(cfg) { super(w, cfg); } }; }
  /** Break every established connection (both ends see the channel close). */
  sever() { for (const p of this.pairs) p.close(); this.pairs = []; }
}

class FakeChannel {
  constructor(world, label) { this.world = world; this.label = label; this.readyState = 'connecting'; this.peer = null; this.onopen = null; this.onclose = null; this.onmessage = null; }
  send(data) {
    if (this.readyState !== 'open') throw new Error('channel not open');
    if (data.length > this.world.maxMessage) throw new Error('message too large for the channel');
    const w = this.world, peer = this.peer;
    w.inFlight++;
    queueMicrotask(() => { w.inFlight--; if (peer.readyState === 'open') { w.delivered++; peer.onmessage && peer.onmessage({ data }); } });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose && this.onclose();
    if (this.peer && this.peer.readyState !== 'closed') { this.peer.readyState = 'closed'; queueMicrotask(() => this.peer.onclose && this.peer.onclose()); }
  }
}

class FakePc {
  constructor(world, cfg) {
    this.world = world; this.cfg = cfg; this.id = ++world.n; world.created++;
    world.pcs.set(this.id, this);
    this.localDescription = null; this.remoteId = null; this.gotIce = false; this.dc = null;
    this.connectionState = 'new';
    this.onicecandidate = null; this.ondatachannel = null; this.onconnectionstatechange = null;
  }
  createDataChannel(label) { this.dc = new FakeChannel(this.world, label); return this.dc; }
  async createOffer() { return { type: 'offer', sdp: `fake-sdp ${this.id}` }; }
  async createAnswer() { return { type: 'answer', sdp: `fake-sdp ${this.id}` }; }
  async setLocalDescription(d) {
    this.localDescription = d;
    setTimeout(() => { // trickle one candidate, then end-of-candidates
      this.onicecandidate && this.onicecandidate({ candidate: { candidate: `cand ${this.id}`, toJSON() { return { candidate: `cand ${this.id}` }; } } });
      this._maybeConnect();
    }, 0);
  }
  async setRemoteDescription(d) { this.remoteId = Number(String(d.sdp).split(' ').pop()); this._maybeConnect(); }
  async addIceCandidate() { this.gotIce = true; this._maybeConnect(); }
  _maybeConnect() {
    const peer = this.world.pcs.get(this.remoteId);
    if (!peer || !this.localDescription || !peer.localDescription || !this.gotIce || !peer.gotIce) return;
    if (this.connected || peer.connected || this.world.blocked) return;
    const host = this.dc ? this : peer, client = this.dc ? peer : this;
    if (!host.dc || client.dc) return;
    this.connected = peer.connected = true;
    const cdc = new FakeChannel(this.world, host.dc.label);
    host.dc.peer = cdc; cdc.peer = host.dc; client.dc = cdc;
    this.world.pairs.push(host.dc);
    setTimeout(() => {
      host.connectionState = client.connectionState = 'connected';
      host.onconnectionstatechange && host.onconnectionstatechange();
      client.onconnectionstatechange && client.onconnectionstatechange();
      client.ondatachannel && client.ondatachannel({ channel: cdc });
      host.dc.readyState = 'open'; cdc.readyState = 'open';
      host.dc.onopen && host.dc.onopen();
      cdc.onopen && cdc.onopen();
    }, 0);
  }
  close() { this.connectionState = 'closed'; if (this.dc) this.dc.close(); }
}

// ------------------------------------------------------------------------------------------------
// World builder
// ------------------------------------------------------------------------------------------------
export async function settle(w, ms = 6000) {
  const busy = () => w.net.inFlight + w.rtc.inFlight
    + w.sessions.reduce((n, s) => n + s.busy, 0) + w.rooms.reduce((n, r) => n + r.busy, 0);
  for (let i = 0; i < ms; i++) {
    await sleep(i < 3 ? 0 : 1);
    await Promise.all(w.sessions.map(s => s.idle()));
    if (busy() === 0) { await sleep(2); if (busy() === 0) return; }
  }
  throw new Error('settle timed out');
}

/** Polls until `cond()` is true (or throws), letting timers and crypto run. */
export async function until(cond, what, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (cond()) return; await sleep(5); }
  throw new Error('timed out waiting for: ' + what);
}

export async function makeWorld({ seats, clientCount, rtc = true, limits = { bucketCap: 5000, refillPerSec: 2000 }, hubOpts = {}, clientOpts = {}, maxRounds = 12, seed = 42 }) {
  const hostId = await createIdentity();
  const core = new RoomCore({ limits, hooks: {} });
  core.init({ code: 'ABCDE', hostPubKey: hostId.pubKey, maxPeers: seats.length });
  const net = new FakeNet(core);
  const world = new FakeRtcWorld();
  const host = new HostSession({ identity: hostId, name: 'Host', config: { players: seats, seed, maxRounds } });
  const hostRoom = new RoomClient({ socket: net.socket(), identity: hostId, name: 'Host' });
  await hostRoom.ready;
  const hub = new RelayHostHub(hostRoom, host, { rtc: rtc ? world : null, identity: hostId, connectTimeoutMs: 600, backoffMs: [60, 120, 240, 480], maxAttempts: 4, ...hubOpts });
  const w = { hostId, core, net, rtc: world, host, hostRoom, hub, clients: [], rooms: [hostRoom], sessions: [host], clientOpts: { rtc: rtc ? world : null, connectTimeoutMs: 600, ...clientOpts } };
  for (let i = 0; i < clientCount; i++) await addClient(w, `C${i + 1}`);
  return w;
}

export async function addClient(w, name, identity, opts = {}) {
  const id = identity || await createIdentity();
  const room = new RoomClient({ socket: w.net.socket(), identity: id, name });
  await room.ready;
  const rs = new RemoteSession({ identity: id, name, hostPubKey: w.hostId.pubKey });
  const relay = new RelayClientTransport(room);
  const o = { ...w.clientOpts, ...opts };
  const transport = o.rtc
    ? new FallbackClientTransport({ relay, identity: id, hostPubKey: w.hostId.pubKey, rtc: o.rtc, iceServers: [], connectTimeoutMs: o.connectTimeoutMs })
    : relay;
  rs.attach(transport);
  const c = { id, room, rs, transport };
  w.clients.push(c); w.rooms.push(room); w.sessions.push(rs);
  return c;
}
