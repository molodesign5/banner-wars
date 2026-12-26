// Run with: npm run test:relay
// Drives RoomCore (the Durable Object's logic) with in-memory sockets.
import { createIdentity } from '../dist/shared/crypto.js';
import { bannerWars } from '../dist/shared/gamedef.js';
import { nextAiAction } from '../dist/shared/ai.js';
import { RoomCore, joinPayload } from '../dist/shared/room-core.js';
import { HostSession } from '../dist/client/net/host-session.js';
import { RemoteSession } from '../dist/client/net/remote-session.js';
import { RoomClient, RelayClientTransport, RelayHostHub } from '../dist/client/net/relay.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** In-memory "network": sockets that talk to a RoomCore. */
class FakeNet {
  constructor(core) { this.core = core; this.inFlight = 0; this.n = 0; this.sockets = new Map(); core.hooks.close = (id, code, reason) => this._serverClose(id, code); }
  socket() {
    const id = 'c' + (++this.n);
    const net = this;
    const sock = {
      id, onmessage: null, onclose: null, closed: false, sent: [],
      send(raw) {
        if (this.closed) throw new Error('closed');
        this.sent.push(raw);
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
    // like a real WebSocket: frames sent before the close are still delivered, then onclose fires
    const s = this.sockets.get(id);
    if (s && !s.closed) {
      this.core.close(id); this.sockets.delete(id);
      queueMicrotask(() => { if (!s.closed) { s.closed = true; s.onclose && s.onclose(); } });
    }
  }
  /** a raw client with no RoomClient logic, to test the server directly */
  raw() {
    const sock = this.socket(); const got = [];
    sock.onmessage = ev => got.push(JSON.parse(ev.data));
    return { sock, got, send: o => sock.send(JSON.stringify(o)) };
  }
}

async function settle(parts) {
  for (let i = 0; i < 6000; i++) {
    await sleep(i < 3 ? 0 : 1);
    await Promise.all(parts.sessions.map(s => s.idle()));
    const busy = () => parts.net.inFlight + parts.sessions.reduce((n, s) => n + s.busy, 0) + parts.rooms.reduce((n, r) => n + r.busy, 0);
    if (busy() === 0) { await sleep(0); if (busy() === 0) return; }
  }
  throw new Error('settle timed out');
}

async function makeRoom({ seats, limits, clientCount, hostSeed = 42, maxRounds = 12 }) {
  const hostId = await createIdentity();
  const core = new RoomCore({ limits, hooks: {} });
  core.init({ code: 'ABCDE', hostPubKey: hostId.pubKey, maxPeers: seats.length });
  const net = new FakeNet(core);
  const host = new HostSession({ identity: hostId, name: 'Host', config: { players: seats, seed: hostSeed, maxRounds } });
  const hostRoom = new RoomClient({ socket: net.socket(), identity: hostId, name: 'Host' });
  await hostRoom.ready;
  const hub = new RelayHostHub(hostRoom, host);
  const world = { hostId, core, net, host, hostRoom, hub, clients: [], rooms: [hostRoom], sessions: [host] };
  for (let i = 0; i < clientCount; i++) await addClient(world, `C${i + 1}`);
  return world;
}

async function addClient(world, name, identity) {
  const id = identity || await createIdentity();
  const room = new RoomClient({ socket: world.net.socket(), identity: id, name });
  await room.ready;
  const rs = new RemoteSession({ identity: id, name, hostPubKey: world.hostId.pubKey });
  const transport = new RelayClientTransport(room);
  rs.attach(transport);
  const c = { id, room, rs, transport };
  world.clients.push(c); world.rooms.push(room); world.sessions.push(rs);
  return c;
}

// ---- 1. Authentication ------------------------------------------------------------------------
{
  const hostId = await createIdentity(), other = await createIdentity();
  const core = new RoomCore(); core.init({ code: 'ABCDE', hostPubKey: hostId.pubKey, maxPeers: 4 });
  const net = new FakeNet(core);

  const a = net.raw(); await sleep(5);
  const ch = a.got.find(m => m.t === 'room.challenge');
  ok(ch && ch.code === 'ABCDE' && ch.nonce.length === 32, 'server sends a challenge on connect');
  a.send({ t: 'relay', to: 'host', payload: { x: 1 } }); await sleep(5);
  ok(a.got.some(m => m.t === 'room.error' && /join/i.test(m.error)), 'relay before joining is refused');

  a.send({ t: 'room.join', pubKey: other.pubKey, name: 'Eve', sig: 'AAAA' }); await sleep(10);
  ok(a.got.some(m => m.t === 'room.error' && /signature/i.test(m.error)) && a.sock.closed, 'bad signature: error and socket closed');

  // signature made for another nonce / another room does not work
  const b = net.raw(); await sleep(5);
  const bn = b.got.find(m => m.t === 'room.challenge').nonce;
  b.send({ t: 'room.join', pubKey: other.pubKey, name: 'Eve', sig: await other.sign(joinPayload('ZZZZZ', bn)) }); await sleep(10);
  ok(b.sock.closed, 'a signature for a different room is rejected');

  // claiming the host key without owning it fails
  const c = net.raw(); await sleep(5);
  const cn = c.got.find(m => m.t === 'room.challenge').nonce;
  c.send({ t: 'room.join', pubKey: hostId.pubKey, name: 'Fake host', sig: await other.sign(joinPayload('ABCDE', cn)) }); await sleep(10);
  ok(c.sock.closed && !c.got.some(m => m.t === 'room.joined'), 'host key cannot be claimed without its private key');

  // good join, then the challenge is single-use
  const d = net.raw(); await sleep(5);
  const dn = d.got.find(m => m.t === 'room.challenge').nonce;
  const sig = await other.sign(joinPayload('ABCDE', dn));
  d.send({ t: 'room.join', pubKey: other.pubKey, name: 'Bob', sig }); await sleep(10);
  const joined = d.got.find(m => m.t === 'room.joined');
  ok(joined && joined.role === 'client' && !joined.hostOnline, 'valid signature joins as a client');
  d.send({ t: 'room.join', pubKey: other.pubKey, name: 'Bob', sig }); await sleep(10);
  ok(d.got.some(m => m.t === 'room.error' && /already/i.test(m.error)), 'joining twice is refused');

  const x = new RoomCore(); const net2 = new FakeNet(x);
  const ghost = net2.raw(); await sleep(5);
  ok(ghost.got.some(m => /no such room/i.test(m.error || '')) && ghost.sock.closed, 'connecting to an unknown room is refused');
}

// ---- 2. Routing rules ---------------------------------------------------------------------------
{
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2 });
  await settle(w);
  const [c1, c2] = w.clients;
  const seenBy = { host: [], c1: [], c2: [] };
  const mine = (list, key) => list.filter(([, p]) => p && p[key] !== undefined).length;
  const origHost = w.hostRoom.onrelay;
  w.hostRoom.onrelay = (f, p) => { seenBy.host.push([f, p]); origHost && origHost(f, p); };
  c1.room.onrelay = (f, p) => seenBy.c1.push([f, p]);
  c2.room.onrelay = (f, p) => seenBy.c2.push([f, p]);
  const errs = []; c1.room.onerror = e => errs.push(e);
  const undeliv = []; c1.room.onundeliverable = t => undeliv.push(t);

