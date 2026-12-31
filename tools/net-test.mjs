// Run with: npm run test:net
import { createIdentity, verifySig } from '../src/shared/crypto.js';
import { bannerWars, canonical, digest } from '../src/shared/gamedef.js';
import { nextAiAction } from '../src/shared/ai.js';
import { intentPayload } from '../src/shared/protocol.js';
import { createLoopbackPair } from '../src/client/net/transport.js';
import { HostSession } from '../src/client/net/host-session.js';
import { RemoteSession } from '../src/client/net/remote-session.js';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };
const tick = () => new Promise(r => setImmediate(r));
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Room {
  constructor({ seats, host = {}, seed = 42, maxRounds = 12, drop = 0, clientCount, game }) {
    this.game = game;
    this.clock = 0;
    this.now = () => this.clock;
    this.links = [];
    this.clients = [];
    this.seats = seats; this.cfg = { seed, maxRounds }; this.drop = drop; this.hostOpts = host;
    this.clientCount = clientCount;
  }
  async init() {
    this.hostId = await createIdentity();
    this.host = new HostSession({
      identity: this.hostId, name: 'Host', now: this.now, resendMs: 1000,
      config: { players: this.seats, ...this.cfg }, ...(this.game ? { game: this.game } : {}), ...this.hostOpts,
    });
    for (let i = 0; i < this.clientCount; i++) await this.join(`C${i + 1}`);
    return this;
  }
  async join(name) {
    const id = await createIdentity();
    const rs = new RemoteSession({ identity: id, name, hostPubKey: this.hostId.pubKey, now: this.now, resendMs: 1000, ...(this.game ? { game: this.game } : {}) });
    const pair = createLoopbackPair({ seed: 7 + this.links.length, drop: this.drop });
    this.links.push(pair);
    this.host.addPeer(pair.a);
    rs.attach(pair.b);
    this.clients.push({ rs, id, pair });
    return this.clients[this.clients.length - 1];
  }
  all() { return [this.host, ...this.clients.map(c => c.rs)]; }
  inFlight() { return this.links.reduce((n, l) => n + l.link.inFlight, 0); }
  async settle() {
    for (let i = 0; i < 6000; i++) {
      await sleep(i < 3 ? 0 : 1);
      await Promise.all(this.all().map(s => s.idle()));
      if (this.inFlight() === 0 && this.all().every(s => s.busy === 0)) {
        await sleep(0);
        if (this.inFlight() === 0 && this.all().every(s => s.busy === 0)) return;
      }
    }
    throw new Error('settle timed out: ' + JSON.stringify({ inFlight: this.inFlight(), busy: this.all().map(x => x.busy), revs: this.all().map(x => x.rev), faults: this.clients.map(c => c.rs.fault) }));
  }
  /** advance fake time and let retransmissions happen */
  async retransmit(rounds = 1) {
    for (let i = 0; i < rounds; i++) {
      this.clock += 1500;
      this.host.tick();
      for (const c of this.clients) c.rs.tick();
      await this.settle();
    }
  }
  client(seat) { return this.clients.find(c => c.rs.seat === seat); }
}

const digests = room => room.all().map(s => bannerWars.digest(s.state));
const same = room => new Set(digests(room)).size === 1;

/** Plays the game by letting whoever is "to act" take the AI's suggested move. */
async function catchUp(room, lossy) {
  for (let t = 0; t < (lossy ? 60 : 1); t++) {
    await room.settle();
    if (!room.clients.some(c => !c.rs.fault && c.rs.rev < room.host.rev)) return;
    await room.retransmit(1);
  }
}

async function drive(room, { maxSteps = 4000, lossy = false } = {}) {
  let steps = 0;
  while (steps < maxSteps && !room.host.outcome()) {
    const n = room.host.runAi();
    steps += n;
    if (n) await catchUp(room, lossy);
    if (room.host.outcome()) break;
    const who = bannerWars.actor(room.host.state);
    const act = nextAiAction(room.host.state);
    const { by, ...a } = act;
    if (who === 0) { room.host.dispatch(act); steps++; }
    else {
      const c = room.client(who);
      const r = c.rs.dispatch(a);
      if (!r.ok) { ok(false, `client ${who} dispatch rejected: ${r.error}`); return steps; }
      const before = room.host.rev;
      for (let t = 0; t < (lossy ? 40 : 1) && room.host.rev === before; t++) {
        await room.settle();
        if (room.host.rev === before) await room.retransmit(1);
      }
      steps++;
    }
    await catchUp(room, lossy);
  }
  if (lossy) await room.retransmit(8);
  return steps;
}

