// 墨页媒体 Worker：media.lilyco42.top 的前置边缘缓存。
// R2 自定义域默认不下沉边缘缓存（cf-cache-status: DYNAMIC），这里用 Cache API 补上，
// 并支持 Range 请求，让阅读器的图片与断点请求都走同一条快路径。
const IMMUTABLE = "public, max-age=31536000, immutable";

const parseRange = (header) => {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const start = match[1];
  const end = match[2];
  if (start === "" && end === "") return null;
  if (start === "") {
    const suffix = Number.parseInt(end, 10);
    return Number.isFinite(suffix) && suffix > 0 ? { suffix } : null;
  }
  const offset = Number.parseInt(start, 10);
  if (end === "") return { offset };
  const last = Number.parseInt(end, 10);
  if (!Number.isFinite(last) || last < offset) return null;
  return { offset, length: last - offset + 1 };
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const key = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    if (!key || key.indexOf("..") >= 0) return new Response("not found", { status: 404 });

    const rangeHeader = request.headers.get("range");
    const range = rangeHeader ? parseRange(rangeHeader) : null;
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: "GET" });

    if (!range) {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set("x-moji-cache", "hit");
        headers.set("x-moji-r2-ms", "0");
        return new Response(request.method === "HEAD" ? null : cached.body, { status: cached.status, headers });
      }
    }

    const started = Date.now();
    const object = await env.PAGES.get(key, range ? { range } : undefined);
    const r2ms = Date.now() - started;
    if (!object) {
      return new Response("not found", { status: 404, headers: { "cache-control": "public, max-age=60" } });
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", IMMUTABLE);
    headers.set("x-content-type-options", "nosniff");
    headers.set("accept-ranges", "bytes");

    if (range) {
      const now = object.range && typeof object.range.offset === "number" ? object.range.offset : 0;
      const length = object.range && typeof object.range.length === "number" ? object.range.length : object.size;
      headers.set("content-range", "bytes " + now + "-" + (now + length - 1) + "/" + object.size);
      return new Response(request.method === "HEAD" ? null : object.body, { status: 206, headers });
    }

    const body = await object.arrayBuffer();
    headers.set("content-length", String(body.byteLength));
    headers.set("x-moji-cache", "miss");
    headers.set("x-moji-r2-ms", String(r2ms));
    ctx.waitUntil(cache.put(cacheKey, new Response(body, { status: 200, headers })));
    return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
  },
};