  c1.room.sendRelay('host', { hello: 1 }); await settle(w);
  ok(seenBy.host.some(([f, p]) => f === c1.room.peerId && p.hello === 1), 'client -> host is delivered with the sender id');
  c1.room.sendRelay(c2.room.peerId, { sneaky: 1 }); await settle(w);
  ok(seenBy.c2.length === 0 && errs.some(e => /only send to the host/i.test(e)), 'client -> client is refused (star topology)');
  w.hostRoom.sendRelay(c2.room.peerId, { only: 'c2' }); await settle(w);
  ok(mine(seenBy.c2, 'only') === 1 && mine(seenBy.c1, 'only') === 0, 'host -> one client reaches only that client');
  w.hostRoom.sendRelay('*', { all: 1 }); await settle(w);
  ok(mine(seenBy.c1, 'all') === 1 && mine(seenBy.c2, 'all') === 1, 'host -> * reaches every client');
  w.hostRoom.sendRelay('nobody', { x: 1 }); c1.room.sendRelay('host', 'x'.repeat(70000)); await settle(w);
  ok(errs.some(e => /too large/i.test(e)), 'oversized payload is refused');
  const hostErrs = []; w.hostRoom.onerror = e => hostErrs.push(e);
  w.hostRoom.sendRelay('nobody', { x: 1 }); await settle(w);
  ok(w.core.stats.relayed >= 4, `room counted ${w.core.stats.relayed} relayed messages`);

  // room full
  const extra = await createIdentity();
  let full = null;
  try { const r = new RoomClient({ socket: w.net.socket(), identity: extra, name: 'Extra' }); await r.ready; } catch (e) { full = e.message; }
  ok(full && /full/i.test(full), 'a 4th person is refused when all seats are taken: ' + full);

