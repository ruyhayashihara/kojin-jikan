// Service Worker for マイ個人 (lightweight, auth & API safe)
const CACHE_NAME = 'mykojin-shell-v3-1';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './logo.png',
];

const BYPASS_HOSTS = [
  'supabase.co',
  'supabase.in',
  'generativelanguage.googleapis.com',
];

const BYPASS_PATH_PREFIXES = [
  '/rest/',
  '/auth/',
  '/storage/',
  '/functions/',
  '/realtime/',
  '/api/',
];

const STATIC_EXT_RE = /\.(?:js|mjs|css|png|jpe?g|webp|svg|ico|woff2?|ttf|webmanifest)$/i;

function shouldBypass(request, url) {
  if (request.method !== 'GET') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (request.headers.has('authorization')) return true;

  const host = url.hostname.toLowerCase();
  if (BYPASS_HOSTS.some((suffix) => host === suffix || host.endsWith('.' + suffix))) {
    return true;
  }

  // Never cache cross-origin responses (auth, AI APIs, CDNs)
  if (url.origin !== self.location.origin) return true;

  const path = url.pathname;
  if (BYPASS_PATH_PREFIXES.some((prefix) => path.includes(prefix))) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        SHELL_ASSETS.map((asset) => cache.add(asset).catch(() => {}))
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (shouldBypass(request, url)) return;

  const accept = request.headers.get('accept') || '';
  const isNavigation = request.mode === 'navigate' || accept.includes('text/html');

  if (isNavigation) {
    // Network-first for HTML / navigation so deployments are always fresh
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => cached || caches.match('./index.html') || caches.match('./'))
        )
    );
    return;
  }

  if (STATIC_EXT_RE.test(url.pathname)) {
    // Cache-first for static same-origin shell assets
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        });
      })
    );
  }
});
