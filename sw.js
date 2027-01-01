// Zwischengespeichert werden nur die App-Dateien. Die Buchungen liegen im localStorage und sind davon unberührt.
const PREFIX = "haushaltsbuch-";
const CACHE = PREFIX + "v12.3";
const DATEIEN = ["./", "google.js", "vorlage.json", "datenschutz.html", "manifest.webmanifest", "icons/app-192.png", "icons/app-512.png", "icons/app-maskable-512.png", "icons/app-apple-180.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(DATEIEN.map(d => new Request(d, {cache: "reload"})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(namen => Promise.all(namen.filter(n => n.startsWith(PREFIX) && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// Erst Netz, damit neue Versionen sofort ankommen; ohne (oder bei sehr langsamem) Netz aus dem Speicher.
async function laden(req) {
  const cache = await caches.open(CACHE);
  const pfad = new URL(req.url).pathname;
  const schluessel = pfad.endsWith("/") || pfad.endsWith("/index.html") ? "./" : req;
  // "no-cache": beim Server nachfragen, sonst liefert der Browser-Speicher bis zu 10 Minuten lang die alte Version
  const netz = fetch(req, {cache: "no-cache"}).then(async antwort => {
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
  if (e.request.url.endsWith(".pdf")) return; // die Anleitung lädt der Browser selbst, stückweise und ohne Zwischenspeicher
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(laden(e.request));
});
