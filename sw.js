// Cross-origin isolation cho static host (ví dụ GitHub Pages — nơi không đặt được header):
// mọi phản hồi trang và worker nhận COOP/COEP để SharedArrayBuffer và WASM đa luồng hoạt động.
// index.html/app.js chỉ đăng ký khi trang chưa được cô lập (xem cuối assets/app.js).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (ev) => ev.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (ev) => {
  const r = ev.request;
  if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
  ev.respondWith(fetch(r).then((res) => {
    if (res.status === 0) return res;  // opaque: trả nguyên trạng
    const h = new Headers(res.headers);
    h.set("Cross-Origin-Opener-Policy", "same-origin");
    h.set("Cross-Origin-Embedder-Policy", "require-corp");
    h.set("Cross-Origin-Resource-Policy", "cross-origin");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  }));
});
