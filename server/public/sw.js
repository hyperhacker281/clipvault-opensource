// Network-first app shell cache so the app opens fast and still loads if the network blips.
const CACHE = 'clipvault-v32';
const SHELL = ['/', '/app.css', '/app.js', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request.mode === 'navigate' ? '/' : e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request.mode === 'navigate' ? '/' : e.request)));
});

// Notifications while Clipvault is closed (Web Push). iPadOS shows them for Home Screen apps; they stay in
// Notification Center until dismissed, and requireInteraction keeps them on screen where the browser allows it.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Clipvault', {
      body: d.body || '', tag: d.tag || 'clipvault', renotify: true, requireInteraction: true,
      icon: '/icon-192.png', badge: '/icon-192.png', timestamp: Date.now(), data: { url: d.url || '/' },
    });
    // the app icon shows how many notifications are waiting
    if (self.navigator.setAppBadge) {
      try { await self.navigator.setAppBadge((await self.registration.getNotifications()).length || 1); } catch {}
    }
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => w.url.startsWith(self.location.origin));
    if (win) { await win.focus(); win.postMessage({ type: 'open', url }); }
    else await self.clients.openWindow(url);
  })());
});
