// Zwischengespeichert werden nur die App-Dateien. Die Buchungen liegen im localStorage und sind davon unberührt.
const PREFIX = "haushaltsbuch-";
const CACHE = PREFIX + "v1";
const DATEIEN = ["./", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(namen => Promise.all(namen.filter(n => n.startsWith(PREFIX) && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// Erst Netz, damit neue Versionen sofort ankommen; ohne (oder bei sehr langsamem) Netz aus dem Speicher.
async function laden(req) {
  const cache = await caches.open(CACHE);
  const schluessel = req.mode === "navigate" ? "./" : req;
  const netz = fetch(req).then(async antwort => {
    if (antwort.ok) await cache.put(schluessel, antwort.clone());
    return antwort;
  });
  netz.catch(() => {});
  const zeitlimit = new Promise((_, nein) => setTimeout(() => nein(new Error("Zeitlimit")), 3000));
  try {
    return await Promise.race([netz, zeitlimit]);
  } catch {
    return (await cache.match(schluessel)) || netz;
  }
}

self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(laden(e.request));
});
