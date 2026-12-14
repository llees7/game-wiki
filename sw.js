// Service worker: keeps the app usable offline and serves saved images for favorites.
const SHELL = 'gw-shell-v3';
const OFFLINE = 'gw-offline'; // images and wiki styles saved with favorites
const FILES = ['./', 'index.html', 'app.js', 'style.css', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('gw-shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The app's own files: try the network first so updates show up, fall back to the saved copy.
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      const c = await caches.open(SHELL);
      try {
        const r = await fetch(req.url, { cache: 'no-cache' }); // always check for a newer version
        if (r.ok) c.put(req, r.clone());
        return r;
      } catch {
        return (await c.match(req, { ignoreSearch: true })) || (await c.match('index.html'));
      }
    })());
    return;
  }

  // Wiki images and styles: use a saved copy if a favorite stored one.
  if (req.destination === 'image' || req.destination === 'style') {
    e.respondWith((async () => {
      const c = await caches.open(OFFLINE);
      return (await c.match(req.url)) || fetch(req);
    })());
  }
});
