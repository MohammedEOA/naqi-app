// Service worker: keeps the page's files so that it works without a connection, and adds cross-origin isolation headers.
const CACHE = 'naqi-web-1';
const FILES = ['./', 'app.js', 'clean.js', 'dsp.js', 'load.js', 'icon.png', 'licences.txt', 'vendor/mediabunny.min.mjs', 'vendor/aac.mjs',
  'ort/ort.webgpu.min.mjs', 'ort/ort-wasm-simd-threaded.asyncify.mjs', 'ort/ort-wasm-simd-threaded.asyncify.wasm', 'models/voices.onnx']
  .map(f => new URL(f, self.location).href);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('naqi-web-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

const pending = new Map();
// One download for each file, whether the page or the filling asked first.
function get(url) {
  if (!pending.has(url)) pending.set(url, (async () => {
    const cache = await caches.open(CACHE);
    let r = await cache.match(url);
    if (!r) {
      r = await fetch(url, { cache: 'no-cache' });
      if (r.ok) await cache.put(url, r.clone());
    }
    return r;
  })().finally(() => setTimeout(() => pending.delete(url))));
  return pending.get(url).then(r => r.clone());
}

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  u.search = ''; u.hash = '';
  const url = u.href.replace(/index\.html$/, '');
  e.respondWith((FILES.includes(url) ? get(url) : fetch(e.request)).then(r => {
    const h = new Headers(r.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  }));
});

// The page asks for everything to be kept; the answer says whether it is.
self.addEventListener('message', e => {
  if (e.data !== 'keep') return;
  e.waitUntil((async () => {
    let ok = true;
    for (const f of FILES) try { ok = (await get(f)).ok && ok; } catch { ok = false; }
    e.source.postMessage({ kept: ok });
  })());
});
