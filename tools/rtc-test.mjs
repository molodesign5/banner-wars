// Run with: npm run test:rtc
// Tests the WebRTC upgrade path with a fake RTCPeerConnection (see tools/testkit.mjs).
import { createIdentity } from '../dist/shared/crypto.js';
import { createEphemeral, deriveKey, seal, open } from '../dist/shared/seal.js';
import { bannerWars } from '../dist/shared/gamedef.js';
import { nextAiAction } from '../dist/shared/ai.js';
import { SignalSession, newSid } from '../dist/client/net/signal.js';
import { WebRtcLink } from '../dist/client/net/webrtc.js';
import { FallbackPeerTransport } from '../dist/client/net/fallback.js';
import { FakeRtcWorld, makeWorld, addClient, settle, until, sleep } from './testkit.mjs';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };

// ---- 1. Seal: authenticated encryption ----------------------------------------------------------
{
  const a = await createEphemeral(), b = await createEphemeral();
  const ka = await deriveKey(a.priv, b.pub), kb = await deriveKey(b.priv, a.pub);
  const box = await seal(ka, { kind: 'offer', sdp: 'v=0 secret-ip 203.0.113.9' }, 'sid|host');
  ok(!JSON.stringify(box).includes('203.0.113.9'), 'sealed box does not contain the plaintext');
  const back = await open(kb, box, 'sid|host');
  ok(back.sdp.includes('203.0.113.9'), 'the peer can open the box');
  let failedOpen = 0;
  try { await open(kb, box, 'sid|client'); } catch { failedOpen++; }
  try { await open(kb, { ...box, ct: box.ct.slice(0, -4) + 'AAAA' }, 'sid|host'); } catch { failedOpen++; }
  const c = await createEphemeral();
  try { await open(await deriveKey(c.priv, a.pub), box, 'sid|host'); } catch { failedOpen++; }
  ok(failedOpen === 3, 'wrong context, tampering and a third party all fail to open the box');
}

// ---- 2. SignalSession: identity-bound key exchange --------------------------------------------------
{
  const hostId = await createIdentity(), clientId = await createIdentity(), mallory = await createIdentity();
  const sid = newSid();
  const wire = []; // everything the Room could see
  let hostS, clientS;
  hostS = new SignalSession({ sid, role: 'host', identity: hostId, peerPubKey: clientId.pubKey, send: p => { wire.push(p); clientS.handle(p); } });
  clientS = new SignalSession({ sid, role: 'client', identity: clientId, peerPubKey: hostId.pubKey, send: p => { wire.push(p); hostS.handle(p); } });
  const got = [];
  clientS.onsignal = (k, d) => got.push([k, d]);
  await hostS.start(); await Promise.all([hostS.ready, clientS.ready]);
  await hostS.send('offer', { sdp: 'SECRET-SDP 198.51.100.7' });
  await sleep(20);
  ok(got.length === 1 && got[0][1].sdp.includes('198.51.100.7'), 'encrypted offer reaches the peer');
  ok(!JSON.stringify(wire).includes('198.51.100.7'), 'the relay never sees the SDP or IP addresses');

  // A man in the middle (the Room) replaces the client's ephemeral key with its own
  const sid2 = newSid();
  let h2, c2;
  h2 = new SignalSession({ sid: sid2, role: 'host', identity: hostId, peerPubKey: clientId.pubKey, send: p => c2.handle(p) });
  c2 = new SignalSession({ sid: sid2, role: 'client', identity: clientId, peerPubKey: hostId.pubKey, send: async p => {
    const evil = await createEphemeral();
    h2.handle({ ...p, eph: evil.pub }); // swap the key, keep the honest signature
  } });
  await h2.start(); await sleep(50);
  let hostReady = false; h2.ready.then(() => { hostReady = true; }, () => {});
  await sleep(20);
  ok(!hostReady && h2.failed, 'a substituted ephemeral key is rejected (signature binds the key): ' + h2.failed);

  // an attacker who signs with their own identity cannot impersonate the client
  const sid3 = newSid();
  const h3 = new SignalSession({ sid: sid3, role: 'host', identity: hostId, peerPubKey: clientId.pubKey, send: () => {} });
  await h3.start();
  const evil = await createEphemeral();
  const fake = new SignalSession({ sid: sid3, role: 'client', identity: mallory, peerPubKey: hostId.pubKey, send: p => h3.handle(p) });
  fake.eph = evil;
  await fake._sendKey(); await sleep(20);
  ok(h3.failed && !h3.key, 'a peer signing with the wrong identity cannot complete the exchange');
}

