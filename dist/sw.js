// Offline support: the page shell is cached so the app opens without signal;
// booking and maps always go to the network (Fresha, Google Maps).
const CACHE = 'aristocut-v7';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'club.js', 'home-account.js', 'manifest.webmanifest',
  'cont.html', 'confidentialitate.html', 'config.js', 'supa.js', 'qr.js', 'ui.js', 'account.js',
  'assets/barber-still-life.jpg', 'assets/logo.jpg', 'assets/icon-192.png',
  'assets/style-taper.jpg', 'assets/style-crop.jpg', 'assets/style-part.jpg',
  'assets/fonts/instrument-serif.ttf', 'assets/fonts/instrument-serif-italic.ttf'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  // Network first, so price or hours changes show up at once; cache as fallback offline.
  event.respondWith(
    fetch(request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html')))
  );
});
