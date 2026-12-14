// Guarda la web y los trozos de mapa ya vistos, para que siga abriendo sin cobertura.
// Los datos del servidor (Supabase) no pasan por aquí.
const SHELL = 'ct-shell-1', TILES = 'ct-tiles-1', MAX_TILES = 800;
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'api.js', 'geo.js', 'follow.js', 'ui.js', 'config.js',
  'manifest.webmanifest', 'icon-180.png', 'lib/leaflet.js', 'lib/leaflet.css'];
const TILE_HOSTS = ['server.arcgisonline.com', 'tile.openstreetmap.org'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('ct-') && k !== SHELL && k !== TILES) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

async function tile(req) {
  const c = await caches.open(TILES);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await c.put(req, res.clone()).catch(() => {}); // sin sitio: se ve igual, pero no se guarda
    if (Math.random() < 0.05) {
      const keys = await c.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await c.delete(k);
    }
  }
  return res;
}

/** Primero la red, para tener siempre la última versión; sin cobertura, lo guardado. */
async function shell(req) {
  const c = await caches.open(SHELL);
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok) c.put(req, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' && await c.match('index.html'));
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (TILE_HOSTS.includes(u.hostname)) {
    e.respondWith(tile(e.request));
  } else if (u.href.startsWith(self.registration.scope) && !/\/(auth|rest|storage)\/v1\//.test(u.pathname)) {
    e.respondWith(shell(e.request));
  }
});