// ---- 3. WebRtcLink fragmentation ------------------------------------------------------------------
{
  const rtc = new FakeRtcWorld();
  const pending = { host: [], client: [] };
  let host, client;
  host = new WebRtcLink({ role: 'host', rtc, signal: (k, d) => client.handleSignal(k, d), connectTimeoutMs: 1000 });
  client = new WebRtcLink({ role: 'client', rtc, signal: (k, d) => host.handleSignal(k, d), connectTimeoutMs: 1000 });
  const got = []; client.onmessage = m => got.push(m);
  await host.start();
  await until(() => host.state === 'open' && client.state === 'open', 'link open');
  const big = { t: 'steps', steps: Array.from({ length: 400 }, (_, i) => ({ rev: i, action: { type: 'MOVE', pad: 'x'.repeat(200) } })) };
  ok(JSON.stringify(big).length > 50000, `test message is large (${JSON.stringify(big).length} chars, channel limit ${rtc.maxMessage})`);
  ok(host.send(big), 'large message accepted for sending');
  host.send({ t: 'small', n: 1 });
  await until(() => got.length === 2, 'both messages delivered');
  ok(JSON.stringify(got[0]) === JSON.stringify(big) && got[1].n === 1, 'large message is fragmented and reassembled intact, order preserved');
  ok(!host.send({ t: 'x', pad: 'y'.repeat(2_000_000) }), 'absurdly large messages are refused instead of flooding the channel');
  host.close(); await sleep(10);
  ok(client.state === 'closed' && !host.send({ t: 'x' }), 'closing one end closes the other and sends fail fast');
}

// ---- helpers for game-level tests ------------------------------------------------------------------
async function drive(w, { maxSteps = 4000, stopAt = Infinity } = {}) {
  let steps = 0;
  while (steps < maxSteps && steps < stopAt && !w.host.outcome()) {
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
      for (let t = 0; t < 60 && w.host.rev === before; t++) await settle(w);
      steps++;
    }
    await settle(w);
  }
  return steps;
}
const digests = w => new Set(w.sessions.map(s => bannerWars.digest(s.state))).size;

// ---- 4. Upgrade to WebRTC and play on it ------------------------------------------------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }, { name: 'AI', ai: true }], clientCount: 2 });
  await settle(w); w.host.start(); await settle(w);
  ok(w.clients.every(c => c.rs.state), 'game starts over the relay immediately (no waiting for WebRTC)');
  await until(() => w.clients.every(c => c.rs.path === 'webrtc'), 'clients on webrtc');
  ok(Object.values(w.host.paths()).every(p => p === 'webrtc'), 'host reports every peer on webrtc: ' + JSON.stringify(w.host.paths()));
  ok(w.rtc.created >= 4, `peer connections were created (${w.rtc.created})`);

  const relayedBefore = w.core.stats.relayed, deliveredBefore = w.rtc.delivered;
  const n = await drive(w, { stopAt: 120 });
  await settle(w);
  const relayedDuring = w.core.stats.relayed - relayedBefore, viaRtc = w.rtc.delivered - deliveredBefore;
  ok(viaRtc > 100, `game traffic flows over the data channels (${viaRtc} messages)`);
  ok(relayedDuring < viaRtc / 20, `the Room relays almost nothing once upgraded (${relayedDuring} vs ${viaRtc} direct)`);
  await drive(w);
  await settle(w);
  ok(w.host.outcome() !== null && digests(w) === 1, `full game completes on WebRTC, all peers agree (${w.host.rev} steps)`);
  ok(w.clients.every(c => !c.rs.fault), 'no faults');
}

// ---- 5. WebRTC impossible: relay carries the whole game, host retries with backoff -------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'AI', ai: true }], clientCount: 1 });
  w.rtc.blocked = true;
  await settle(w); w.host.start(); await settle(w);
  const peer = [...w.hub.transports.values()][0];
  await until(() => peer.totalAttempts >= 3, 'host retried negotiation', 5000);
  ok(peer.path === 'relay' && w.clients[0].rs.path === 'relay', `blocked network: both stay on relay after ${peer.totalAttempts} attempts`);
  await drive(w); await settle(w);
  ok(w.host.outcome() !== null && digests(w) === 1, 'full game completes over the relay alone');
  ok(w.rtc.delivered === 0, 'no data was ever sent on a (non-existent) direct channel');
}

