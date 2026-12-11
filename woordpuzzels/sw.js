/* DRE@M Woordpuzzels service worker — app shell + assets offline */
const CACHE_VERSION = "woordpuzzels-v1-2026041";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./game.js",
  "./multiplayer.js",
  "./pwa.js",
  "./player-auth.js",
  "./manifest.webmanifest",
  "./version.json",
  "./words/nl-words.js",
  "./words/nl-5.js",
  "./dream-solutions-logo.png",
  "./assets/dream-solutions-logo.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

function isVersionJson(url) {
  return url.pathname.endsWith("/version.json");
}

function isShellScriptOrPage(url) {
  const p = url.pathname;
  return (
    p.endsWith("/") ||
    p.endsWith("/index.html") ||
    p.endsWith("/pwa.js") ||
    p.endsWith("/game.js") ||
    p.endsWith("/multiplayer.js") ||
    p.endsWith("/sw.js") ||
    p.endsWith("/styles.css") ||
    p.endsWith("/nl-5.js") ||
    p.endsWith("/nl-words.js")
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isVersionJson(url)) {
    event.respondWith(
      fetch(req, { cache: "no-store" }).catch(() =>
        new Response(JSON.stringify({ version: "0" }), {
          headers: { "Content-Type": "application/json" },
        })
      )
    );
    return;
  }

  if (isShellScriptOrPage(url)) {
    event.respondWith(
      fetch(req, { cache: "no-store" })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});
