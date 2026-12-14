// La web se ha mudado: borra lo guardado por la versión anterior y se quita.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('ct-')) await caches.delete(k);
  await self.registration.unregister();
})()));
