const CACHE_VERSION = "horoof-v13";
const OFFLINE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./fonts.css",
  "./fonts/cairo-medium.ttf",
  "./fonts/cairo-bold.ttf",
  "./fonts/cairo-black.ttf",
  "./corner_logo.png",
  "./logo_display.png",
  "./icon-192.png",
  "./icon-512.png",
  "./validate.js",
  "./web-firebase.js",
  "./qr.js",
  "./presenter-buzzer.js",
  "./bank-01.js",
  "./bank-02.js",
  "./bank-03.js",
  "./bank-04.js",
  "./bank-05.js",
  "./bank-06.js",
  "./bank-07.js",
  "./bank-08.js",
  "./bank-09.js",
  "./bank-10.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) => cache.addAll(OFFLINE_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      });
    })
  );
});