// ---- 1. Crypto -------------------------------------------------------------------------------
{
  const id = await createIdentity();
  const sig = await id.sign('hello');
  ok(await verifySig(id.pubKey, 'hello', sig), 'signature verifies');
  ok(!(await verifySig(id.pubKey, 'hellO', sig)), 'tampered data fails verification');
  const other = await createIdentity();
  ok(!(await verifySig(other.pubKey, 'hello', sig)), 'wrong key fails verification');
  ok(!(await verifySig('not json', 'hello', sig)), 'garbage key fails closed');
}

// ---- 2. Full 3-human game over loopback (+ AI seat + neutral garrisons driven by the host) ---
{
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }, { name: 'AI', ai: true }], clientCount: 2 }).init();
  await room.settle();
  ok(room.host.seats[1].pubKey && room.host.seats[2].pubKey, 'both clients were seated');
  const r = room.host.start();
  ok(r.ok, 'host starts the game');
  await room.settle();
  ok(room.clients.every(c => c.rs.state), 'clients received the initial state');
  const t0 = Date.now();
  const n = await drive(room);
  ok(room.host.outcome() !== null, `game finished after ${n} driver steps (${room.host.rev} signed steps, ${Date.now() - t0} ms)`);
  await room.settle();
  ok(same(room), 'host and both clients end on the same digest');
  ok(room.clients.every(c => c.rs.rev === room.host.rev), 'all peers reached the same rev');
  ok(room.clients.every(c => !c.rs.fault), 'no client reported a fault');
  ok(room.host.steps.every(s => s.sig), 'every step is host-signed');
  const humanStep = room.host.steps.find(s => s.by === 1 || s.by === 2);
  ok(humanStep && humanStep.isig, 'remote-player steps carry the player\u2019s own signature');
}

// ---- 3. Rejections: wrong turn, spoofed `by`, replay, full room -----------------------------
{
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2 }).init();
  await room.settle();
  room.host.start(); await room.settle();
  while (bannerWars.actor(room.host.state) === 0) { room.host.dispatch(nextAiAction(room.host.state)); }
  await room.settle();
  const who = bannerWars.actor(room.host.state);
  const other = who === 1 ? 2 : 1;
  const oc = room.client(other), wc = room.client(who);
  // flush the simultaneous buy phase for the human seats
  for (const c of [oc, wc]) {
    const sig = await c.id.sign(intentPayload(room.host.gid, 'flush-' + c.seat, { type: 'END_PHASE' }));
    c.pair.b.send({ t: 'intent', intentId: 'flush-' + c.seat, action: { type: 'END_PHASE' }, sig });
  }
  await room.settle();
  const errors = [];
  oc.rs.subscribe((s, m) => { if (m.error) errors.push(m.error); });
  // 3a. a correctly signed intent from the wrong seat is rejected by the host
  const a = { type: 'END_PHASE' };
  const id1 = 'x1';
  const sig = await oc.id.sign(intentPayload(room.host.gid, id1, a));
  const rev0 = room.host.rev;
  oc.pair.b.send({ t: 'intent', intentId: id1, action: a, sig });
  await room.settle();
  ok(room.host.rev === rev0 && errors.some(e => /not your turn/i.test(e)), 'wrong-turn intent rejected by the host');
  // 3b. an intent claiming to act as someone else is rejected
  const spoof = { type: 'END_PHASE', by: who };
  const sig2 = await oc.id.sign(intentPayload(room.host.gid, 'x2', spoof));
  oc.pair.b.send({ t: 'intent', intentId: 'x2', action: spoof, sig: sig2 });
  await room.settle();
  ok(room.host.rev === rev0, 'intent carrying a spoofed `by` is rejected');
  // 3c. bad signature
  wc.pair.b.send({ t: 'intent', intentId: 'x3', action: a, sig: 'AAAA' });
  await room.settle();
  ok(room.host.rev === rev0, 'bad signature is rejected');
  // 3d. a legitimate intent, replayed, is applied once
  const sig4 = await wc.id.sign(intentPayload(room.host.gid, 'x4', a));
  for (let i = 0; i < 3; i++) wc.pair.b.send({ t: 'intent', intentId: 'x4', action: a, sig: sig4 });
  await room.settle();
  ok(room.host.rev === rev0 + 1, 'replayed intent applied exactly once');
  ok(same(room), 'peers still agree after rejections and replays');
  // 3e. room is full / game started
  const late = await room.join('Late');
  const errs = []; late.rs.subscribe((s, m) => { if (m.error) errs.push(m.error); });
  await room.settle();
  ok(errs.length && /already started|full/i.test(errs[0]), 'a stranger cannot join a started game');
}
{
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }], clientCount: 1 }).init();
  const late = await room.join('Extra');
  const errs = []; late.rs.subscribe((s, m) => { if (m.error) errs.push(m.error); });
  await room.settle();
  ok(errs.length && /full/i.test(errs[0]), 'lobby rejects a player when every seat is taken');
}

