const SW_VERSION = '2025-09-01-1';

self.addEventListener('install', () => {
  // Do not skip waiting automatically; wait for a SKIP_WAITING message.
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames.map(name => (name === SW_VERSION ? null : caches.delete(name))));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
