// Optional integration test with a REAL WebRTC stack (werift, pure JS) instead of the fake.
// Setup once:  npm install --save-dev werift      Run:  npm run test:webrtc
import * as werift from 'werift';
import { bannerWars } from '../dist/shared/gamedef.js';
import { nextAiAction } from '../dist/shared/ai.js';
import { makeWorld, until, sleep } from './testkit.mjs';

let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };

const w = await makeWorld({
  seats: [{ name: 'H' }, { name: 'B' }, { name: 'C' }], clientCount: 2,
  hubOpts: { rtc: werift, connectTimeoutMs: 15000 },
  clientOpts: { rtc: werift, connectTimeoutMs: 15000 },
});
const synced = () => w.host.busy === 0 && w.clients.every(c => c.rs.rev === w.host.rev && c.rs.busy === 0);
await until(() => w.host.seats[1].pubKey && w.host.seats[2].pubKey, 'seats claimed');
w.host.start();
await until(() => w.clients.every(c => c.rs.state), 'initial state');
const t0 = Date.now();
await until(() => w.clients.every(c => c.rs.path === 'webrtc'), 'real WebRTC data channels open', 20000);
ok(true, `real ICE + DTLS + SCTP data channels opened for both clients in ${Date.now() - t0} ms`);
ok(Object.values(w.host.paths()).every(p => p === 'webrtc'), 'host sees both peers on webrtc: ' + JSON.stringify(w.host.paths()));

const relayedBefore = w.core.stats.relayed;
let steps = 0;
while (steps < 150 && !w.host.outcome()) {
  w.host.runAi();
  await until(synced, 'peers in sync', 15000);
  const who = bannerWars.actor(w.host.state);
  const act = nextAiAction(w.host.state);
  const { by, ...a } = act;
  if (who === 0) w.host.dispatch(act);
  else {
    const c = w.clients.find(x => x.rs.seat === who);
    const before = w.host.rev;
    const r = c.rs.dispatch(a);
    if (!r.ok) { ok(false, 'client rejected: ' + r.error); break; }
    await until(() => w.host.rev > before, 'host applied the client action', 15000);
  }
  await until(synced, 'peers in sync', 15000);
  steps++;
}
ok(steps >= 100 || w.host.outcome(), `played ${steps} turns of steps over real data channels (${w.host.rev} signed steps)`);
ok(new Set(w.sessions.map(s => bannerWars.digest(s.state))).size === 1, 'host and both clients have the same digest');
ok(w.clients.every(c => !c.rs.fault), 'no faults');
const relayed = w.core.stats.relayed - relayedBefore;
ok(relayed < 20, `the Room relayed almost nothing while on WebRTC (${relayed} messages)`);

// large message through a real SCTP channel (exercises fragmentation)
const big = { t: 'steps', steps: Array.from({ length: 300 }, (_, i) => ({ i, pad: 'z'.repeat(300) })) };
const got = [];
const peer = [...w.hub.transports.values()][0];
const client = w.clients.find(c => c.rs.seat === 1) || w.clients[0];
const orig = client.transport.onmessage;
client.transport.onmessage = m => { if (m.t === 'steps' && m.steps[0] && m.steps[0].pad) got.push(m); else orig(m); };
peer.send(big);
await until(() => got.length === 1, 'large message arrives', 10000);
ok(JSON.stringify(got[0]) === JSON.stringify(big), `a ${JSON.stringify(big).length}-char message arrives intact over a real channel`);

for (const c of w.clients) c.transport.close();
await sleep(200);
if (failed) { console.error(`\n${failed} real-webrtc check(s) failed`); process.exit(1); }
console.log('\nAll real WebRTC checks passed.');
process.exit(0);
