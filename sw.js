const CACHE_NAME = 'unsaidatlas-v1';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/yazi.html',
  '/yazilar.html',
  '/profil.html',
  '/ai-yazi.html',
  '/manifest.json'
];

// Install — cache static assets
self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(STATIC_ASSETS);
    }).catch(function(e) {
      console.log('SW install error:', e);
    })
  );
  self.skipWaiting();
});

// Activate — clean old caches
self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(k) { return k !== CACHE_NAME; })
            .map(function(k)   { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

// Fetch — network first, cache fallback for pages; cache first for assets
self.addEventListener('fetch', function(event) {
  var url = new URL(event.request.url);

  // API isteklerini cache'leme
  if (url.hostname.includes('railway.app') || url.hostname.includes('unsplash') || url.hostname.includes('cloudinary')) {
    return;
  }

  // HTML sayfaları — network first
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).catch(function() {
        return caches.match('/index.html');
      })
    );
    return;
  }

  // Diğer statik dosyalar — cache first
  event.respondWith(
    caches.match(event.request).then(function(cached) {
      return cached || fetch(event.request).then(function(response) {
        if (response && response.status === 200) {
          var clone = response.clone();
          caches.open(CACHE_NAME).then(function(cache) {
            cache.put(event.request, clone);
          });
        }
        return response;
      });
    }).catch(function() {
      return caches.match('/index.html');
    })
  );
});

// ── PUSH BİLDİRİMLERİ ────────────────────────────────────
self.addEventListener('push', function(event) {
  var data = {};
  try { data = event.data.json(); } catch(e) { data = { title: 'UnsaidAtlas', body: event.data ? event.data.text() : '' }; }

  var options = {
    body:    data.body  || '',
    icon:    data.icon  || '/apple-touch-icon.png',
    badge:   data.badge || '/apple-touch-icon.png',
    data:    { url: data.url || '/mesajlar.html' },
    vibrate: [200, 100, 200],
    requireInteraction: false
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'UnsaidAtlas', options)
  );
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) ? event.notification.data.url : '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client.url.indexOf(self.location.origin) === 0 && 'focus' in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});
