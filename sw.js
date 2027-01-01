/* Personal CRM App Shell Service Worker — static assets only, never API data */
const CACHE_NAME = "personal-crm-shell-v11";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./ui.css",
  "./config.js",
  "./api.js",
  "./import-parse.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Network-first shell files: always try the network so iOS Home Screen PWAs pick up new builds;
// fall back to the cached copy (ignoring ?v= query strings) only when offline.
function isNetworkFirst(req, url) {
  if (req.mode === "navigate") return true;
  const p = url.pathname;
  return (
    p.endsWith("/") ||
    p.endsWith("/index.html") ||
    p.endsWith("/app.js") ||
    p.endsWith("/ui.css") ||
    p.endsWith("/config.js") ||
    p.endsWith("/api.js") ||
    p.endsWith("/import-parse.js")
  );
}

async function offlineFallback(req) {
  const cache = await caches.open(CACHE_NAME);
  let hit = await cache.match(req, { ignoreSearch: true });
  if (!hit) hit = await caches.match(req, { ignoreSearch: true });
  if (!hit && req.mode === "navigate") {
    hit = (await cache.match("./index.html")) || (await cache.match("./"));
  }
  return hit || Response.error();
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Never intercept cross-origin requests (Google Apps Script API, Google Identity Services)
  if (url.origin !== self.location.origin) return;

  if (isNetworkFirst(req, url)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => offlineFallback(req))
    );
    return;
  }

  // Stale-while-revalidate for other static shell assets (icons, manifest)
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
