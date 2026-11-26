// CommuteX Service Worker – network-first & push notifications
const CACHE = 'cxv9-live';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Always fetch from network. Never serve stale HTML shells.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith('/api/')) {
    e.respondWith(
      fetch(e.request).catch(() => new Response(JSON.stringify({
        reply: ['CommuteX server is unreachable. Check if the server is running.'],
        error: 'offline'
      }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
    );
    return;
  }

  e.respondWith(
    fetch(e.request).catch(() => caches.match(e.request))
  );
});

// Push: alarm notification
self.addEventListener('push', e => {
  const d = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(d.title || 'CommuteX Alarm', {
    body: d.body || 'Time to leave!',
    requireInteraction: true,
    vibrate: [400, 200, 400, 200, 400],
    tag: d.id ? `alarm-${d.id}` : 'alarm',
    data: { id: d.id || null, dev: d.dev || 'anon' },
    icon: '/favicon.svg',
    badge: '/favicon.svg',
    actions: [{ action: 'snooze', title: 'Snooze 5 min' }, { action: 'stop', title: 'Stop' }]
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const action = e.action;
  const { id, dev } = e.notification.data || {};
  const headers = { 'Content-Type': 'application/json', 'x-device': dev || 'anon' };
  const tasks = [];
  if (action === 'snooze' && id) {
    tasks.push(fetch(`/api/alarms/${id}/snooze`, { method: 'POST', headers, body: JSON.stringify({ min: 5 }) }).catch(() => {}));
  } else if (action === 'stop' && id) {
    tasks.push(fetch(`/api/alarms/${id}/fired`, { method: 'POST', headers }).catch(() => {}));
  }
  tasks.push(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l[0] ? l[0].focus() : clients.openWindow('/')));
  e.waitUntil(Promise.all(tasks));
});
