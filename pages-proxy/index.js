// 把 moji.lilyco42.top 反代到 Pages 生产域名，绕开 Pages 自定义域需要 dns_records 权限的 CNAME。
const ORIGIN = "https://moji-1cx.pages.dev";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, ORIGIN);
    const headers = new Headers(request.headers);
    headers.set("host", "moji-1cx.pages.dev");
    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
    const upstream = await fetch(target.toString(), init);
    const response = new Response(upstream.body, upstream);
    response.headers.set("x-moji-proxy", "pages");
    return response;
  },
};