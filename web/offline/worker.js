"use strict";
const cacheName = "reader-rs-offline-shell-0.255.102";
const assets = [
  "/offline/",
  "/offline/style.css",
  "/offline/appearance.js",
  "/offline/appearance.css",
  "/offline/group-cache.js",
  "/offline/membership.js",
  "/offline/visibility.js",
  "/offline/downloads.js",
  "/offline/downloads.css",
  "/offline/book-picker.js",
  "/offline/book-picker.css",
  "/offline/navigator.css",
  "/offline/reading-presets.js",
  "/offline/text-flow.js",
  "/offline/navigator.js",
  "/offline/excerpt.js",
  "/offline/text-tools.js",
  "/offline/text-tools.css",
  "/offline/reading-gestures.js",
  "/offline/edition.css",
  "/offline/bookmarks.js",
  "/offline/reviews.js",
  "/offline/note-list.js",
  "/offline/note-export.js",
  "/offline/title-picker.js",
  "/offline/local-restore.js",
  "/offline/local-notebook.js",
  "/offline/notebook.css",
  "/offline/mark-control.js",
  "/offline/store.js",
  "/offline/book-transfer.js",
  "/offline/series-queue.js",
  "/offline/series-previews.js",
  "/offline/bookplate.js",
  "/offline/bookplate.css",
  "/offline/series-jackets.js",
  "/offline/issue-batch.js",
  "/offline/series.js",
  "/offline/media-store.js",
  "/offline/media-sets.js",
  "/offline/list-order.css",
  "/offline/list-order.js",
  "/offline/list-edits.js",
  "/offline/list-management.js",
  "/offline/reading-run.js",
  "/offline/playlist.js",
  "/offline/download-budget.js",
  "/offline/group-downloads.js",
  "/offline/music-queue.js",
  "/offline/film-picker.js",
  "/offline/film-picker.css",
  "/offline/media.js",
  "/offline/cinema.css",
  "/offline/listening.css",
  "/offline/cinema.js",
  "/offline/media-time.js",
  "/offline/audio-guide.js",
  "/offline/device-session.js",
  "/offline/activity-meter.js",
  "/offline/text-projection.js",
  "/offline/chapter-location.js",
  "/offline/text-finder.js",
  "/offline/download-search.js",
  "/offline/pdf-assets.json",
  "/offline/pdf.js",
  "/offline/comic.js",
  "/offline/comic-strip.js",
  "/offline/comic.css",
  "/offline/pdf-layout.js",
  "/offline/pdf-figures.js",
  "/offline/pdf-reader.js",
  "/offline/pdf-reader.css",
  "/offline/edition-layout.js",
  "/offline/edition-text.js",
  "/offline/edition.js",
  "/offline/publication.js",
  "/offline/sync.js",
  "/offline/reader.js",
  "/offline/narration.js",
  "/offline/sha256.js",
];
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await cache.addAll(
        assets.map((path) => new Request(path, { cache: "reload" })),
      );
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("reader-rs-offline-shell-") && key !== cacheName)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const req = event.request,
    url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/pdfjs/6.5.438/")) {
    event.respondWith(
      caches
        .open("reader-rs-pdfjs-6.5.438")
        .then(async (cache) => (await cache.match(req)) || fetch(req)),
    );
  } else if (assets.includes(url.pathname)) {
    event.respondWith(
      (async () =>
        (await (await caches.open(cacheName)).match(url.pathname)) ||
        fetch(req))(),
    );
  } else if (req.mode === "navigate" && url.pathname === "/") {
    event.respondWith(
      (async () => {
        const ctrl = new AbortController(),
          timer = setTimeout(() => ctrl.abort(), 5000);
        try {
          const response = await fetch(req, { signal: ctrl.signal });
          if (![502, 503, 504].includes(response.status)) return response;
        } catch {
        } finally {
          clearTimeout(timer);
        }
        return Response.redirect(new URL("/offline/", self.location.origin));
      })(),
    );
  }
});
