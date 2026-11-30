/*
 * 670PASS verifier service worker.
 * Goal: after one online visit the scanner page loads with no network, so a guard at a remote gate can
 * still verify signed (offline) QR codes. Only the scanner shell is cached — never API responses,
 * photos or anything personal.
 */
const VERSION = 'v1';
const SHELL_CACHE = `670pass-shell-${VERSION}`;
const ASSET_CACHE = `670pass-assets-${VERSION}`;
const SHELL_URLS = ['/scan', '/manifest.webmanifest', '/icons/icon-192.png', '/brand/logo.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((url) => cache.add(url))))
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
            .filter((k) => k.startsWith('670pass-') && k !== SHELL_CACHE && k !== ASSET_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // never touch the API (auth, personal data, CRL freshness)
  if (url.pathname.startsWith('/api/')) return;

  // hashed build assets are immutable: cache-first
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/brand/')
  ) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok) cache.put(request, res.clone());
        return res;
      }),
    );
    return;
  }

  // the scanner page itself: network first, fall back to the cached shell when offline
  if (request.mode === 'navigate' && (url.pathname === '/scan' || url.pathname === '/')) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok && url.pathname === '/scan') {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put('/scan', copy));
          }
          return res;
        })
        .catch(() => caches.match('/scan').then((hit) => hit || Response.error())),
    );
  }
});
