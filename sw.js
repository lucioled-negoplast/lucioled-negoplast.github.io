/* Négoplast International · Configurateur de piquets — fonctionnement hors ligne
   - garde l'application en mémoire sur la tablette (elle s'ouvre sans réseau) ;
   - envoie les commandes en attente dès que le réseau revient (Android : même appli fermée). */
const VERSION = "np-20261203-1558-5ecd18";
const FONTS = "np-fonts-1";
const CORE = ["./index.html", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(CORE.map(u => new Request(u, { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith("np-") && k !== VERSION && k !== FONTS).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => { if (event.data === "skipWaiting") self.skipWaiting(); });

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (req.mode === "navigate") {
      event.respondWith(caches.match("./index.html").then(hit => hit || fetch(req)));
      return;
    }
    event.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
    return;
  }
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(caches.open(FONTS).then(async cache => {
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === "opaque") cache.put(req, res.clone());
        return res;
      } catch (e) { return Response.error(); }
    }));
  }
});

/* ----- Envoi des commandes en attente (Background Sync, Android/Chrome) ----- */
self.addEventListener("sync", event => { if (event.tag === "np-outbox") event.waitUntil(flushOutbox()); });

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("negoplast-outbox", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("orders", { keyPath: "id" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
function allItems(db) {
  return new Promise((resolve, reject) => {
    const q = db.transaction("orders").objectStore("orders").getAll();
    q.onsuccess = () => resolve(q.result || []);
    q.onerror = () => reject(q.error);
  });
}
function removeItem(db, id) {
  return new Promise((resolve, reject) => {
    const t = db.transaction("orders", "readwrite");
    t.objectStore("orders").delete(id);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
async function flushOutbox() {
  const db = await openDb();
  const items = await allItems(db);
  let sent = 0;
  for (const it of items) {
    if (!it.url) continue;
    // Une erreur réseau fait échouer la synchro : le navigateur réessaiera plus tard.
    const res = await fetch(it.url, { method: "POST", body: JSON.stringify(it.payload), redirect: "follow" });
    let data = null;
    try { data = await res.json(); } catch (e) {}
    if (data && data.ok === true) { await removeItem(db, it.id); sent++; }
  }
  if (sent) {
    const clients = await self.clients.matchAll({ includeUncontrolled: true });
    clients.forEach(c => c.postMessage({ type: "outbox-sent", sent }));
  }
}
