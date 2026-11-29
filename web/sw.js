/* 离线外壳：只缓存静态资源，接口一律走网络。
   目的不是做完整离线版，而是让「添加到主屏幕」后秒开、断网时至少能看到已缓存的手账。 */
const CACHE = "guikesong-shell-v1";
const SHELL = ["./index.html", "./manifest.webmanifest"];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL)).catch(() => undefined).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // 同源接口（AI 代理、同步、图片代理）绝不缓存：数据必须是实时的
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) return;
  if (url.origin !== self.location.origin) return;

  // 导航请求：先网络，断网时回退到缓存的外壳
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => undefined);
          return response;
        })
        .catch(() => caches.match(request).then(hit => hit || caches.match("./index.html")))
    );
    return;
  }

  // 其它静态资源：先给缓存，后台更新（stale-while-revalidate）
  event.respondWith(
    caches.match(request).then(hit => {
      const refresh = fetch(request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(() => hit);
      return hit || refresh;
    })
  );
});
