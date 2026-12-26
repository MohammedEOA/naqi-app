// Service worker: serves what the person chose to keep, and adds cross-origin isolation headers.
const CACHE = 'naqi-web-2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('naqi-web-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  u.search = ''; u.hash = '';
  const url = u.href.replace(/index\.html$/, '');
  e.respondWith(caches.open(CACHE).then(async c => {
    const kept = await c.match(url);
    if (kept && /\.(wasm|onnx)$/.test(url)) return kept; // large and unchanging
    // the page's own files: the newest when online, the kept ones when not
    try {
      const r = await fetch(e.request.url, { cache: 'no-cache' });
      if (kept && !r.ok) return kept;
      if (kept) await c.put(url, r.clone());
      return r;
    } catch (err) {
      if (kept) return kept;
      throw err;
    }
  }).then(r => {
    const h = new Headers(r.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  }));
});
