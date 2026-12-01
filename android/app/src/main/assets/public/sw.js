// Masti Video minimal service worker for PWA installability without stale-cache lock-in
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // Network-first default behavior; avoids serving stale auth or feed bundles.
});
