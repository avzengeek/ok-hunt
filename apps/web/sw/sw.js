// The service worker: a small script the browser runs in the background,
// between the app and the network. It's what lets the app OPEN with no
// signal (the app's own files are saved on the phone) and lets the map show
// tiles you downloaded for offline use.
//
// The build (vite.config.ts) fills in the list of every file of this build
// and a version stamp below. Because the file changes with every build, phones notice
// a new version, install it in the background, and use it on the next open.
//
// Caches (the browser's Cache Storage, one per kind of file):
//   okhunt-shell-<version>  the app itself; replaced on each update
//   okhunt-tiles-offline    tiles from "Download for offline" (kept until removed)
//   okhunt-tiles-recent     tiles you've looked at lately (oldest trimmed)
//   okhunt-photos           photos you've opened (oldest trimmed)
//
// Never cached: property lines (OKMAPS allows view-only use, no storing) and
// OpenTopoMap (its policy asks apps not to store tiles in bulk).

const ASSETS = __ASSETS__;
const VERSION = '__VERSION__';
const SHELL = `okhunt-shell-${VERSION}`;
const TILES_OFFLINE = 'okhunt-tiles-offline';
const TILES_RECENT = 'okhunt-tiles-recent';
const PHOTOS = 'okhunt-photos';
const MAX_RECENT_TILES = 3000;
const MAX_PHOTOS = 400;

// Tile sources whose terms allow keeping copies (see docs/data-sources.md).
const CACHEABLE_TILES = /^\/api\/tiles\/(usgs-imagery|usgs-topo|plss)\//;
const PHOTO_FILE = /^\/api\/photos\/[0-9a-f-]+\/file$/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(['/', ...ASSETS]);
      // Take over as soon as installed; the new files are used on next open.
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Delete the previous version's app files.
      for (const name of await caches.keys()) {
        if (name.startsWith('okhunt-shell-') && name !== SHELL) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return; // saves go straight to the network
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') return event.respondWith(page(req));
  if (url.pathname.startsWith('/assets/')) return event.respondWith(cacheFirst(req, SHELL));
  if (CACHEABLE_TILES.test(url.pathname)) return event.respondWith(tile(req));
  if (PHOTO_FILE.test(url.pathname)) return event.respondWith(cacheFirst(req, PHOTOS, MAX_PHOTOS));
  // Everything else (the API) goes to the network as normal.
});

/**
 * Opening the app: try the network (so a new version shows up), but don't
 * wait more than 5 seconds on one bar of signal; fall back to the saved copy.
 */
async function page(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await timeout(fetch(req), 5000);
    if (res.ok) await cache.put('/', res.clone());
    return res;
  } catch {
    return (await cache.match('/')) ?? new Response('Offline, and the app is not saved on this phone yet.', { status: 503 });
  }
}

/** Saved copy if there is one, else download it and save it. */
async function cacheFirst(req, cacheName, max) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    if (max) await trim(cache, max);
  }
  return res;
}

/** Map tiles: downloaded-for-offline first, then recently viewed, then network. */
async function tile(req) {
  // "Download for offline" saves tiles itself; just fetch.
  if (req.headers.get('X-OkHunt-Download')) return fetch(req);
  const hit = (await (await caches.open(TILES_OFFLINE)).match(req)) ?? (await (await caches.open(TILES_RECENT)).match(req));
  if (hit) return hit;
  try {
    return await cacheFirst(req, TILES_RECENT, MAX_RECENT_TILES);
  } catch {
    // No signal and not saved: an empty answer, so the map just shows a gap.
    return new Response(null, { status: 504 });
  }
}

// Trimming checks the cache size every 50 saves (counting is slow).
let saves = 0;
async function trim(cache, max) {
  if (++saves % 50) return;
  const keys = await cache.keys(); // oldest first
  for (const key of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(key);
}

function timeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// ---- Phone alerts (Web Push) ----
// The server's message arrives here even when the app is closed. We promised
// the browser (userVisibleOnly) to always show it as a notification.
self.addEventListener('push', (event) => {
  let msg = { title: 'OK Hunt', body: '', url: '/' };
  try {
    msg = { ...msg, ...event.data.json() };
  } catch {
    // Not JSON: show it as plain text.
    if (event.data) msg.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag, // same tag replaces an older notification instead of stacking
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: msg.url },
    }),
  );
});

// Tapping the notification: bring the app forward (or open it) at the
// message's page, e.g. the duck forecast.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url ?? '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if ('focus' in client) {
          await client.navigate(url).catch(() => {});
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