// ---- 4. Tamper evidence ------------------------------------------------------------------------
{
  // 4a. step altered in transit: host signature no longer matches
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }], clientCount: 1 }).init();
  await room.settle(); room.host.start(); await room.settle();
  room.links[0].link.tamper.ab = m => {
    if (m.t === 'steps' && m.steps.length && m.steps[0].action.type === 'RECRUIT') m.steps[0].action.count = 9;
    return m;
  };
  for (let i = 0; i < 60 && !room.clients[0].rs.fault; i++) {
    room.host.runAi();
    if (bannerWars.actor(room.host.state) === 0) room.host.dispatch(nextAiAction(room.host.state));
    else break;
    await room.settle();
  }
  ok(!!room.clients[0].rs.fault && /signature/i.test(room.clients[0].rs.fault), 'altered step is caught: ' + room.clients[0].rs.fault);
  ok(!room.clients[0].rs.dispatch({ type: 'END_TURN' }).ok, 'a frozen client refuses to act');
}
{
  // 4b. rogue host applies an unsigned intent "from" a player: other clients notice
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2, host: { _unsafeAcceptUnsigned: true } }).init();
  await room.settle(); room.host.start(); await room.settle();
  while (bannerWars.actor(room.host.state) === 0) room.host.dispatch(nextAiAction(room.host.state));
  await room.settle();
  const who = bannerWars.actor(room.host.state), victim = room.client(who), watcher = room.client(who === 1 ? 2 : 1);
  victim.pair.b.send({ t: 'intent', intentId: 'forged', action: { type: 'END_TURN' }, sig: 'AAAA' });
  await room.settle();
  ok(room.host.rev > 0 && !!watcher.rs.fault && /player signature/i.test(watcher.rs.fault), 'forged player action is detected by other clients: ' + watcher.rs.fault);
}

// ---- 5. Packet loss: retransmission converges ------------------------------------------------
{
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2, drop: 0.25, maxRounds: 6 }).init();
  for (let i = 0; i < 12; i++) { await room.settle(); await room.retransmit(1); }
  ok(room.host.seats[1].pubKey && room.host.seats[2].pubKey, 'seats claimed despite 25% loss (hello is retried via lobby sync)');
  room.host.start();
  await room.settle(); await room.retransmit(4);
  ok(room.clients.every(c => c.rs.state), 'clients got the initial state despite loss');
  const n = await drive(room, { lossy: true, maxSteps: 500 });
  await room.retransmit(10);
  const stats = room.links.reduce((a, l) => a + l.link.stats.dropped, 0);
  ok(stats > 50, `network really dropped messages (${stats})`);
  ok(same(room), `all peers converge to the same digest after ${room.host.rev} steps under loss`);
  ok(room.clients.every(c => !c.rs.fault), 'no faults under loss');
}

