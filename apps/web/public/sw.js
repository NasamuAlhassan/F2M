// F2M's app shell, so the app still opens on a weak signal or none.
// Only the app's own files are kept here. API answers never are.
const CACHE = 'f2m-shell-v1';
const MAX_FILES = 150;
const SHELL_FILE = /^\/(assets|fonts|images)\/|^\/(favicon\.svg|icon-\d+\.png|apple-touch-icon\.png|manifest\.webmanifest)$/;
const NOT_THE_APP = /^\/(api|ussd|voice|photos|tts|recordings)(\/|$)|\.[a-z0-9]+$/i;
const PAGE_WAIT_MS = 4000;
// These are fixed files: a server's "Vary: Origin" must not hide the kept copy from the app's own scripts.
const SAME_FILE = { ignoreVary: true };

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add('/'))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

const isHtml = (response) => (response.headers.get('content-type') || '').includes('text/html');

async function keep(request, response) {
  // A file that has gone after a new release comes back as the app's own page: never store that as the file.
  if (!response.ok || isHtml(response)) return;
  const cache = await caches.open(CACHE);
  await cache.put(request, response);
  const files = (await cache.keys()).filter((r) => new URL(r.url).pathname !== '/');
  await Promise.all(files.slice(0, Math.max(0, files.length - MAX_FILES)).map((r) => cache.delete(r)));
}

// The page lists what it already loaded before this worker was in charge.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'keep') return;
  event.waitUntil(
    (async () => {
      for (const href of event.data.urls) {
        const url = new URL(href);
        if (url.origin !== self.location.origin || !SHELL_FILE.test(url.pathname)) continue;
        if (await caches.match(href, SAME_FILE)) continue;
        await keep(href, await fetch(href)).catch(() => undefined);
      }
    })(),
  );
});

/** The newest page when the network answers in time, otherwise the one kept. */
async function page(request) {
  const fresh = fetch(request).then(async (response) => {
    if (response.ok && isHtml(response)) await (await caches.open(CACHE)).put('/', response.clone());
    return response;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, PAGE_WAIT_MS));
  const first = await Promise.race([fresh.catch(() => undefined), slow]);
  return first || (await caches.match('/', SAME_FILE)) || fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!NOT_THE_APP.test(url.pathname)) event.respondWith(page(request));
    return;
  }
  if (!SHELL_FILE.test(url.pathname)) return;

  event.respondWith(
    caches.match(request, SAME_FILE).then((kept) => {
      // /assets/ names change with their content; other files are refreshed behind the kept copy.
      if (kept && url.pathname.startsWith('/assets/')) return kept;
      const fresh = fetch(request).then((response) => {
        event.waitUntil(keep(request, response.clone()));
        return response;
      });
      if (!kept) return fresh;
      event.waitUntil(fresh.catch(() => undefined));
      return kept;
    }),
  );
});
