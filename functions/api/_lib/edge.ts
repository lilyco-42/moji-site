// 边缘响应缓存：读接口的「同一 URL 第二次起」直接命中 Cloudflare Cache API，
// 不再回源、不再查 D1、不再解析 3 MB 快照。
// 只缓存 GET 且成功（2xx）的响应；失败与 4xx 一律不写缓存，避免把一次抖动固化成长期故障。

export type CachePolicy = { seconds: number; staleSeconds?: number };

const CACHE_ORIGIN = "https://moji.internal";

const cacheKeyOf = (url: string): Request => new Request(CACHE_ORIGIN + "/edge" + url);

// 只缓存「纯读取」的响应：带 set-cookie 或非 200 的一律跳过。
const cacheable = (res: Response): boolean =>
  res.status === 200 && !res.headers.has("set-cookie") && !/\b(?:private|no-store)\b/i.test(res.headers.get("cache-control") ?? "");

export const withEdgeCache = async (
  requestUrl: string,
  policy: CachePolicy,
  produce: () => Promise<Response>,
  deferWrite?: (promise: Promise<void>) => void,
): Promise<Response> => {
  const key = cacheKeyOf(requestUrl);
  try {
    const hit = await caches.default.match(key);
    if (hit) {
      const fresh = new Response(hit.body, hit);
      fresh.headers.set("x-moji-cache", "hit");
      return fresh;
    }
  } catch (error) {
    // Cache API 在本地 wrangler dev 的某些配置下会抛错，不能让缓存把主流程带崩。
    console.error("edge cache read failed", String(error));
  }
  const res = await produce();
  if (!cacheable(res)) return res;
  const stale = policy.staleSeconds ?? Math.max(60, Math.floor(policy.seconds / 2));
  const headers = new Headers(res.headers);
  headers.set("cache-control", `public, max-age=${policy.seconds}, stale-while-revalidate=${stale}`);
  headers.set("x-moji-cache", "miss");
  // 需要 clone：原响应要返回给用户，缓存里存一份独立副本。
  const copy = new Response(res.body, { status: res.status, headers });
  const cacheCopy=copy.clone();
  const write = Promise.resolve().then(()=>caches.default.put(key,cacheCopy)).catch(error => {
    console.error("edge cache write failed", String(error));
  });
  if (deferWrite) deferWrite(write);
  else await write;
  return copy;
};
