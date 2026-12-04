// NULL service worker: caches the app shell so the UI opens offline.
// API responses are never cached — they can contain private data.
const CACHE = "null-shell-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/index.html", "/icon.svg", "/manifest.webmanifest"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/assets/")) {
    // Hashed, immutable build output: cache first.
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    })));
    return;
  }
  // Navigation and other files: network first, fall back to the cached shell.
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && e.request.mode === "navigate") caches.open(CACHE).then((c) => c.put("/index.html", res.clone()));
    return res;
  }).catch(() => caches.match(e.request).then((hit) => hit || caches.match("/index.html"))));
});
