/* Service Worker de Divi
 * - Cachea el "app shell" para que abra offline y sea instalable.
 * - Los datos (history.json) van "network-first" para mostrar siempre lo mas fresco.
 */
// Al publicar: subir este número y el ?v= de app.js, dias.js, compra.js y styles.css (aquí y en index.html)
// y el de camara.js (en app.js).
const CACHE = "divi-v63";
// El lector de la cámara (4 MB) va aparte para no descargarlo otra vez en cada versión.
// Subir este número solo si cambia algo en vendor/ocr/.
const CACHE_LECTOR = "divi-lector-1";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=63",
  "./dias.js?v=63",
  "./compra.js?v=63",
  "./app.js?v=63",
  "./vendor/chart.umd.min.js",
  "./vendor/fuentes/ibm-plex-sans.woff2",
  "./manifest.webmanifest",
  "./monedas/bs-a.webp?v=1",
  "./monedas/bs-b.webp?v=1",
  "./monedas/usd-a.webp?v=1",
  "./monedas/usd-b.webp?v=1",
  "./icons/icon-192.png?v=3",
  "./icons/icon-512.png?v=3",
  "./icons/icon-180.png?v=3",
  "./icons/icon-32.png?v=3",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE && k !== CACHE_LECTOR).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === location.origin && url.pathname.includes("/vendor/ocr/")) {
    e.respondWith(caches.open(CACHE_LECTOR).then(async (c) => {
      const guardado = await c.match(req);
      if (guardado) return guardado;
      const res = await fetch(req);
      if (res.ok) await c.put(req, res.clone()).catch(() => {});   // sin espacio: funciona igual, sin guardar
      return res;
    }));
    return;
  }

  // Datos Y la app misma (html/js/css): RED PRIMERO, cache de respaldo.
  // Así, estando en línea, siempre recibes la última versión al recargar.
  const fresco =
    req.mode === "navigate" ||
    url.pathname.endsWith(".json") ||
    url.pathname.endsWith(".html") ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".webmanifest") ||
    url.pathname === "/" || url.pathname.endsWith("/");
  if (fresco) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Resto (íconos, imágenes): cache primero, red de respaldo.
  e.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      if (res.ok && url.origin === location.origin) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    }).catch(() => cached))
  );
});
