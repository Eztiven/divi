/* Dirección vieja: reemplaza al sw.js de la app en los teléfonos que la tenían guardada.
 * Borra esa copia, se quita a sí mismo y lleva a la dirección nueva. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) await caches.delete(k);
    await self.clients.claim();
    const abiertas = await self.clients.matchAll({ type: "window" });
    await self.registration.unregister();
    // si el navegador no deja moverla, la próxima vez que se abra ya va por internet y redirige
    for (const c of abiertas) c.navigate("https://midivi.web.app/" + new URL(c.url).search).catch(() => {});
  })());
});