  // reconnecting with the same key replaces the old connection instead of using a seat
  const old = c1.room;
  const again = new RoomClient({ socket: w.net.socket(), identity: c1.id, name: 'C1 again' });
  await again.ready;
  await sleep(5);
  ok(old.closed, 'same key reconnecting replaces the old connection');
  ok(w.core.peersView().peers.length === 2, 'peer list still has 2 clients');
}

// ---- 3. Rate limiting -----------------------------------------------------------------------------
{
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }], clientCount: 1, limits: { bucketCap: 20, refillPerSec: 1, strikesToClose: 15 } });
  await settle(w);
  const c = w.clients[0];
  const errs = []; c.room.onerror = e => errs.push(e);
  for (let i = 0; i < 80; i++) c.room.sendRelay('host', { i });
  await sleep(50);
  ok(w.core.stats.dropped >= 10, `flood is dropped by the room (${w.core.stats.dropped} dropped)`);
  ok(errs.some(e => /rate limit/i.test(e)), 'sender is told about the rate limit');
  ok(c.room.closed, 'a persistent flooder is disconnected');
}

// ---- 4. Full game through the relay ---------------------------------------------------------------
async function drive(w, maxSteps = 4000) {
  let steps = 0;
  while (steps < maxSteps && !w.host.outcome()) {
    const n = w.host.runAi(); steps += n;
    if (n) await settle(w);
    if (w.host.outcome()) break;
    const who = bannerWars.actor(w.host.state);
    const act = nextAiAction(w.host.state);
    const { by, ...a } = act;
    if (who === 0) { w.host.dispatch(act); steps++; }
    else {
      const c = w.clients.find(x => x.rs.seat === who);
      const r = c.rs.dispatch(a);
      if (!r.ok) { ok(false, `client ${who} rejected: ${r.error}`); return steps; }
      const before = w.host.rev;
      for (let t = 0; t < 40 && w.host.rev === before; t++) await settle(w);
      steps++;
    }
    await settle(w);
  }
  return steps;
}
const allDigests = w => w.sessions.map(s => bannerWars.digest(s.state));

{
  // the test machine-guns ~150 steps/s through one client; real players are orders of magnitude slower
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }, { name: 'AI', ai: true }], clientCount: 2, limits: { bucketCap: 2000, refillPerSec: 1000 } });
  await settle(w);
  ok(w.host.seats[1].pubKey && w.host.seats[2].pubKey, 'both players seated through the relay');
  w.core.stats.dropped = 0;
  w.host.start(); await settle(w);
  ok(w.clients.every(c => c.rs.state), 'clients received the initial state via the relay');
  const t0 = Date.now();
  const n = await drive(w);
  await settle(w);
  ok(w.host.outcome() !== null, `full game completed through the relay (${w.host.rev} steps, ${Date.now() - t0} ms)`);
  ok(new Set(allDigests(w)).size === 1, 'host and clients end on the same digest');
  ok(w.clients.every(c => !c.rs.fault), 'no client faults');
  ok(w.core.stats.dropped === 0, 'the host\u2019s state fan-out never hit the rate limit');
  ok(w.core.stats.relayed > w.host.rev, `room relayed ${w.core.stats.relayed} messages without interpreting them`);
}

// ---- 5. Peer reconnects over a new socket ---------------------------------------------------------
{
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'AI', ai: true }], clientCount: 1, maxRounds: 30 });
  await settle(w); w.host.start(); await settle(w);
  const c = w.clients[0];
  for (let i = 0; i < 400 && !w.host.outcome(); i++) {
    w.host.runAi(); await settle(w);
    const who = bannerWars.actor(w.host.state);
    if (who === 0 && i >= 15) break;
    if (who === 0) w.host.dispatch(nextAiAction(w.host.state));
    else if (who === 1) { const { by, ...a } = nextAiAction(w.host.state); c.rs.dispatch(a); }
    await settle(w);
  }
  const revBefore = c.rs.rev, seatBefore = c.rs.seat;
  c.room.close(); await settle(w);
  ok(w.core.peersView().peers.length === 0, 'room notices the client left');
  for (let i = 0; i < 400; i++) {
    w.host.runAi();
    if (bannerWars.actor(w.host.state) !== 0) break;
    w.host.dispatch(nextAiAction(w.host.state));
  }
  await settle(w);
  ok(w.host.rev > revBefore, `host advanced while the client was away (${revBefore} -> ${w.host.rev})`);
  // brand-new socket, same identity
  w.clients.pop(); w.sessions.splice(w.sessions.indexOf(c.rs), 1);
  const c2 = await addClient(w, 'B again', c.id);
  c2.rs.rev = c.rs.rev; c2.rs.state = c.rs.state; c2.rs.digest = c.rs.digest; c2.rs.started = true;
  c2.rs.config = c.rs.config; c2.rs.seats = c.rs.seats; c2.rs.gid = c.rs.gid; c2.rs.epoch = c.rs.epoch; c2.rs.seat = c.rs.seat;
  c2.rs._hello();
  await settle(w);
  ok(c2.rs.seat === seatBefore, 'reconnected client reclaimed its seat by key');
  ok(c2.rs.rev === w.host.rev && !c2.rs.fault, 'reconnected client caught up over the relay');
  ok(new Set(allDigests(w)).size === 1, 'all digests match after the reconnect');
}