// ---- 6. Reconnect and resume ------------------------------------------------------------------
{
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'AI', ai: true }], clientCount: 1, maxRounds: 30 }).init();
  await room.settle(); room.host.start(); await room.settle();
  const c = room.clients[0], seatBefore = c.rs.seat;
  // play with the client connected, then go offline right when it is the host's turn
  for (let i = 0; i < 400 && !room.host.outcome(); i++) {
    room.host.runAi();
    await room.settle();
    const who = bannerWars.actor(room.host.state);
    if (who === 0 && i >= 15) break;
    if (who === 0) room.host.dispatch(nextAiAction(room.host.state));
    else if (who === 1) { const { by, ...a } = nextAiAction(room.host.state); c.rs.dispatch(a); }
    await room.settle();
  }
  const revBefore = c.rs.rev;
  // connection drops; host keeps going until it needs seat 1 to act
  room.links[0].link.down = true;
  for (let i = 0; i < 400 && !room.host.outcome(); i++) {
    room.host.runAi();
    const who = bannerWars.actor(room.host.state);
    if (who !== 0) break;
    room.host.dispatch(nextAiAction(room.host.state));
  }
  await room.settle();
  ok(room.host.rev > revBefore, `host advanced while the client was offline (${revBefore} -> ${room.host.rev})`);
  ok(c.rs.rev === revBefore, 'offline client is still at its old rev');
  // reconnect over a fresh transport, same identity
  const pair = createLoopbackPair({ seed: 99 });
  room.links.push(pair);
  room.host.addPeer(pair.a);
  c.rs.attach(pair.b);
  c.pair = pair;
  await room.settle();
  ok(c.rs.seat === seatBefore, 'client reclaimed its original seat by key');
  ok(c.rs.rev === room.host.rev && same(room), 'client caught up from its last rev and matches the host digest');
  ok(!c.rs.fault, 'no fault after resume');
  // client can act again
  const who = bannerWars.actor(room.host.state);
  if (who === 1) {
    const { by, ...a } = nextAiAction(room.host.state);
    const before = room.host.rev;
    ok(c.rs.dispatch(a).ok, 'resumed client can dispatch');
    await room.settle();
    ok(room.host.rev === before + 1 && same(room), 'resumed client\u2019s action is applied everywhere');
  }
}

// ---- 7. The sync layer is game-agnostic: a different game over the same signed host/client code ----
{
  const raceTo10 = {
    id: 'race-to-10', mode: 'turn-based', players: { min: 2, max: 2 },
    initial: cfg => ({ total: 0, turn: 0, winner: null, n: cfg.players.length }),
    actor: s => (s.winner === null ? s.turn : null),
    validate(s, a, by) { try { this.apply(s, a, by); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } },
    apply(s, a, by) {
      if (s.winner !== null) throw new Error('The game is over.');
      if (by !== s.turn) throw new Error('It is not your turn.');
      if (a.type !== 'ADD' || ![1, 2, 3].includes(a.n)) throw new Error('Add 1, 2 or 3.');
      const total = s.total + a.n;
      return { ...s, total, turn: (s.turn + 1) % s.n, winner: total >= 10 ? by : null };
    },
    outcome: s => (s.winner === null ? null : { winner: s.winner }),
    serialize: canonical, digest: s => digest(s),
  };
  const room = await new Room({ seats: [{ name: 'H' }, { name: 'B' }], clientCount: 1, game: raceTo10 }).init();
  await room.settle(); room.host.start(); await room.settle();
  const c = room.clients[0];
  ok(c.rs.state && c.rs.state.total === 0, 'a second, unrelated game starts through the same host/client sessions');
  while (!room.host.outcome()) {
    const who = raceTo10.actor(room.host.state);
    if (who === 0) room.host.dispatch({ type: 'ADD', n: 2 });
    else c.rs.dispatch({ type: 'ADD', n: 3 });
    await room.settle();
  }
  ok(room.host.outcome().winner !== undefined && same(room), `race-to-10 finished with a winner and identical digests (${room.host.rev} signed steps)`);
  ok(!c.rs.dispatch({ type: 'ADD', n: 9 }).ok, 'the second game\u2019s own rules are enforced by the shared session code');
  let guard = '';
  try { new HostSession({ identity: room.hostId, config: { players: [{}, {}] }, game: { ...raceTo10, mode: 'real-time' } }); } catch (e) { guard = e.message; }
  ok(/turn-based/.test(guard), 'a real-time game is refused by the LogSync host with a clear message: ' + guard);
  try { new RemoteSession({ identity: room.hostId, hostPubKey: 'x', game: { ...raceTo10, mode: 'real-time' } }); guard = ''; } catch (e) { guard = e.message; }
  ok(/turn-based/.test(guard), 'and by the LogSync client');
}

if (failed) { console.error(`\n${failed} network check(s) failed`); process.exit(1); }
console.log('\nAll network checks passed.');
