/* Farafero service worker.
   Two jobs:
   1. erp.html - network-first with an offline copy, as before.
   2. The customer store (index.html) - network-first for the page so a new
      build shows up on the next visit, with the last copy as an offline
      fallback, plus cache-first for its manifest and icons.
   Everything else on the site passes straight through untouched. */
const BUILD = '20261228a';
const ERP_CACHE = 'farafero-erp-2';
const STORE_CACHE = 'farafero-store-' + BUILD;
const STORE_SHELL = [
  '/',
  '/index.html',
  '/store.webmanifest',
  '/store-icon-192.png',
  '/store-icon-512.png',
  '/store-apple-touch-icon.png'
];
const STORE_ASSET = /^\/(store\.webmanifest|store-icon-192\.png|store-icon-512\.png|store-icon-maskable-512\.png|store-apple-touch-icon\.png|og-image\.jpg)$/;

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(STORE_CACHE).then(function (c) {
      return Promise.all(STORE_SHELL.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== ERP_CACHE && k !== STORE_CACHE) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
     .then(function () {
       return self.clients.matchAll({ type: 'window' }).then(function (cs) {
         cs.forEach(function (c) { try { c.postMessage({ t: 'f3sw', build: BUILD }); } catch (e) {} });
       });
     })
  );
});

function erp(e) {
  e.respondWith(
    fetch(e.request, { cache: 'no-store' })
      .then(function (r) {
        var copy = r.clone();
        caches.open(ERP_CACHE).then(function (c) { c.put(e.request, copy); });
        return r;
      })
      .catch(function () { return caches.match(e.request); })
  );
}

function storePage(e) {
  e.respondWith(
    fetch(e.request, { cache: 'no-store' })
      .then(function (r) {
        if (r && r.ok && r.type === 'basic') {
          var copy = r.clone();
          caches.open(STORE_CACHE).then(function (c) { c.put('/index.html', copy); });
        }
        return r;
      })
      .catch(function () {
        return caches.match('/index.html').then(function (r) {
          return r || caches.match('/');
        });
      })
  );
}

function storeAsset(e) {
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      var net = fetch(e.request).then(function (r) {
        if (r && r.ok) {
          var copy = r.clone();
          caches.open(STORE_CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return r;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
}

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var u;
  try { u = new URL(e.request.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;
  if (/\/erp\.html$/.test(u.pathname)) return erp(e);
  if (STORE_ASSET.test(u.pathname)) return storeAsset(e);
  if (e.request.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html')) return storePage(e);
});

