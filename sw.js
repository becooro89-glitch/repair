/* offline cache for the repair app */
var CACHE = 'repair-v1';
var ASSETS = ['./', './index.html', './app.js', './style.css', './niimbot.min.js', './icon-180.png', './manifest.json'];

self.addEventListener('install', function (e) {
    e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ASSETS); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
    e.waitUntil(caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
    if (e.request.method !== 'GET') return;
    e.respondWith(caches.match(e.request).then(function (hit) {
        var net = fetch(e.request).then(function (res) {
            if (res && res.status === 200 && res.type === 'basic') {
                var copy = res.clone();
                caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
            }
            return res;
        }).catch(function () { return hit || caches.match('./index.html'); });
        return hit || net;
    }));
});
