// Service worker: keeps the whole app available offline.
//
// On install it caches the app shell and the encrypted data bundle (form
// templates, site list, fines list and block maps; see tools/lock_assets.py). Requests
// are then served from the cache first. Each time the app is opened with a
// connection, a fresh copy of the whole app shell is fetched in the
// background and swapped in only once every file has arrived, so a launch
// never mixes files from two versions (e.g. a new bundle with old code).
// The version lives in src/version.js (also shown on the page); bumping it
// forces every device to re-download everything.
importScripts("src/version.js");
const CACHE = `security-tool-${APP_VERSION}`;

const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "src/app.js",
  "src/version.js",
  "src/common.js",
  "src/packet.js",
  "src/citation.js",
  "src/shift-report.js",
  "src/incident.js",
  "src/vault.js",
  "src/fill-citation.js",
  "src/fill-shift-report.js",
  "src/fill-incident.js",
  "src/style.css",
  "vendor/pdf-lib.min.js",
  "assets/locked/bundle.bin",
  "assets/images/logo-circle.png",
  "assets/icons/icon-192.png",
  "assets/icons/icon-512.png",
  "assets/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // cache: "reload" bypasses the HTTP cache so a new version is really new
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("security-tool-") && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

const SHELL_URLS = new Set(SHELL.map((u) => new URL(u, self.location).href));
const withoutSearch = (url) => url.split(/[?#]/)[0];

// Fetches every shell file; only when all of them have arrived are they put
// in the cache together. Offline or mid-deploy, the current copy is kept.
let updating = null;
function updateShell() {
  updating ||= (async () => {
    try {
      const fresh = await Promise.all(SHELL.map(async (u) => {
        const req = new Request(u, { cache: "no-cache" }); // revalidate, so unchanged files are cheap
        const res = await fetch(req);
        if (!res.ok) throw new Error(`${u}: ${res.status}`);
        return [req, res];
      }));
      const cache = await caches.open(CACHE);
      await Promise.all(fresh.map(([req, res]) => cache.put(req, res)));
    } catch { /* keep the current version */ }
    finally { updating = null; }
  })();
  return updating;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === "navigate") event.waitUntil(updateShell());

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    const shell = SHELL_URLS.has(withoutSearch(req.url));
    // Shell files are only replaced all at once, by updateShell(); anything
    // else (e.g. extra icons) is refreshed on its own.
    const refresh = () => fetch(req)
      .then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      })
      .catch(() => null);
    if (cached) {
      if (!shell) event.waitUntil(refresh());
      return cached;
    }
    const res = await refresh();
    if (res) return res;
    // Offline and not cached: fall back to the app for page navigations.
    if (req.mode === "navigate") return (await cache.match("index.html")) || Response.error();
    return Response.error();
  })());
});
