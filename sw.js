// Network first (at most 3 seconds), cache as fallback: updates arrive when online, the app keeps working offline.
const CACHE = 'tuinplanner-v11';
const FILES = [
  './', './index.html', './style.css', './app.js', './logic.js', './store.js', './sync.js', './sync-core.js',
  './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './logo.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('tuinplanner-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Server data is never cached.
  if (url.pathname.includes('/api/')) return;
  const network = fetch(request, { cache: 'no-cache' }).then((response) => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)));
    }
    return response;
  });
  const cached = async () => (await caches.match(request, { ignoreSearch: true }))
    || (request.mode === 'navigate' ? caches.match('./index.html') : undefined);
  // An unreachable server can hang for a long time: after 3 seconds the stored copy is used.
  const slow = new Promise((done) => setTimeout(done, 3000)).then(cached).then((hit) => hit || network);
  event.respondWith(
    Promise.race([network, slow]).catch(async () => (await cached()) || Response.error()),
  );
  event.waitUntil(network.catch(() => {}));
});
