/* ShopMaster service worker — Phase 14 offline POS.
 *
 * Strategy:
 *  - App shell / static assets: stale-while-revalidate (versioned cache).
 *  - Navigations: network-first, falling back to the cached shell so the
 *    POS opens offline (catalog/cart/sync data lives in IndexedDB).
 *  - NEVER cache API or auth traffic: any /api/ path, any /auth/ path,
 *    cross-origin requests (the API runs on its own origin), non-GET
 *    requests, and requests carrying an Authorization header are passed
 *    straight to the network. No tokens ever enter Cache Storage.
 *  - Background Sync ('shopmaster-pos-sync'): ask open clients to run the
 *    outbox sync engine (it needs the in-memory access token, which the
 *    service worker deliberately never sees).
 */
const VERSION = 'v1';
const CACHE = `shopmaster-shell-${VERSION}`;
const PRECACHE = ['/', '/app/pos', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.allSettled(PRECACHE.map((url) => cache.add(url))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('shopmaster-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isNeverCache(url, request) {
  return (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/auth/') ||
    request.headers.has('authorization')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (isNeverCache(url, request)) return; // straight to network, uncached

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (
            (await cache.match(request, { ignoreSearch: true })) ||
            (url.pathname.startsWith('/app')
              ? await cache.match('/app/pos')
              : await cache.match('/')) ||
            Response.error()
          );
        }),
    );
    return;
  }

  // Static assets & app-shell resources: stale-while-revalidate.
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag !== 'shopmaster-pos-sync') return;
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        for (const client of clients) {
          client.postMessage({ type: 'POS_SYNC_REQUEST' });
        }
      }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