// ---- 6. Mid-game drop falls back to relay, then recovers --------------------------------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2 });
  await settle(w); w.host.start(); await settle(w);
  await until(() => w.clients.every(c => c.rs.path === 'webrtc'), 'upgrade');
  await drive(w, { stopAt: 60 });
  const revBefore = w.host.rev;
  w.rtc.blocked = true;     // the network is also degraded, so the first retry cannot succeed
  w.rtc.sever();
  await settle(w);
  await until(() => w.clients.every(c => c.rs.path === 'relay'), 'fell back to relay');
  ok(Object.values(w.host.paths()).every(p => p === 'relay'), 'host also sees every peer back on relay');
  ok(w.clients.every(c => !c.rs.fault), 'the drop caused no fault and no handshake');
  const relayedBefore = w.core.stats.relayed;
  await drive(w, { stopAt: 60 });
  await settle(w);
  ok(w.host.rev > revBefore + 10 && digests(w) === 1, `play continued seamlessly over the relay (${revBefore} -> ${w.host.rev})`);
  ok(w.core.stats.relayed > relayedBefore + 30, 'traffic moved to the relay');
  w.rtc.blocked = false;    // the network recovers
  await until(() => w.clients.every(c => c.rs.path === 'webrtc'), 'upgraded again after recovery', 6000);
  ok(true, 'paths upgraded again automatically after the network recovered');
  await drive(w); await settle(w);
  ok(w.host.outcome() !== null && digests(w) === 1, 'game finishes after the upgrade, all peers agree');
}

// ---- 7. Mixed paths in one game ------------------------------------------------------------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 0 });
  const good = await addClient(w, 'Good');
  const blockedRtc = new FakeRtcWorld(); blockedRtc.blocked = true;
  const bad = await addClient(w, 'Bad', undefined, { rtc: blockedRtc });
  await settle(w); w.host.start(); await settle(w);
  await until(() => good.rs.path === 'webrtc', 'good client upgraded');
  await sleep(150);
  ok(good.rs.path === 'webrtc' && bad.rs.path === 'relay', 'one client direct, the other on relay, same game');
  await drive(w); await settle(w);
  ok(w.host.outcome() !== null && digests(w) === 1, 'the game completes with mixed paths and everyone agrees');
}

// ---- 8. Signalling hygiene ------------------------------------------------------------------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 1 });
  await settle(w); w.host.start(); await settle(w);
  await until(() => w.clients[0].rs.path === 'webrtc', 'upgrade');
  const created = w.rtc.created;
  // junk, stale and forged signalling from the client side must not disturb the host
  const room = w.clients[0].room;
  room.sendRelay('host', { t: 'rtc.key', sid: 'deadbeefdeadbeef', eph: 'x', sig: 'y' });
  room.sendRelay('host', { t: 'rtc.enc', sid: 'deadbeefdeadbeef', iv: 'a', ct: 'b' });
  room.sendRelay('host', { t: 'rtc.want' });
  await settle(w); await sleep(30);
  ok(w.rtc.created === created && w.host.paths()[1] === 'webrtc', 'unknown sessions and an early rtc.want are ignored while connected');
  ok(!w.clients[0].rs.fault, 'no fault from the noise');

  // rtc.* from someone who never said hello is ignored (no transport exists for them)
  const { RoomClient } = await import('../dist/client/net/relay.js');
  const strangerId = await createIdentity();
  const stranger = new RoomClient({ socket: w.net.socket(), identity: strangerId, name: 'Stranger' });
  await stranger.ready; w.rooms.push(stranger);
  stranger.sendRelay('host', { t: 'rtc.key', sid: 'abc', eph: 'x', sig: 'y' });
  stranger.sendRelay('host', { t: 'rtc.want' });
  await settle(w);
  ok(w.hub.transports.size === 1, 'signalling from a peer without a session creates nothing on the host');
}

// ---- 9. Host restarts its session: old direct links are dropped and rebuilt ---------------------------------
{
  const w = await makeWorld({ seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2 });
  await settle(w); w.host.start(); await settle(w);
  await until(() => w.clients.every(c => c.rs.path === 'webrtc'), 'upgrade');
  await drive(w, { stopAt: 30 });
  // host disconnects from the Room and comes back
  w.hostRoom.close(); await settle(w);
  await until(() => w.clients.every(c => c.rs.path === 'relay'), 'clients drop the dead direct link');
  const { RoomClient, RelayHostHub } = await import('../dist/client/net/relay.js');
  const back = new RoomClient({ socket: w.net.socket(), identity: w.hostId, name: 'Host' });
  await back.ready; w.rooms.push(back);
  w.hub = new RelayHostHub(back, w.host, { rtc: w.rtc, identity: w.hostId, connectTimeoutMs: 600, backoffMs: [60, 120], maxAttempts: 3 });
  await settle(w);
  await until(() => w.clients.every(c => c.rs.path === 'webrtc' && c.rs.rev === w.host.rev), 'direct links rebuilt', 6000);
  ok(true, 'after the host returns, clients re-handshake and the direct paths are rebuilt');
  await drive(w); await settle(w);
  ok(w.host.outcome() !== null && digests(w) === 1, 'game finishes after host return');
}

if (failed) { console.error(`\n${failed} rtc check(s) failed`); process.exit(1); }
console.log('\nAll rtc checks passed.');
process.exit(0);
