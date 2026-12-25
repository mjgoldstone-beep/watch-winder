// Lets the app open without a signal. Always tries the network first, so a new
// version pushed to GitHub shows up the next time the app is opened online.
const CACHE = 'winder-v7';
const FILES = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/ai.js', 'js/art.js', 'js/store.js', 'js/photos.js', 'js/framing.js', 'js/github.js', 'js/format.js', 'vendor/anthropic.js', 'fonts/jost.woff2', 'manifest.webmanifest', 'icons/icon-192.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('winder-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) ?? Response.error()));
});
