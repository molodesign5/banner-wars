import { Miniflare } from 'miniflare';
// Optional integration test: runs the real Worker + Room Durable Object inside workerd.
// Setup once:  npm install --save-dev miniflare@4      Run:  npm run test:worker
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentity } from '../src/shared/crypto.js';
import { RoomClient } from '../src/client/net/relay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mf = new Miniflare({
  workers: [{
    name: 'relay',
    modules: true,
    scriptPath: root + '/worker/index.js',
    modulesRoot: root,
    modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
    compatibilityDate: '2025-09-01',
    durableObjects: { ROOM: { className: 'Room', useSQLite: true } },
    unsafeEphemeralDurableObjects: true,
    bindings: { ALLOWED_ORIGINS: '', SESSION_SECRET: 'test-secret' },
  }],
});
let failed = 0;
const ok = (c, m) => { if (!c) { failed++; console.error('FAIL:', m); } else console.log('ok:', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function ws(code) {
  const res = await mf.dispatchFetch(`http://localhost/ws/room/${code}`, { headers: { Upgrade: 'websocket' } });
  if (res.status !== 101) return { status: res.status };
  const sock = res.webSocket; sock.accept();
  const s = { onmessage: null, onclose: null, send: d => sock.send(d), close: () => sock.close() };
  sock.addEventListener('message', ev => s.onmessage && s.onmessage({ data: ev.data }));
  sock.addEventListener('close', () => s.onclose && s.onclose());
  return { sock: s };
}

try {
  const hostId = await createIdentity(), bobId = await createIdentity();
  const post = (path, body, token) => mf.dispatchFetch('http://localhost' + path, {
    method: 'POST', body: JSON.stringify(body), headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  ok((await post('/api/session', { pubKey: 'garbage' })).status === 400, 'session rejects an invalid key');
  ok((await post('/api/rooms', {})).status === 401, 'room creation needs a session token');
  const { token } = await (await post('/api/session', { pubKey: hostId.pubKey })).json();
  const ice = await (await mf.dispatchFetch('http://localhost/api/ice', { headers: { Authorization: `Bearer ${token}` } })).json();
  ok(Array.isArray(ice.iceServers) && ice.iceServers.length >= 1 && ice.iceServers[0].urls, 'GET /api/ice returns ICE servers');
  let r = await post('/api/rooms', { maxPeers: 3 }, token);
  const { code } = await r.json();
  ok(r.status === 200 && /^[A-HJ-NP-Z2-9]{5}$/.test(code), `room created with code ${code}`);

  ok((await mf.dispatchFetch('http://localhost/ws/room/' + code)).status === 426, 'plain GET on the websocket route needs an upgrade');
  const missing = await ws('ZZZZZ');
  ok(missing.status === 404, 'unknown room code gives 404');

  const h = await ws(code);
  const host = new RoomClient({ socket: h.sock, identity: hostId, name: 'Host' });
  await host.ready;
  ok(host.role === 'host' && host.peerId === 'host', 'host authenticates against the real Durable Object');

  const b = await ws(code);
  const bob = new RoomClient({ socket: b.sock, identity: bobId, name: 'Bob' });
  await bob.ready;
  ok(bob.role === 'client' && bob.hostOnline, 'client joins and sees the host online');
  await sleep(50);
  ok(host.peers.length === 1 && host.peers[0].pubKey === bobId.pubKey, 'host receives the Room-authenticated peer list');

  const got = [];
  host.onrelay = (from, p) => got.push([from, p]);
  const back = []; bob.onrelay = (from, p) => back.push([from, p]);
  bob.sendRelay('host', { t: 'hello', n: 1 });
  await sleep(80);
  ok(got.length === 1 && got[0][0] === bob.peerId && got[0][1].n === 1, 'client -> host relay works in workerd');
  host.sendRelay(bob.peerId, { t: 'sync', n: 2 });
  await sleep(80);
  ok(back.length === 1 && back[0][0] === 'host' && back[0][1].n === 2, 'host -> client relay works in workerd');

  // an impostor cannot take the host role
  const evil = await createIdentity();
  const e = await ws(code);
  let err = null;
  try { await new RoomClient({ socket: e.sock, identity: { pubKey: hostId.pubKey, sign: evil.sign }, name: 'Evil' }).ready; } catch (x) { err = x.message; }
  ok(err && /signature|closed/i.test(err), 'host key without the private key is refused by the real Room: ' + err);

  // third and fourth person: room holds 3 (host + 2 clients)
  const c2Id = await createIdentity(), c3Id = await createIdentity();
  const c2 = new RoomClient({ socket: (await ws(code)).sock, identity: c2Id, name: 'C2' }); await c2.ready;
  let full = null;
  try { await new RoomClient({ socket: (await ws(code)).sock, identity: c3Id, name: 'C3' }).ready; } catch (x) { full = x.message; }
  ok(full && /full/i.test(full), 'room capacity is enforced: ' + full);

  // host goes away: clients are told
  host.close(); await sleep(100);
  ok(bob.hostOnline === false, 'clients are told when the host disconnects');
} finally {
  await mf.dispose();
}
if (failed) { console.error(failed + ' worker check(s) failed'); process.exit(1); }
console.log('\nAll worker checks passed.');
process.exit(0);
