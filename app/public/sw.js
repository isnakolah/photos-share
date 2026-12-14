/*
  Shows notifications, nothing else. There is deliberately no fetch handler:
  photos are private to whoever is signed in and must never be kept here.
*/
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let n = {}
  try { n = e.data.json() } catch (err) { /* shown with the defaults below */ }
  e.waitUntil(self.registration.showNotification(n.title || 'Photos', {
    body: n.body || '',
    tag: n.tag,
    icon: '/share/static/images/icon-192.png',
    badge: '/share/static/images/badge-96.png',
    data: { url: n.url || '/' }
  }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  // Only ever open our own pages
  const url = new URL(e.notification.data.url, self.location.origin)
  const target = url.origin === self.location.origin ? url.href : self.location.origin
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (open) => {
    for (const client of open) {
      try {
        await client.focus()
        return await client.navigate(target)
      } catch (err) { /* that window can't be moved: open a new one */ }
    }
    return self.clients.openWindow(target)
  }))
})
