/*
 * Exeller Computer service worker.
 *
 * This is what turns the site into something installable on a phone. It is also the
 * single most dangerous file in the project, because a service worker that caches the
 * wrong thing will serve a customer yesterday's prices and show the workshop a stock
 * count that no longer exists — and it will keep doing it after the code is fixed.
 *
 * So the rules here are deliberately narrow:
 *
 *   1. GET requests only. Next.js server actions are POSTs to the current path;
 *      touching those would break every form in the console.
 *   2. /admin and /api are never cached, ever. A stale part count leads to promising
 *      a customer a screen that is already in someone else's laptop.
 *   3. Only content-hashed build assets are cache-first. Their URL changes when their
 *      content changes, so they cannot go stale by definition.
 *   4. Everything else is network-first. Cached HTML is a fallback for being offline,
 *      not a performance trick.
 */

const VERSION = 'v1';
const SHELL_CACHE = `exeller-shell-${VERSION}`;
const PAGE_CACHE = `exeller-pages-${VERSION}`;
const OFFLINE_URL = '/offline';

/* Nothing under these paths may ever be served from cache. */
const NEVER_CACHE = ['/admin', '/api', '/login'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Only the offline page is pre-cached. Pre-caching marketing pages would mean
      // shipping prices that are already out of date at install time.
      await cache.add(new Request(OFFLINE_URL, { cache: 'reload' })).catch(() => {});
      // Activate immediately: a shop that has just been given a fix should not have
      // to close every tab to receive it.
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('exeller-') && key !== SHELL_CACHE && key !== PAGE_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function isNeverCached(url) {
  return NEVER_CACHE.some((prefix) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
}

/* Content-hashed build output. Safe to serve from cache indefinitely. */
function isImmutableAsset(url) {
  return url.pathname.startsWith('/_next/static/');
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Rule 1: never interfere with anything that changes server state.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Third-party requests are none of our business.
  if (url.origin !== self.location.origin) return;

  // Rule 2: the console and the API always go to the network, or fail honestly.
  if (isNeverCached(url)) return;

  // Rule 3.
  if (isImmutableAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      })()
    );
    return;
  }

  // Rule 4: network-first for pages, with the cache as a safety net.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(PAGE_CACHE);
            cache.put(request, response.clone());
          }
          return response;
        } catch {
          const cache = await caches.open(PAGE_CACHE);
          const hit = await cache.match(request);
          if (hit) return hit;
          const shell = await caches.open(SHELL_CACHE);
          const offline = await shell.match(OFFLINE_URL);
          // A blank error page would look like the business had shut down.
          return offline ?? new Response('You are offline.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        }
      })()
    );
  }
});

/*
 * Push notifications.
 *
 * Wired but dormant: sending requires a VAPID key pair the owner has not generated
 * yet. The handler ships now so that the day the keys are added, every already
 * installed device works without being touched.
 */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: 'Exeller Computer', body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || 'Exeller Computer';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: payload.body || '',
      // Falls back to the app icon so a notification is never anonymous.
      icon: payload.icon || '/icon.svg',
      badge: '/icon-maskable.svg',
      data: { href: payload.href || '/admin/notifications' },
      // Collapses repeats of the same event into one line rather than stacking them.
      tag: payload.tag || undefined,
      renotify: Boolean(payload.tag),
      requireInteraction: payload.severity === 'urgent',
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const href = (event.notification.data && event.notification.data.href) || '/admin/notifications';

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Reuse an open window rather than piling up tabs on the owner's phone.
      for (const client of all) {
        if ('focus' in client) {
          await client.focus();
          if ('navigate' in client) await client.navigate(href).catch(() => {});
          return;
        }
      }
      await self.clients.openWindow(href);
    })()
  );
});
