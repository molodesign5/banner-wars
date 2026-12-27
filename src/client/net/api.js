// Browser/Node client for the Worker API. `base` is '' on the deployed site and under `npm run dev`.
//   const api = createApi({ identity });
//   const code = await api.createRoom(6);                       // host
//   const room = await joinRoom({ url: api.roomUrl(code), identity, name });

export function createApi({ identity, base = '', getTurnstileToken = turnstileToken } = {}) {
  let session = null;

  async function call(path, init) {
    const r = await fetch(base + path, init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `${path} failed (${r.status})`);
    return body;
  }

  async function auth() {
    if (!session || session.exp < Date.now() + 60000) {
      const { turnstileSiteKey } = await call('/api/config');
      const turnstile = turnstileSiteKey ? await getTurnstileToken(turnstileSiteKey) : undefined;
      session = await call('/api/session', { method: 'POST', body: JSON.stringify({ pubKey: identity.pubKey, turnstile }) });
    }
    return { Authorization: `Bearer ${session.token}` };
  }

  return {
    async createRoom(maxPeers) {
      return (await call('/api/rooms', { method: 'POST', headers: await auth(), body: JSON.stringify({ maxPeers }) })).code;
    },
    async iceServers() {
      return (await call('/api/ice', { headers: await auth() })).iceServers;
    },
    async listings() {
      return (await call('/api/lobby')).listings;
    },
    async publish(listing) {
      await call('/api/lobby', { method: 'POST', headers: await auth(), body: JSON.stringify(listing) });
    },
    async withdraw() {
      await call('/api/lobby', { method: 'DELETE', headers: await auth() });
    },
    roomUrl(code) {
      const u = new URL(`${base}/ws/room/${encodeURIComponent(code)}`, globalThis.location?.href);
      u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return u.href;
    },
  };
}

let script = null;
async function turnstileToken(sitekey) {
  script ||= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    el.onload = resolve;
    el.onerror = () => { script = null; reject(new Error('Turnstile unavailable')); };
    document.head.append(el);
  });
  await script;
  return new Promise((resolve, reject) => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:200';
    document.body.append(box);
    let widget;
    const finish = (fn, value) => {
      clearTimeout(timer);
      if (widget !== undefined) window.turnstile.remove(widget);
      box.remove();
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Turnstile timed out')), 120000);
    widget = window.turnstile.render(box, {
      sitekey, action: 'session', appearance: 'interaction-only',
      callback: token => finish(resolve, token),
      'error-callback': () => finish(reject, new Error('Turnstile failed')),
    });
  });
}
