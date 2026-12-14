// Service worker: makes the app work offline and lets it pick up updates.
// - Precaches the app shell and vendor/ into a cache named after APP_VERSION (js/version.js).
// - Serves same-origin app files cache-first; deletes caches from older versions on activate.
// - Never caches or intercepts CSV files. Your ledger is read and written through the File System Access API
//   and never goes through this worker.
// - Waits for the page to send SKIP_WAITING (after you press Reload) before taking over, so an update
//   never interrupts an edit.
importScripts('./js/version.js', './precache.js');

const CACHE = `amui-v${self.APP_VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(self.PRECACHE.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('amui-v') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'GET_VERSION') event.ports[0]?.postMessage(self.APP_VERSION);
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/\.csv$/i.test(url.pathname)) return; // CSV files are never cached
  if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      return (await cache.match('./index.html')) || fetch(req);
    }
    // Font URLs carry a ?hash query; the cache holds them without it.
    return (await cache.match(req, { ignoreSearch: true })) || fetch(req);
  })());
});
