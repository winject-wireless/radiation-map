// Radiation Map service worker: makes the app installable and lets it start
// without a network. Pages of this app and the pinned MapLibre files from unpkg
// are fetched from the network first (so a new version shows at once) and
// kept for when the network is gone. Map, terrain, canopy and building tiles
// are never stored here.
const CACHE = "radiation-map-shell-v1";
const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./manifest.webmanifest",
  "./radiation-map-icon.svg",
  "./radiation-map-logo.svg",
  "./icons/icon-any-192.png",
];
const ORIGINS = [self.location.origin, "https://unpkg.com"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || !ORIGINS.includes(url.origin)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE).then((c) => c.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request, { ignoreSearch: false })
          .then((hit) => hit || (request.mode === "navigate" ? caches.match("./index.html") : Response.error())),
      ),
  );
});
