// Service worker: serves what the person chose to keep, adds cross-origin isolation headers, and takes files that are
// shared to the installed page.
const CACHE = 'naqi-web-2';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('naqi-web-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

// The files stay on the device: they wait in the browser's storage until the page takes them.
async function receive(request) {
  const data = await request.formData(), cache = await caches.open('naqi-shared');
  for (const k of await cache.keys()) await cache.delete(k);
  let n = 0;
  for (const f of data.getAll('media')) {
    if (!f || !f.size) continue;
    await cache.put(new URL('shared-' + n++, self.registration.scope), new Response(f, {
      headers: { 'content-type': f.type || 'application/octet-stream', 'x-name': encodeURIComponent(f.name || 'ملف ' + n) }
    }));
  }
  return Response.redirect('./?shared=1', 303);
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method === 'POST' && u.pathname.endsWith('/share-target')) { e.respondWith(receive(e.request)); return; }
  if (e.request.method !== 'GET') return;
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
