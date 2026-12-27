// End-to-end check of a running Worker:  npm run smoke [-- https://your-worker.workers.dev]
// Needs Node 22+ (global WebSocket). Cannot pass Turnstile, so run it with Turnstile off.
import { createIdentity } from '../src/shared/crypto.js';
import { createApi } from '../src/client/net/api.js';
import { joinRoom } from '../src/client/net/relay.js';

const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
const step = m => console.log('ok:', m);
const timer = setTimeout(() => { console.error('FAIL: timed out'); process.exit(1); }, 20000);

const host = await createIdentity(), guest = await createIdentity();
const api = createApi({ identity: host, base, getTurnstileToken: () => { throw new Error('Turnstile is on; the smoke test cannot solve it.'); } });

const page = await fetch(base + '/');
if (!page.ok) throw new Error('site not served: ' + page.status);
step('site is served');
const code = await api.createRoom(3);
step('session + room ' + code);
step(`ICE servers: ${(await api.iceServers()).length}`);

const h = await joinRoom({ url: api.roomUrl(code), identity: host, name: 'Host' });
const got = new Promise(resolve => { h.onrelay = (from, payload) => resolve(payload); });
const g = await joinRoom({ url: api.roomUrl(code), identity: guest, name: 'Guest' });
g.sendRelay('host', { ping: 1 });
if ((await got).ping !== 1) throw new Error('relay payload differs');
step('WebSocket relay guest -> host');

h.close(); g.close(); clearTimeout(timer);
console.log('\nAll good: ' + base);
process.exit(0);
