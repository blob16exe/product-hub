/* Blob hub service worker — app shell offline, nothing else.
 *
 * What it does: after the first visit, the hub's pages, styles, scripts
 * and images keep working offline, and the hub can be installed as an
 * app (see /manifest.webmanifest). It caches the APP SHELL only.
 *
 * What it deliberately does NOT cache:
 *  - /assets/models/* — the AI model files. SnipGIF already caches the
 *    assembled models itself in the Cache API ("blob-models-v1"); copying
 *    ~200 MB of model chunks into the shell cache would evict the shell.
 *    Model chunk requests pass straight through to the network.
 *  - Anything cross-origin (jsDelivr, fonts, analytics) — network only.
 *  - Anything that is not a GET.
 *  - Any user file or form data — the hub has no accounts and collects
 *    nothing, and this worker does not change that.
 *
 * Bump CACHE below (blob-shell-v2, v3, ...) whenever a precached shell
 * file changes; the activate handler deletes every older shell cache.
 */
var CACHE = "blob-shell-v1";
var PRECACHE = [
  "/",
  "/assets/css/v3.css",
  "/assets/js/main.js",
  "/assets/js/frame.js"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(PRECACHE); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // third-party: network only
  if (url.pathname.indexOf("/assets/models/") === 0) return; // model chunks: app cache handles them

  if (req.mode === "navigate") {
    // Pages: network first (fresh content), cache fallback, then home.
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) { return hit || caches.match("/"); });
      })
    );
    return;
  }

  // Shell assets (CSS/JS/images): stale-while-revalidate — serve the
  // cached copy instantly, refresh it in the background for next time.
  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
