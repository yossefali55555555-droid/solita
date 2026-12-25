/* Notifications only. It never touches the pages or the requests: nothing is cached here. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const appWindows = async () => {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.filter((c) => /^\/(admin|courier)(\/|$)/.test(new URL(c.url).pathname));
};

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    // An empty message still has to show something: phones require it.
  }
  const show = self.registration.showNotification(data.title || 'سوليتا', {
    body: data.body || '',
    tag: data.tag || 'solita',
    renotify: !data.silent,
    silent: Boolean(data.silent),
    requireInteraction: Boolean(data.seen),
    icon: '/icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    data: { url: data.url || '/', seen: data.seen || null },
    actions: data.seen ? [{ action: 'seen', title: 'تمام، شفت' }] : [],
  });
  const tell = appWindows().then((list) => list.forEach((c) => c.postMessage({ type: 'solita:pushed' })));
  event.waitUntil(Promise.all([show, tell]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { url, seen } = event.notification.data || {};
  // «تمام، شفت» opens the page, which confirms with the courier's own session.
  const target = new URL(event.action === 'seen' && seen ? `/courier?seen=${encodeURIComponent(seen)}` : url || '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    appWindows().then(async ([open]) => {
      if (!open) return self.clients.openWindow(target.href);
      open.postMessage({ type: 'solita:open', url: target.pathname + target.search });
      return open.focus();
    }),
  );
});
