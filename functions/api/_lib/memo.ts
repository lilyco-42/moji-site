// 单 isolate 内的 L1 内存缓存。
// 静态分片（/search/*.json）每次请求都从 ASSETS 拉一遍再 JSON.parse，十万级目录里
// 一张 a.json 就有 495 KB，一次搜索要解 2–4 个分片 —— 这是搜索抖到 2 s 的主因。
// Workers 的 isolate 会复用，把解析结果挂在 globalThis 上，命中时只做一次 Map 查找。
// 注意：isolate 随时可能被回收，所以它只是 L1，L2 仍然是 Cache API / 静态资产。

type Bucket = { value: unknown; expires: number };

const STORE = new Map<string, Bucket>();
const MAX_ENTRIES = 64;

const now = (): number => Date.now();

export const memoGet = <T>(key: string): T | null => {
  const hit = STORE.get(key);
  if (!hit) return null;
  if (hit.expires <= now()) {
    STORE.delete(key);
    return null;
  }
  return hit.value as T;
};

export const memoSet = (key: string, value: unknown, ttlSeconds: number): void => {
  // 简单的 FIFO 淘汰：超过上限就丢掉最早插入的那批，避免 isolate 内存无界增长。
  if (STORE.size >= MAX_ENTRIES) {
    const drop = Math.ceil(MAX_ENTRIES / 4);
    let index = 0;
    for (const entry of STORE.keys()) {
      STORE.delete(entry);
      if (++index >= drop) break;
    }
  }
  STORE.set(key, { value, expires: now() + ttlSeconds * 1000 });
};

// 合并同一 isolate 内对同一 key 的并发请求（single-flight）：
// 首页一进来会同时打 /api/trending 与 /api/search，没有这层就会各自解一遍分片。
const INFLIGHT = new Map<string, Promise<unknown>>();

export const memoOnce = async <T>(key: string, ttlSeconds: number, produce: () => Promise<T>): Promise<T> => {
  const cached = memoGet<T>(key);
  if (cached !== null) return cached;
  const running = INFLIGHT.get(key);
  if (running) return running as Promise<T>;
  const task = produce()
    .then((value) => {
      // 只缓存「有内容」的结果：空数组/空对象往往是上游抖动，缓存会把抖动固化成长期空结果。
      if (value && (Array.isArray(value) ? value.length > 0 : true)) memoSet(key, value, ttlSeconds);
      return value;
    })
    .finally(() => INFLIGHT.delete(key));
  INFLIGHT.set(key, task);
  return task;
};
