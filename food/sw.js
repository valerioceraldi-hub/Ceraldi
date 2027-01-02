// Solo i file dell'app. Dati, accessi e foto non passano mai da questa cache.
const PREF = 'foodv', V = PREF + '-v5', FILE = ['./', 'app.css', 'app.js', 'dati.js', 'config.js', 'icona.svg', 'manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(FILE.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith(PREF + '-') && x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), base = new URL('./', self.location).pathname;
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith(base)) return;
  const nome = u.pathname.slice(base.length) || './';
  if (!FILE.includes(nome)) return;
  // Prima la rete, così un aggiornamento arriva subito; senza rete, la copia salvata.
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(V).then(x => x.put(nome, c))); } return r; })
    .catch(() => caches.open(V).then(c => c.match(nome))));
});
