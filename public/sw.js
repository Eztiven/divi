/* Service Worker de Divi
 * - La app se abre desde lo guardado en el teléfono: sin pantalla negra esperando a internet.
 * - Los datos (history.json) van a la red primero; la última copia queda guardada.
 */
// Al publicar: subir este número y el ?v= de app.js, dias.js, compra.js y styles.css (aquí y en index.html)
// y el de camara.js (en app.js).
const CACHE = "divi-v73";
// El lector de la cámara (4 MB) va aparte para no descargarlo otra vez en cada versión.
// Subir este número solo si cambia algo en vendor/ocr/.
const CACHE_LECTOR = "divi-lector-1";
// Las últimas tasas: aparte, para que una versión nueva no las borre.
const CACHE_DATOS = "divi-datos-1";
const SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=73",
  "./dias.js?v=73",
  "./compra.js?v=73",
  "./app.js?v=73",
  "./vendor/chart.umd.min.js",
  "./vendor/fuentes/ibm-plex-sans.woff2",
  "./manifest.webmanifest",
  "./monedas/bs-a.webp?v=1",
  "./monedas/bs-b.webp?v=1",
  "./monedas/usd-a.webp?v=1",
  "./monedas/usd-b.webp?v=1",
  "./icons/icon-192.png?v=4",
  "./icons/icon-512.png?v=4",
  "./icons/icon-180.png?v=4",
  "./icons/icon-32.png?v=4",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => ![CACHE, CACHE_LECTOR, CACHE_DATOS].includes(k)).map((k) => caches.delete(k)))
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

  // Datos: red primero. Se guarda una sola copia por archivo (sin el ?t=) para abrir al instante y sin internet.
  if (url.pathname.endsWith(".json")) {
    const clave = url.origin + url.pathname;
    e.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copia = res.clone();
          e.waitUntil(caches.open(CACHE_DATOS).then((c) => c.put(clave, copia)).catch(() => {}));   // sin espacio: sigue igual
        }
        return res;
      }).catch(async () => (await caches.match(clave)) || Response.error())
    );
    return;
  }

  if (url.origin !== location.origin) return;

  // La app misma: lo guardado primero, para que abra sin esperar a internet. Todo sale de la misma
  // versión (CACHE); la nueva la baja el sw.js nuevo completa y la app avisa «Hay una versión nueva».
  const pagina = req.mode === "navigate" && /\/(index\.html)?$/.test(url.pathname);
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const guardado = await c.match(pagina ? "./index.html" : req);
    if (guardado) return guardado;
    const res = await fetch(req);
    if (res.ok && req.mode !== "navigate") e.waitUntil(c.put(req, res.clone()).catch(() => {}));
    return res;
  }));
});
