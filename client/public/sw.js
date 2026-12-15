// Vite injects the content version and exact asset paths in production only.
const shell = /* BUILD */ null;
const prefix = "chatter-shell-";
const cacheName = prefix + shell?.version;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    if (shell) {
      const cache = await caches.open(cacheName);
      const requests = shell.paths.map((path) => new Request(path, { cache: "reload" }));
      await cache.addAll(requests);
      const html = await (await cache.match("/")).text();
      if (shell.paths.some((path) => /\.(js|css)$/.test(path) && !html.includes(path))) {
        throw new Error("App version changed during install");
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!shell || request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  const path = request.mode === "navigate" ? "/" : url.pathname;
  if (!shell.paths.includes(path)) return;
  event.respondWith(caches.open(cacheName).then(async (cache) =>
    (await cache.match(path)) || fetch(request),
  ));
});

self.addEventListener("push", (event) => {
  let data = { title: "Chatter", body: "New message", url: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    try {
      data.body = event.data?.text() || data.body;
    } catch {
      /* ignore */
    }
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Chatter", {
      body: data.body,
      tag: data.tag || "",
      icon: "/icon-192.png",
      badge: "/notification-badge.png",
      data: { url: data.url || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