// ---- 6. Host drops and returns ---------------------------------------------------------------------
{
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2 });
  await settle(w); w.host.start(); await settle(w);
  for (let i = 0; i < 12; i++) {
    const who = bannerWars.actor(w.host.state);
    if (who !== 0) break;
    w.host.dispatch(nextAiAction(w.host.state)); await settle(w);
  }
  const statuses = [];
  w.clients[0].room.onpeers && 0;
  ok(w.clients.every(c => c.transport.hostOnline), 'clients see the host online');
  w.hostRoom.close(); await settle(w);
  ok(w.clients.every(c => !c.transport.hostOnline), 'clients are told when the host goes offline');
  ok(!w.clients[0].transport.send({ t: 'ping' }), 'sending to an offline host fails fast instead of queueing');
  // host returns with the same key and the same in-memory session
  const back = new RoomClient({ socket: w.net.socket(), identity: w.hostId, name: 'Host' });
  await back.ready;
  w.hub = new RelayHostHub(back, w.host); w.rooms.push(back);
  await settle(w);
  ok(w.clients.every(c => c.transport.hostOnline), 'clients see the host come back');
  ok(w.clients.every(c => c.rs.rev === w.host.rev && !c.rs.fault), 'clients re-handshake automatically and are in sync');
  // and play continues
  while (bannerWars.actor(w.host.state) === 0) { w.host.dispatch(nextAiAction(w.host.state)); await settle(w); }
  const who = bannerWars.actor(w.host.state);
  const c = w.clients.find(x => x.rs.seat === who);
  const before = w.host.rev;
  const { by, ...a } = nextAiAction(w.host.state);
  c.rs.dispatch(a); await settle(w);
  ok(w.host.rev === before + 1 && new Set(allDigests(w)).size === 1, 'game continues after the host returns');
}

// ---- 7. Spoofed identity at the host ----------------------------------------------------------------
{
  const w = await makeRoom({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 1 });
  await settle(w);
  // A second player (mallory) is authenticated by the Room as herself, but sends a hello with B's key.
  const mallory = await createIdentity();
  const room = new RoomClient({ socket: w.net.socket(), identity: mallory, name: 'Mallory' });
  await room.ready; w.rooms.push(room);
  const errs = []; room.onrelay = (f, p) => { if (p.t === 'error') errs.push(p.error); };
  room.sendRelay('host', { t: 'hello', name: 'Mallory', pubKey: w.clients[0].id.pubKey, lastRev: 0 });
  await settle(w);
  ok(errs.some(e => /key mismatch/i.test(e)), 'host refuses a hello whose key differs from the Room-authenticated key');
  ok(w.host.seats[2].pubKey === null, 'no seat was granted');
}

// ---- 8. Retention -------------------------------------------------------------------------------------
{
  let t = 1000; let alarm = null;
  const core = new RoomCore({ now: () => t, hooks: { setAlarm: ms => { alarm = ms; } }, limits: { retentionMs: 5000 } });
  const id = await createIdentity();
  core.init({ code: 'ABCDE', hostPubKey: id.pubKey, maxPeers: 4 });
  ok(alarm === 6000, 'creating a room schedules an expiry alarm');
  const net = new FakeNet(core);
  const room = new RoomClient({ socket: net.socket(), identity: id, name: 'H' }); await room.ready;
  t = 3000; ok(core.alarm() === 'keep', 'an occupied room is kept');
  room.close(); await sleep(5);
  t = 4000; ok(core.alarm() === 'keep', 'an empty room is kept until the retention time passes');
  t = 20000; ok(core.alarm() === 'delete', 'an idle empty room is deleted after the retention time');
}

if (failed) { console.error(`\n${failed} relay check(s) failed`); process.exit(1); }
console.log('\nAll relay checks passed.');
