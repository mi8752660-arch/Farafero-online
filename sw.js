/* Farafero ERP service worker.
   Only erp.html is handled. Everything else on the site passes straight
   through untouched, so the store and its assets are never cached by it. */
const CACHE = 'farafero-erp-1';

self.addEventListener('install', function () { self.skipWaiting(); });

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) { if (k !== CACHE) return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var u;
  try { u = new URL(e.request.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;
  if (!/\/erp\.html$/.test(u.pathname)) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-store' })
      .then(function (r) {
        var copy = r.clone();
        caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        return r;
      })
      .catch(function () { return caches.match(e.request); })
  );
});
