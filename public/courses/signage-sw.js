// Keeps a copy of the course signage page, so a kiosk that starts with no
// network still opens it (the user's ask, 2026-12-14: a Pi powered on during
// a Wi-Fi drop used to sit on the browser's "can't reach this page", which
// nothing undoes). Registered by signage.html with its scope narrowed to
// that page, so the course list beside it is untouched.
//
// The page and its own files: the network first, so a change still arrives
// at the next load, and the last copy when the network can't be reached.
// Course photos: the same, kept apart and trimmed. The course list itself
// isn't cached here - the page keeps the last one (localStorage).
const PAGE = "signage-page-v1", PHOTOS = "signage-photos-v1", MAX_PHOTOS = 40;

self.addEventListener("install", e => {
  // Save the page and what it needs straight away, rather than on its next load.
  e.waitUntil(caches.open(PAGE).then(c => c.addAll([
    "signage.html", "sail-diamond-white.png",
    "../../js/config.js", "../../js/vendor/qrcode-generator.min.js",
    "../../assets/sail-centre-logo.png", "../../assets/favicon-32.png",
  ]).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("signage-") && k !== PAGE && k !== PHOTOS).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    // version.json is the nightly "is the site there?" check: never answer it from here.
    if (url.pathname.endsWith("/version.json")) return;
    e.respondWith(fresh(req, PAGE, true));
  } else if (req.destination === "image") {
    e.respondWith(fresh(req, PHOTOS, false));
  }
  // Anything else (the course list from the server) goes straight to the network.
});

async function fresh(req, name, ignoreSearch) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(req);
    // A good answer, or a photo's opaque one (status 0), replaces the copy.
    if (res.ok || res.type === "opaque") {
      // The page is kept without its ?still / ?debug, so any address of it can open offline.
      const key = ignoreSearch ? stripSearch(req.url) : req;
      await cache.put(key, res.clone());
      if (name === PHOTOS) trim(cache);
    }
    return res;
  } catch (err) {
    const hit = await cache.match(ignoreSearch ? stripSearch(req.url) : req);
    if (hit) return hit;
    throw err;
  }
}

const stripSearch = u => { const x = new URL(u); x.search = ""; x.hash = ""; return x.href; };

async function trim(cache) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_PHOTOS))) await cache.delete(k);
}
