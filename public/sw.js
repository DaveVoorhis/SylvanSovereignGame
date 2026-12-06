const CACHE_PREFIX = 'sylvan-sovereign-';
const CACHE_VERSION = '__SW_CACHE_VERSION__';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
const NAVIGATION_TIMEOUT_MS = 1200;

const PRECACHE_URLS = [
  './',
  './index.html',
  './manifest.json',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

/**
 * @typedef {Object} SwRegistration
 * @property {string} scope
 * @property {unknown} active
 */

/**
 * @typedef {Object} SwClients
 * @property {() => Promise<void>} claim
 */

/**
 * @typedef {Object} SwScope
 * @property {{ origin: string }} location
 * @property {SwRegistration} registration
 * @property {SwClients} clients
 * @property {() => Promise<void>} skipWaiting
 * @property {(type: string, listener: (ev: any) => void) => void} addEventListener
 */

/**
 * @typedef {Object} SwExtendableEvent
 * @property {(promise: Promise<unknown>) => void} waitUntil
 */

/**
 * @typedef {Object} SwMessageEvent
 * @property {{ type?: string } | null} data
 */

/**
 * @typedef {Object} SwFetchEvent
 * @property {Request} request
 * @property {(response: Promise<Response> | Response) => void} respondWith
 * @property {(promise: Promise<unknown>) => void} [waitUntil]
 */

/** @type {SwScope} */
const sw = /** @type {any} */ (self);

/**
 * @param {string} pathname
 * @returns {boolean}
 */
function isDevAssetPath(pathname) {
  return (
    pathname.includes('/@vite/') ||
    pathname.includes('/@fs/') ||
    pathname.includes('/src/') ||
    pathname.includes('/node_modules/')
  );
}

/**
 * @param {Response} response
 * @returns {Promise<Response>}
 */
async function toCleanCacheResponse(response) {
  if (!response.redirected) return response;
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * @param {Cache} cache
 * @param {Request} request
 * @returns {Promise<Response | undefined>}
 */
async function matchCachedShell(cache, request) {
  return (
    (await cache.match('./index.html')) ||
    (await cache.match('./')) ||
    (await cache.match(request, { ignoreSearch: true }))
  );
}

sw.addEventListener('install', (/** @type {SwExtendableEvent} */ event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          const response = await fetch(new Request(url, { cache: 'reload' }));
          if (!response.ok) {
            throw new Error(`Precache failed for ${url}: ${response.status}`);
          }
          await cache.put(url, await toCleanCacheResponse(response));
        }),
      );
      if (!sw.registration.active) {
        await sw.skipWaiting();
      }
    })(),
  );
});

sw.addEventListener('activate', (/** @type {SwExtendableEvent} */ event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('message', (/** @type {SwMessageEvent} */ event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    void sw.skipWaiting();
  }
});

sw.addEventListener('fetch', (/** @type {SwFetchEvent} */ event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (isDevAssetPath(url.pathname)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await matchCachedShell(cache, request);

        const networkPromise = (async () => {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok && !networkResponse.redirected) {
            const scopePath = new URL('./', sw.registration.scope).pathname;
            if (url.pathname === scopePath || url.pathname === `${scopePath}index.html`) {
              await cache.put('./index.html', networkResponse.clone());
              await cache.put('./', networkResponse.clone());
            }
          }
          return networkResponse;
        })();

        if (!cached) {
          return networkPromise;
        }

        if (typeof event.waitUntil === 'function') {
          event.waitUntil(networkPromise.catch(() => {}));
        }

        let timeoutId = null;
        const timeoutPromise = new Promise((resolve) => {
          timeoutId = setTimeout(() => resolve(null), NAVIGATION_TIMEOUT_MS);
        });

        try {
          const response = await Promise.race([
            networkPromise.catch(() => null),
            timeoutPromise,
          ]);
          if (response && (response.ok || response.status < 500)) {
            return response;
          }
          return cached;
        } finally {
          if (timeoutId !== null) {
            clearTimeout(timeoutId);
          }
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      const networkResponse = await fetch(request);
      if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
        await cache.put(request, await toCleanCacheResponse(networkResponse.clone()));
      }
      return networkResponse;
    })(),
  );
});
