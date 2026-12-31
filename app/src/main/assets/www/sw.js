// WebNeo · Service Worker (app shell precache + runtime stale-while-revalidate cache)
const VERSION = 'v1.8.52-beta4-settings-fixes';
const CACHE = 'webneo-shell-' + VERSION;
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/apk.js',
  './js/apk-axml.js',
  './js/apk-core.js',
  './js/apk-key.js',
  './js/ai.js',
  './js/harness.js',
  './js/build.js',
  './js/editor.js',
  './js/mobile-cursor.js',
  './js/host.js',
  './js/icons.js',
  './js/lsp.js',
  './js/sanitize.js',
  './js/manifest.js',
  './js/md3.js',
  './js/plugins.js',
  './js/preview.js',
  './js/store.js',
  './js/terminal.js',
  './js/templates.js',
  './js/ui.js',
  './js/visual.js',
  './js/zip-import.js',
  './vendor/md3/md3.bundle.js',
  './vendor/apk-shell/shell.apk',
  './vendor/monaco/vs/loader.js',
  './vendor/monaco/vs/editor/editor.main.js',
  './vendor/monaco/vs/editor/editor.main.css',
  './vendor/fonts/JetBrainsMono-Regular.woff2',
  './vendor/fonts/FiraCode-Regular.woff2',
  './vendor/fonts/SourceCodePro-Regular.woff2',
  './vendor/monaco/vs/base/worker/workerMain.js',
  './icons/favicon-32.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/logo-mark.png',
  './icons/logo-mark@2x.png',
  './icons/logo-dark.png',
  './icons/logo-dark@2x.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => null)))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (k.startsWith('webneo-shell-') || k.startsWith('webneo-runtime-'))).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) {
      // stale-while-revalidate: refresh in background
      event.waitUntil(fetch(req).then((res) => { if (res && res.ok) cache.put(req, res.clone()); }).catch(() => null));
      return cached;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => null);
      return res;
    } catch (err) {
      if (req.mode === 'navigate') {
        const fallback = await cache.match('./index.html');
        if (fallback) return fallback;
      }
      throw err;
    }
  })());
});
