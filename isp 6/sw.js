// Bump VERSION on every deploy so old caches are evicted
const VERSION = 'isp-2026-05-09-3';
const CORE = ['./', './index.html', './app.js', './manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION).then(c => c.addAll(CORE.map(u => new Request(u, {cache:'reload'}))))
  );
  // Don't auto-skip waiting — let the page decide when to activate the new SW
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks =>
      Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // API: network only, never cached
  if (url.pathname.endsWith('api.php')) {
    e.respondWith(
      fetch(req).catch(() =>
        new Response('{"error":"offline"}', {headers:{'Content-Type':'application/json'}})
      )
    );
    return;
  }

  const isHTML = req.mode === 'navigate'
              || (req.headers.get('accept')||'').includes('text/html');

  if (isHTML) {
    // Network-first for navigations so users get the latest index.html
    // (which contains the latest ?v=N script tag, busting the JS cache)
    e.respondWith(
      fetch(req).then(res => {
        const clone = res.clone();
        caches.open(VERSION).then(c => c.put(req, clone)).catch(()=>{});
        return res;
      }).catch(() =>
        caches.match(req).then(r => r || caches.match('./index.html'))
      )
    );
    return;
  }

  // Everything else: stale-while-revalidate
  e.respondWith(
    caches.match(req).then(cached => {
      const network = fetch(req).then(res => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(VERSION).then(c => c.put(req, clone)).catch(()=>{});
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
