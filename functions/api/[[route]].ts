import { Hono } from "hono";
import { handle } from "hono/cloudflare-pages";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";

type Bindings = {
  DB: D1Database;
  WISHES: R2Bucket;
  // Pages 自己的静态资产（dist/），D1 打满时用来直接读 /search/*.json 分片。
  ASSETS: { fetch: (input: Request) => Promise<Response> };
  // 可选：指向 Supabase（或任何 PostgREST）的 REST 基址，例如 https://<ref>.supabase.co/rest/v1。
  // 配了就优先走 Postgres，D1 只作为兜底；两个都没配也不会启动失败。
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
};
type App = Hono<{ Bindings: Bindings }>;
type Context = Parameters<Parameters<App["post"]>[1]>[0];

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

const MAX_LIMIT = 48;
const POW_SECRET = "moji-altcha-pow-secret-2026";
const POW_COST = 5000;
const WINDOW_SECONDS = 600;
const MAX_REPORTS_PER_WINDOW = 5;

const clamp = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(MAX_LIMIT, Math.max(1, parsed));
};

const escape = (value: string): string => value.replace(/[%_]/g, (match) => `\\${match}`);

// 首页建议词与常见中文译名先映射到目录里的英文/日文原题，再走检索。
// 只做精确整词映射，避免把「巨人」这类泛词误判成《进击的巨人》。
// 太通用的词不能当"同名证据"，否则任意两部作品的标题都会撞上。
const STOP_TOKENS = new Set([
  "about", "after", "again", "against", "another", "before", "beginning", "between", "brother", "chronicle",
  "comedy", "complete", "darkness", "diamond", "dreams", "ending", "eternal", "fantasy", "forever", "friends",
  "garden", "girls", "heaven", "history", "horizon", "hunter", "island", "journey", "legend", "little",
  "lovers", "manga", "memory", "miracle", "monster", "mystery", "nobody", "paradise", "perfect", "phantom",
  "please", "princess", "promise", "rebirth", "remember", "requiem", "romance", "school", "season", "secret",
  "shadows", "silence", "sisters", "society", "special", "spirit", "spring", "stories", "summer", "sunshine",
  "teacher", "theater", "tonight", "treasure", "twilight", "vampire", "version", "winter", "without", "wonder",
  "world", "yellow",
]);
const QUERY_ALIASES: Record<string, string> = {
  "进击的巨人": "attack on titan",
  "进击的巨人 attack on titan": "attack on titan",
  "葬送的芙莉莲": "frieren",
  "芙莉莲": "frieren",
  "葬送のフリーレン": "frieren",
  "海贼王": "one piece",
  "航海王": "one piece",
  "ONE PIECE": "one piece",
  "咒术回战": "jujutsu kaisen",
  "鬼灭之刃": "demon slayer",
  "火影忍者": "naruto",
  "名侦探柯南": "detective conan",
  "柯南": "conan",
  "电锯人": "chainsaw man",
  "链锯人": "chainsaw man",
  "一拳超人": "one punch man",
  "东京喰种": "tokyo ghoul",
  "东京食尸鬼": "tokyo ghoul",
  "刀剑神域": "sword art online",
  "黑色五叶草": "black clover",
  "博人传": "boruto",
  // 英文译名与上游写法不一致、又没有共同词的作品，直接给一条人工映射。
  // （"I sold my life for ten thousand yen per year." 的英文版名是 Three Days of Happiness）
  "i sold my life for ten thousand yen per year.": "three days of happiness",
  "i sold my life for ten thousand yen per year": "three days of happiness",
  "jumyou wo kaitotte moratta ichinen ni tsuki ichimanen de": "three days of happiness",
  "three days of happiness": "three days of happiness",
  "please don't bully me, nagatoro": "nagatoro",
  "ijiranaide, nagatoro-san": "nagatoro",
};
const canonicalQuery = (query: string): string => {
  const trimmed = query.trim();
  const mapped = QUERY_ALIASES[trimmed] ?? QUERY_ALIASES[trimmed.toLowerCase()];
  return mapped ?? trimmed;
};

const row = (item: Record<string, unknown>) => [
  item.id,
  item.title,
  item.year ?? 0,
  item.popularity ?? 0,
  item.cover ?? "",
  item.source,
];

// ---------- 双后端：Supabase / PostgREST（配了才走，否则 D1） ----------

type Rest = { base: string; headers: Record<string, string> };

const rest = (env: Bindings): Rest | null => {
  const base = (env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const key = (env.SUPABASE_ANON_KEY ?? "").trim();
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  // Supabase 需要 apikey + Authorization；本地裸 PostgREST 没有 JWT secret，只发 apikey。
  if (key) {
    headers.apikey = key;
    headers.Authorization = "Bearer " + key;
  }
  return { base, headers };
};

const restJson = async <T>(url: string, init: RequestInit, headers: Record<string, string>): Promise<T | null> => {
  try {
    const res = await fetch(url, { ...init, headers });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (error) {
    console.error("rest fetch failed", url, String(error));
    return null;
  }
};

// 写入用：body 为空（Prefer: return=minimal）时不能调 res.json()，单独判 ok 就够了。
const restWrite = async (url: string, body: unknown, headers: Record<string, string>): Promise<boolean> => {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, Prefer: "return=minimal" },
      body: JSON.stringify(body),
    });
    if (!res.ok) console.error("rest write rejected", url, res.status, await res.text().catch(() => ""));
    return res.ok;
  } catch (error) {
    console.error("rest write failed", url, String(error));
    return false;
  }
};

// ---------- D1 不可用时的静态兜底（读 Pages 自己的 /search/*.json 资产） ----------
// D1 免费额度是「每天十万行读」，十万册目录一次 LIKE 扫描就是十万行，一上午就能打满。
// 打满后 /api/search、/api/trending、/api/series/* 全 5xx，站点看起来整个坏掉——
// 但这些数据静态分片里都有一份，Worker 直接从 ASSETS 取、用同一套打分排一遍即可。

type AssetEntry = [string, string, number, number, string, string];

const assetJson = async <T>(context: Context, path: string): Promise<T | null> => {
  try {
    const url = new URL(path, context.req.url);
    const res = await context.env.ASSETS.fetch(new Request(url.toString(), { cf: { cacheTtl: 86400 } }));
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (error) {
    console.error("asset fallback failed", path, String(error));
    return null;
  }
};

// 与 src/data.ts 的 shardBucket() 必须完全一致：改这里就要同步改脚本与前端的 bucketOf。
const bucketOf = (title: string): string => {
  const text = title.trimStart();
  if (!text) return "z";
  const lower = text[0]!.toLowerCase();
  if (lower >= "a" && lower <= "z") return lower;
  if (lower >= "0" && lower <= "9") return "0";
  const folded = lower.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  if (folded && folded >= "a" && folded <= "z") return folded;
  return "u" + (text.codePointAt(0)! % 8);
};

// 与 src/data.ts 的 rank() 同一套权重：越靠前越高、词首更高、整词命中最高，最后用热度做微调。
const scoreOf = (entry: AssetEntry, needle: string): number => {
  const title = String(entry[1]).toLowerCase();
  const at = title.indexOf(needle);
  if (at < 0) return 0;
  let score = 1000 - at * 4;
  if (at === 0) score += 600;
  else if (/[\s:]/.test(title[at - 1] ?? "")) score += 300;
  if (new RegExp("(^|[^a-z0-9])" + needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "([^a-z0-9]|$)").test(title))
    score += 800;
  return score + Math.min(200, Math.log10(1 + Number(entry[3] ?? 0)) * 40);
};

const rankAssets = (entries: AssetEntry[], needle: string, limit: number): AssetEntry[] =>
  entries
    .map((entry) => ({ entry, score: scoreOf(entry, needle) }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((item) => item.entry);

// 词索引给候选（[桶, 下标] 指针），只解引用前 3 个桶，与前端 MAX_BUCKETS 一致。
const MAX_FALLBACK_BUCKETS = 3;

const assetSearch = async (context: Context, query: string, limit: number): Promise<AssetEntry[]> => {
  const needle = query.toLowerCase();
  const home = bucketOf(query);
  const tokens = needle.match(/[a-z0-9]{3,}/g) ?? [];
  const [homeShard, ...wordIndexes] = await Promise.all([
    assetJson<{ items: AssetEntry[] }>(context, "/search/" + home + ".json"),
    ...tokens.slice(0, 3).map((token) => assetJson<Record<string, [string, number][]>>(context, "/search/words/" + token[0] + ".json")),
  ]);
  const counted = new Map<string, number>();
  tokens.forEach((token, index) => {
    const table = wordIndexes[index];
    const hits = table?.[token];
    if (!hits) return;
    for (const [bucket, offset] of hits) {
      const key = bucket + ":" + offset;
      counted.set(key, (counted.get(key) ?? 0) + 1);
    }
  });
  const wanted = new Map<string, number[]>();
  for (const [key, count] of counted) {
    if (count < tokens.length) continue;
    const [bucket, offset] = key.split(":");
    if (!bucket || offset === undefined) continue;
    const list = wanted.get(bucket) ?? [];
    list.push(Number(offset));
    wanted.set(bucket, list);
  }
  const extraBuckets = [...wanted.keys()].filter((bucket) => bucket !== home).slice(0, MAX_FALLBACK_BUCKETS);
  const loaded = await Promise.all([
    Promise.resolve(homeShard),
    ...extraBuckets.map((bucket) => assetJson<{ items: AssetEntry[] }>(context, "/search/" + bucket + ".json")),
  ]);
  const byBucket = new Map<string, AssetEntry[]>();
  byBucket.set(home, loaded[0]?.items ?? []);
  extraBuckets.forEach((bucket, index) => byBucket.set(bucket, loaded[index + 1]?.items ?? []));
  const deref: AssetEntry[] = [];
  for (const [bucket, offsets] of wanted) {
    const items = byBucket.get(bucket);
    if (!items) continue;
    for (const offset of offsets) {
      const entry = items[offset];
      if (entry) deref.push(entry);
    }
  }
  const fromWords = rankAssets(deref, needle, limit);
  const fromHome = rankAssets(byBucket.get(home) ?? [], needle, limit);
  const merged: AssetEntry[] = [];
  const seen = new Set<string>();
  for (const entry of [...fromWords, ...fromHome, ...deref]) {
    if (seen.has(entry[0])) continue;
    seen.add(entry[0]);
    merged.push(entry);
    if (merged.length >= limit) break;
  }
  return merged;
};

// ---------- 只读检索 ----------

app.get("/health", (context) => {
  const api = rest(context.env);
  return context.json({ ok: true, catalog: api ? "postgres" : "d1" });
});

app.get("/trending", async (context) => {
  const limit = clamp(context.req.query("limit"), 12);
  // 人气榜只排元数据来源：可读作品的人气值是占位值，不应挤进 Kitsu / MangaDex 的真实热度序列。
  const api = rest(context.env);
  if (api) {
    const url =
      api.base +
      "/series?select=id,title,year,popularity,cover,source&source=neq.readable&order=popularity.desc&limit=" +
      limit;
    const items = await restJson<Record<string, unknown>[]>(url, { method: "GET" }, api.headers);
    if (items) return context.json({ items: items.map(row), backend: "postgres" });
    // Postgres 不可达时静默回落到 D1，站点不因为 Supabase 抖动而白屏。
  }
  try {
    const result = await context.env.DB.prepare(
      "SELECT id, title, year, popularity, cover, source FROM series WHERE source <> 'readable' ORDER BY popularity DESC LIMIT ?1",
    )
      .bind(limit)
      .all();
    return context.json({ items: result.results.map(row), backend: "d1" });
  } catch (error) {
    // D1 日读额度打满（code 7500）时不能让首页热门榜变空白：切到静态 hot.json。
    console.error("trending fell back to static hot list", String(error));
    const hot = await assetJson<{ items: AssetEntry[] }>(context, "/search/hot.json");
    // hot.json 里已经是 [id, title, year, popularity, cover, source] 数组，直接透出。
    return context.json({ items: (hot?.items ?? []).slice(0, limit), backend: "static" });
  }
});

// 前缀命中优先（人气排序），不足再从 title 中段补齐；可读作品的人气值刻意给高，搜索时排在最前。
app.get("/search", async (context) => {
  const query = canonicalQuery(context.req.query("q") ?? "");
  const limit = clamp(context.req.query("limit"), 24);
  if (query.length < 2) return context.json({ items: [], mode: "prefix" });
  const api = rest(context.env);
  if (api) {
    // Postgres 侧把「前缀优先 + 中段补齐」压进一个 SQL 函数（search_series），一次往返拿全。
    const items = await restJson<Record<string, unknown>[]>(
      api.base + "/rpc/search_series",
      { method: "POST", body: JSON.stringify({ q: query, lim: limit }) },
      api.headers,
    );
    if (items) return context.json({ items: items.map(row), mode: "rpc", backend: "postgres" });
  }
  const safe = escape(query.toLowerCase());
  try {
    const statement = context.env.DB.prepare(
      "SELECT id, title, year, popularity, cover, source FROM series WHERE lower(title) LIKE ?1 ORDER BY popularity DESC LIMIT ?2",
    );
    // 可读全集只有几十部：先单独捞一遍，保证书名匹配的可读作品永远出现在前面，
    // 不会被十万级元数据按 popularity 挤掉（"yak" 这类短词以前会把 Old Doc Yak 顶出前 24）。
    const readableStmt = context.env.DB.prepare(
      "SELECT id, title, year, popularity, cover, source FROM series WHERE source = 'readable' AND lower(title) LIKE ?1 ORDER BY popularity DESC LIMIT ?2",
    );
    const [readable, prefix] = await Promise.all([
      readableStmt.bind("%" + safe + "%", Math.min(8, limit)).all(),
      statement.bind(safe + "%", limit).all(),
    ]);
    const items: ReturnType<typeof row>[] = [];
    const seen = new Set<string>();
    const push = (entry: ReturnType<typeof row>) => {
      if (seen.has(entry[0])) return;
      seen.add(entry[0]);
      items.push(entry);
    };
    readable.results.map(row).forEach(push);
    prefix.results.map(row).forEach(push);
    let mode = "prefix";
    if (items.length < limit) {
      const contains = await statement.bind("%" + safe + "%", limit).all();
      contains.results.map(row).forEach(push);
      mode = "prefix+contains";
    }
    return context.json({ items: items.slice(0, limit), mode, backend: "d1" });
  } catch (error) {
    // D1 日读额度打满时改用 Pages 自带的 /search 分片 + 词索引，检索能力基本不降级。
    console.error("search fell back to static shards", String(error));
    const items = await assetSearch(context, query, limit);
    return context.json({ items, mode: "static", backend: "static" });
  }
});

app.get("/series/:id", async (context) => {
  const id = context.req.param("id");
  try {
    const item = await context.env.DB.prepare(
      "SELECT id, title, year, popularity, cover, source, chapters, categories FROM series WHERE id = ?1",
    )
      .bind(id)
      .first();
    if (!item) return context.json({ error: "not found" }, 404);
    let categories: string[] = [];
    try {
      categories = JSON.parse(String(item.categories ?? "[]")) as string[];
    } catch {
      categories = [];
    }
    return context.json({ ...item, categories });
  } catch (error) {
    console.error("detail fell back to static readable.json", String(error));
    // 可读作品的详情（作者、许可、卷目录）本来就在 readable.json 里，直接取一份；
    // 纯元数据作品由前端用已缓存的分片记录渲染，这里只回 404 让它走那条路。
    const readable = await assetJson<{
      series: { id: string; title: string; summary: string; cover: string; author: string; license: string; chapters: { id: string; title: string; pages: string[] }[] }[];
    }>(context, "/readable.json");
    const found = readable?.series.find((entry) => entry.id === id);
    if (!found) return context.json({ error: "not found" }, 404);
    return context.json({
      id: found.id,
      title: found.title,
      year: null,
      popularity: 100000 + found.chapters.reduce((sum, chapter) => sum + chapter.pages.length, 0),
      cover: found.cover,
      source: "readable",
      chapters: found.chapters.length,
      categories: ["可读全文", found.license?.includes("Public Domain") ? "公有领域" : "CC 授权"],
      backend: "static",
    });
  }
});

// ---------- 开源风控：ALTCHA 工作量证明 ----------

app.get("/challenge", async (context) => {
  const challenge = await createChallenge({
    algorithm: "SHA-256",
    cost: POW_COST,
    deriveKey,
    hmacSignatureSecret: POW_SECRET,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  return context.json(challenge, 200, { "Cache-Control": "no-store" });
});

const clientKey = (request: Request): string =>
  request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "local";

const hash = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

type Wish = { title: string; note: string; at: number };

// feed 键用倒序时间戳，使 R2 的字典序列出即为「最新在前」。
const feedKey = (now: number, suffix: string): string =>
  "wishes/feed/" + String(99999999999999 - now).padStart(14, "0") + "-" + suffix + ".json";

const readFeed = async (bucket: R2Bucket, limit: number): Promise<Wish[]> => {
  const listed = await bucket.list({ prefix: "wishes/feed/", limit });
  const wishes = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await bucket.get(object.key);
      return stored ? ((await stored.json()) as Wish) : null;
    }),
  );
  return wishes.filter((wish): wish is Wish => Boolean(wish));
};

// 许愿写 R2 而非 D1：D1 免费额度每日 10 万行写入，十万册目录导入已用尽。
const handleRequest = async (context: Context) => {
  const body = (await context.req.json().catch(() => null)) as
    | { title?: string; note?: string; altcha?: string }
    | null;
  if (!body?.title || body.title.trim().length < 2 || body.title.length > 120) {
    return context.json({ error: "标题长度需在 2–120 字之间" }, 400);
  }

  let payload: { challenge?: unknown; solution?: unknown } = {};
  try {
    payload = JSON.parse(body.altcha ?? "{}");
  } catch {
    return context.json({ error: "风控载荷无效" }, 400);
  }
  const verified = await verifySolution({
    challenge: payload.challenge as never,
    solution: payload.solution as never,
    deriveKey,
    hmacSignatureSecret: POW_SECRET,
  }).catch(() => null);
  if (!verified || verified.expired || verified.invalidSignature || verified.invalidSolution || !verified.verified) {
    return context.json({ error: "人机校验未通过，请重试" }, 403);
  }

  const bucket = context.env.WISHES;
  const client = await hash(clientKey(context.req.raw));
  const now = Date.now();
  // 限流：R2 list 是最终一致的，数不到刚写入的对象，改用独立的计数器对象。
  const counterKey = "wishes/counter/" + client + ".json";
  const windowStart = Math.floor(now / (WINDOW_SECONDS * 1000));
  const counter = await bucket.get(counterKey);
  const state = counter ? ((await counter.json()) as { w?: number; n?: number }) : {};
  const used = state.w === windowStart ? (state.n ?? 0) : 0;
  if (used >= MAX_REPORTS_PER_WINDOW) {
    return context.json({ error: "提交过于频繁，请稍后再试" }, 429);
  }

  const wish: Wish = {
    title: body.title.trim(),
    note: (body.note ?? "").slice(0, 500),
    at: Math.floor(now / 1000),
  };
  // 配了 Supabase 就真正落库（wish 表），R2 仍写一份做离线备份与限流计数。
  // D1 日写入额度已用在十万册目录导入，所以许愿从来不走 D1。
  const api = rest(context.env);
  if (api) {
    // 纯 insert：anon 没有 select 权限，带 return=representation 会 401。
    const saved = await restWrite(api.base + "/wish", { title: wish.title, note: wish.note, client }, api.headers);
    if (!saved) console.error("wish insert failed on postgres, fell back to R2 only");
  }
  const suffix = now + "-" + Math.random().toString(36).slice(2, 8);
  const metadata = { httpMetadata: { contentType: "application/json" } };
  await Promise.all([
    bucket.put(counterKey, JSON.stringify({ w: windowStart, n: used + 1 }), metadata),
    bucket.put("wishes/client/" + client + "/" + suffix + ".json", JSON.stringify(wish), metadata),
    bucket.put(feedKey(now, client.slice(0, 8) + "-" + suffix), JSON.stringify(wish), metadata),
  ]);

  return context.json({ ok: true });
};

app.post("/request", async (context) => {
  try {
    return await handleRequest(context);
  } catch (error) {
    const message = error instanceof Error ? error.name + ": " + error.message : String(error);
    console.error("request failed", message);
    return context.json({ error: "提交失败", detail: message }, 500);
  }
});

app.get("/requests", async (context) => {
  const api = rest(context.env);
  if (api) {
    const rows = await restJson<{ title: string; note: string; created_at: string }[]>(
      api.base + "/wish_public?select=title,note,created_at&order=created_at.desc&limit=20",
      { method: "GET" },
      api.headers,
    );
    if (rows) {
      return context.json({
        items: rows.map((item) => ({
          title: item.title,
          note: item.note,
          created_at: Math.floor(Date.parse(item.created_at) / 1000),
        })),
        backend: "postgres",
      });
    }
  }
  const wishes = await readFeed(context.env.WISHES, 20);
  return context.json({
    items: wishes.map((wish) => ({ title: wish.title, note: wish.note, created_at: wish.at })),
    backend: "r2",
  });
});
// ---------- 收件箱：读取 moji-mail Worker 落进 R2 的邮件 ----------

type StoredMail = {
  from: string;
  to: string;
  subject: string;
  received_at: number;
  size: number;
  truncated: boolean;
  text: string;
};

app.get("/inbox", async (context) => {
  const limit = Math.min(30, Math.max(1, Number.parseInt(context.req.query("limit") ?? "12", 10) || 12));
  const listed = await context.env.WISHES.list({ prefix: "mail/inbox/", limit });
  const mails = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await context.env.WISHES.get(object.key);
      if (!stored) return null;
      const record = (await stored.json()) as StoredMail;
      return {
        key: object.key.slice("mail/inbox/".length),
        from: record.from,
        to: record.to,
        subject: record.subject,
        received_at: record.received_at,
        size: record.size,
        preview: (record.text ?? "").slice(0, 400),
      };
    }),
  );
  return context.json({ items: mails.filter(Boolean) });
});

app.get("/inbox/:name", async (context) => {
  const name = context.req.param("name");
  // 只接受 R2 键的文件名部分，避免路径穿越
  if (!/^[0-9]{14}-[0-9a-f]{8}\.json$/.test(name)) {
    return context.json({ error: "not found" }, 404);
  }
  const stored = await context.env.WISHES.get("mail/inbox/" + name);
  if (!stored) return context.json({ error: "not found" }, 404);
  return context.json(await stored.json());
});

// ---------- 邮箱别名自助管理：catch-all 已指向 moji-mail Worker，任意别名都能收信 ----------

const ALIAS_NAME = /^[a-z0-9][a-z0-9._-]{1,29}$/;

type Alias = { name: string; address: string; label: string; created_at: number };

const aliasKey = (name: string): string => "mail/aliases/" + name + ".json";

const readAliases = async (bucket: R2Bucket): Promise<Alias[]> => {
  const listed = await bucket.list({ prefix: "mail/aliases/", limit: 100 });
  const items = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await bucket.get(object.key);
      return stored ? ((await stored.json()) as Alias) : null;
    }),
  );
  return items
    .filter((item): item is Alias => Boolean(item))
    .sort((left, right) => left.address.localeCompare(right.address));
};

app.get("/aliases", async (context) => {
  const alias = await readAliases(context.env.WISHES);
  return context.json({ items: alias, domain: "lilyco42.top", catch_all: true });
});

app.post("/alias", async (context) => {
  const body = (await context.req.json().catch(() => null)) as { name?: string; label?: string } | null;
  const name = (body?.name ?? "").trim().toLowerCase();
  if (!ALIAS_NAME.test(name)) {
    return context.json({ error: "别名只能是 2–30 位小写字母、数字、点、下划线或连字符" }, 400);
  }
  const bucket = context.env.WISHES;
  const key = aliasKey(name);
  const existing = await bucket.head(key);
  if (existing) return context.json({ error: "这个别名已经存在" }, 409);
  const record: Alias = {
    name,
    address: name + "@lilyco42.top",
    label: (body?.label ?? "").trim().slice(0, 60),
    created_at: Math.floor(Date.now() / 1000),
  };
  await bucket.put(key, JSON.stringify(record), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return context.json({ ok: true, item: record });
});

app.delete("/alias/:name", async (context) => {
  const name = context.req.param("name").toLowerCase();
  if (!ALIAS_NAME.test(name)) return context.json({ error: "not found" }, 404);
  const bucket = context.env.WISHES;
  const existing = await bucket.head(aliasKey(name));
  if (!existing) return context.json({ error: "not found" }, 404);
  await bucket.delete(aliasKey(name));
  return context.json({ ok: true });
});

// ---------- 在线试读：Weeb Central（主源）+ MangaDex（兜底） ----------
// MangaDex 只有同人/授权试读，商业长篇（进击的巨人、海贼王、芙莉莲……）基本是空的，
// 所以在线试读的主源是 weebcentral.com：
//   · /search/data                        标题搜索（HTML）
//   · /series/<id>/full-chapter-list      全量章节表（HTML，海贼王 1201 条，倒序）
//   · /chapters/<id>/images               单话页图（HTML，图在 scans-hot / official CDN）
// 章节 id 是 26 位 Crockford base32（ULID）。为了让 /api/md/chapter/<id> 这种单段路由
// 同时表达「哪部作品 + 哪一话」，把两者拼成 token：wc_<seriesId>_<chapterId>。
// 页图仍然由本 Worker 代理一层：绕过上游防盗链与跨域抖动，边缘 immutable 缓存。
const WC_ORIGIN = "https://weebcentral.com";
const WC_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

type WcHit = { seriesId: string; slug: string; title: string };

const decodeEntities = (value: string): string =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)));

// 上游偶尔 429/5xx（并发一高就限流），重试两次再放弃；Sec-Fetch-* 与 Referer
// 让请求更像一次真实翻页，减少被 Cloudflare 挑战的概率。
const wcFetch = async (path: string, attempt = 0): Promise<string | null> => {
  try {
    const res = await fetch(WC_ORIGIN + path, {
      headers: {
        "User-Agent": WC_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: WC_ORIGIN + "/",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "same-origin",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        return wcFetch(path, attempt + 1);
      }
      console.error("weebcentral", res.status, path);
      return null;
    }
    return await res.text();
  } catch (error) {
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      return wcFetch(path, attempt + 1);
    }
    console.error("weebcentral failed", path, String(error));
    return null;
  }
};

const wcToken = (seriesId: string, chapterId: string): string => "wc_" + seriesId + "_" + chapterId;
const isWcToken = (value: string): boolean => value.startsWith("wc_");
const parseWcToken = (token: string): { seriesId: string; chapterId: string } | null => {
  if (!isWcToken(token)) return null;
  const parts = token.split("_");
  if (parts.length !== 3) return null;
  const [, seriesId, chapterId] = parts;
  if (!seriesId || !chapterId || !ULID.test(seriesId) || !ULID.test(chapterId)) return null;
  return { seriesId, chapterId };
};

// 目录里的标题常带副标题（"Food Wars: Shokugeki no Soma"、"Re:Zero - Starting Life..."），
// 上游只认主标题；把冒号/破折号/括号之后的部分也单独搜一遍。
const wcQueries = (query: string): string[] => {
  const base = query.trim().replace(/\s+/g, " ");
  const out: string[] = [];
  const push = (value: string) => {
    const term = value.trim().replace(/\s+/g, " ");
    if (term.length < 2) return;
    if (out.some((item) => item.toLowerCase() === term.toLowerCase())) return;
    out.push(term);
  };
  // 上游的搜索索引认的是它自己的标题写法，而目录标题来自 Kitsu/MangaDex，
  // 两者在标点与副标题上差得很远，所以按「越接近原写法越先试」排一串变体：
  //   "Tokyo Ghoul:re"            → "Tokyo Ghoul re"（上游写作 Toukyou Kushure）
  //   "Food Wars: Shokugeki no Soma" → "Food Wars" / "Shokugeki no Soma"
  //   "Komi Can't Communicate"    → "Komi"
  push(base);
  const colonSpace = base.replace(/[:：]/g, " ");
  push(colonSpace);
  const head = base.split(/[:：]|\s[-–—]\s|\(/)[0] ?? "";
  if (head && head !== base) push(head);
  const noParen = base.replace(/\([^)]*\)/g, "").trim();
  if (noParen && noParen !== base) push(noParen);
  const words = (head || base)
    .replace(/[!?！？,，]+$/, "")
    .split(" ")
    .map((word) => word.replace(/^["'“”]+|["'“”]+$/g, ""))
    .filter(Boolean);
  // 首词（"Komi Can't Communicate" → "Komi"）
  if (words[0] && words[0].length >= 3) push(words[0]!);
  // 最长的词（"Uzumaki Spiral into Horror" → "Uzumaki"）
  const longest = words
    .map((word) => word.replace(/[^\p{L}\p{N}'-]/gu, ""))
    .filter((word) => word.length >= 5 && !/^(about|after|before|seven|series|story|world|communicate)$/i.test(word))
    .sort((a, b) => b.length - a.length)[0];
  if (longest) {
    push(longest.replace(/-/g, " "));
    push(longest.split("-")[0] ?? "");
    push(longest);
  }
  // 逐词砍尾："Fairy Tail Plus" → "Fairy Tail"、"Naruto Ninden Series" → "Naruto Ninden" → "Naruto"。
  for (let size = words.length - 1; size >= 2; size -= 1) push(words.slice(0, size).join(" "));
  return out.slice(0, 8);
};

const wcSearch = async (query: string): Promise<WcHit[]> => {
  const term = query.trim();
  if (term.length < 2) return [];
  const cacheKey = new Request("https://moji.internal/wc-search/" + encodeURIComponent(term.toLowerCase()));
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as WcHit[];
  const html = await wcFetch(
    "/search/data?author=&text=" +
      encodeURIComponent(term) +
      "&sort=Best+Match&order=Descending&official=Any&display_mode=Minimal+Display",
  );
  if (!html) return [];
  const hits: WcHit[] = [];
  const re =
    /<a href="https:\/\/weebcentral\.com\/series\/([A-Z0-9]{26})\/([^"]+)"[\s\S]{0,400}?<h2[^>]*>([\s\S]*?)<\/h2>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) && hits.length < 12) {
    const seriesId = match[1]!;
    if (hits.some((hit) => hit.seriesId === seriesId)) continue;
    hits.push({
      seriesId,
      slug: match[2]!,
      title: decodeEntities(match[3]!.replace(/<[^>]+>/g, "").trim()),
    });
  }
  if (hits.length) {
    await caches.default.put(
      cacheKey,
      new Response(JSON.stringify(hits), {
        headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
      }),
    );
  }
  return hits;
};

// 作品元信息：封面（og:image）与作者。目录里的 kitsu 条目常常没有封面，
// 用上游封面补齐，作品页才不至于是一块灰底。
type WcMeta = { title: string; cover: string; author: string };

const wcSeriesMeta = async (seriesId: string): Promise<WcMeta | null> => {
  if (!ULID.test(seriesId)) return null;
  const cacheKey = new Request("https://moji.internal/wc-meta/" + seriesId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as WcMeta;
  const html = await wcFetch("/series/" + seriesId);
  if (!html) return null;
  const cover = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? "";
  const rawTitle = html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "";
  const author = html.match(/Author\(s\):\s*<\/strong>[\s\S]{0,400}?<a [^>]*>([^<]+)<\/a>/)?.[1] ?? "";
  const meta: WcMeta = {
    title: decodeEntities(rawTitle.replace(/\s*\|\s*Weeb Central\s*$/, "")),
    cover: cover ? "/api/md/img/" + encodeWcImage(cover) : "",
    author: decodeEntities(author.trim()),
  };
  await caches.default.put(
    cacheKey,
    new Response(JSON.stringify(meta), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" },
    }),
  );
  return meta;
};

const encodeWcImage = (url: string): string =>
  "u_" + btoa(url).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

const chapterNumberOf = (label: string): number | null => {
  const match = label.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
};

// 章节表倒序（最新在前）→ 统一升序，第 1 话在最前，prev/next 才符合直觉。
// 海贼王 1201 话的 HTML 有 2 MB，按 seriesId 在边缘缓存 6 小时。
const wcChapters = async (seriesId: string): Promise<MdChapter[]> => {
  if (!ULID.test(seriesId)) return [];
  const cacheKey = new Request("https://moji.internal/wc-chapters/" + seriesId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as MdChapter[];
  const html = await wcFetch("/series/" + seriesId + "/full-chapter-list");
  if (!html) return [];
  const rows: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  const re = /<a href="\/chapters\/([A-Z0-9]{26})"[\s\S]{0,1200}?<span class="">([^<]*)<\/span>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const id = match[1]!;
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({ id, label: decodeEntities(match[2]!.trim()) });
  }
  if (!rows.length) return [];
  const out: MdChapter[] = rows
    .slice()
    .reverse()
    .map((row) => {
      const number = chapterNumberOf(row.label);
      return {
        id: wcToken(seriesId, row.id),
        chapter: number === null ? null : String(number),
        volume: null,
        title: number === null ? row.label || null : null,
        lang: "raw",
        pages: 0,
      };
    });
  await caches.default.put(
    cacheKey,
    new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=21600" },
    }),
  );
  return out;
};

// 单话页图原始 URL 列表，按 chapterId 缓存 6 小时（一话只回源一次）。
const wcImages = async (chapterId: string): Promise<string[]> => {
  if (!ULID.test(chapterId)) return [];
  const cacheKey = new Request("https://moji.internal/wc-images/" + chapterId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as string[];
  const html = await wcFetch("/chapters/" + chapterId + "/images?is_prev=False");
  if (!html) return [];
  const out: string[] = [];
  const re = /<img[^>]+src="(https?:\/\/[^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const src = decodeEntities(match[1]!);
    if (src.includes("/static/images/")) continue;
    out.push(src);
  }
  if (!out.length) return [];
  await caches.default.put(
    cacheKey,
    new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=21600" },
    }),
  );
  return out;
};

// ---------- 在线试读：MangaDex（兜底） ----------
// 目录里 45,105 部是 mangadex 来源（id 形如 mangadex-<uuid>），kitsu 来源按标题反查 MangaDex 也能命中一部分。
// 章节走 /at-home/server 拿 CDN 直链，图片再由本 Worker 代理一层。
// 注意：MangaDex 的 translatedLanguage 只接受 ^[a-z]{2}(-[a-z]{2})?$，
// 之前写成 zh-hans / zh-hant 会让整个 feed 请求 400 validation_exception → 章节永远空。
const MD_API = "https://api.mangadex.org";
const MD_LANGS = ["zh", "zh-hk", "zh-tw", "en", "ja", "ko"];

type MdChapter = {
  id: string;
  chapter: string | null;
  volume: string | null;
  title: string | null;
  lang: string;
  pages: number;
  external: string | null;
};

const mdGet = async <T>(path: string): Promise<T | null> => {
  try {
    const res = await fetch(MD_API + path, {
      headers: { "User-Agent": "moji-site/1.0 (manga catalog reader)", Accept: "application/json" },
    });
    if (!res.ok) {
      console.error("mangadex", res.status, path);
      return null;
    }
    return (await res.json()) as T;
  } catch (error) {
    console.error("mangadex failed", path, String(error));
    return null;
  }
};

const mdChapterOf = (item: any): MdChapter => {
  const a = item?.attributes ?? {};
  return {
    id: String(item?.id ?? ""),
    chapter: a.chapter ?? null,
    volume: a.volume ?? null,
    title: a.title ?? null,
    lang: a.translatedLanguage ?? "",
    pages: Number(a.pages ?? 0),
    external: a.externalUrl ?? null,
  };
};

// 本地目录 id → MangaDex manga uuid；不是 mangadex 来源就按标题反查。
const resolveManga = async (id: string, title: string): Promise<string | null> => {
  if (id.startsWith("mangadex-")) return id.slice("mangadex-".length);
  const trimmed = title.trim();
  if (trimmed.length < 2) return null;
  const search = await mdGet<{ data: any[] }>(
    "/manga?limit=6&hasAvailableChapters=true&order[relevance]=desc&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&title=" +
      encodeURIComponent(trimmed),
  );
  const list = search?.data ?? [];
  if (!list.length) return null;
  const needle = trimmed.toLowerCase();
  const exact = list.find((manga) => {
    const titles = [manga?.attributes?.title ?? {}, ...(manga?.attributes?.altTitles ?? [])]
      .flatMap((entry) => Object.values(entry as Record<string, string>))
      .map((value) => String(value).toLowerCase());
    return titles.includes(needle);
  });
  return String((exact ?? list[0]).id);
};

const chapterFeed = async (mangaId: string): Promise<MdChapter[]> => {
  const order = MD_LANGS.map((lang) => "translatedLanguage[]=" + lang).join("&");
  const payload = await mdGet<{ data: any[] }>(
    "/manga/" + mangaId + "/feed?limit=500&includeExternalUrl=0&order[volume]=asc&order[chapter]=asc&" + order,
  );
  const rows = (payload?.data ?? []).map(mdChapterOf).filter((row) => row.id && !row.external);
  // 同一话有多种语言时保留语言优先级最高的一份（MD_LANGS 顺序即优先级）。
  const seen = new Set<string>();
  const out: MdChapter[] = [];
  for (const lang of MD_LANGS) {
    for (const row of rows) {
      if (row.lang !== lang) continue;
      const key = (row.volume ?? "") + "#" + (row.chapter ?? row.id);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
  }
  return out;
};

const mdImageProxy = (chapterId: string, file: string): string =>
  "/api/md/img/" + encodeURIComponent(chapterId) + "/" + encodeURIComponent(file);

// at-home 结果按章节缓存：一个章节 40 页只回源一次。
const atHome = async (chapterId: string): Promise<{ baseUrl: string; hash: string; files: string[] } | null> => {
  const cached = await caches.default.match("https://moji.internal/at-home/" + chapterId);
  if (cached) return (await cached.json()) as { baseUrl: string; hash: string; files: string[] };
  const payload = await mdGet<{ baseUrl: string; chapter: { hash: string; data: string[] } }>(
    "/at-home/server/" + chapterId,
  );
  if (!payload?.baseUrl || !payload.chapter?.hash) return null;
  const value = { baseUrl: payload.baseUrl, hash: payload.chapter.hash, files: payload.chapter.data ?? [] };
  await caches.default.put(
    "https://moji.internal/at-home/" + chapterId,
    new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }),
  );
  return value;
};

// 页图代理 token：u_<base64url(upstream url)>，由 /api/md/img/<token> 直出。
const wcImageProxy = (url: string): string => "/api/md/img/" + encodeWcImage(url);

const decodeImageToken = (token: string): string | null => {
  if (!token.startsWith("u_")) return null;
  try {
    const base64 = token.slice(2).replace(/-/g, "+").replace(/_/g, "/");
    const url = atob(base64);
    return /^https?:\/\//.test(url) ? url : null;
  } catch {
    return null;
  }
};

app.get("/md/find", async (context) => {
  const id = (context.req.query("id") ?? "").trim();
  const title = (context.req.query("title") ?? "").trim();
  // 主源：Weeb Central（商业长篇只有这里有）。标题先过一遍中文别名映射，
  // 所以「进击的巨人」「葬送的芙莉莲」也能落到 Attack on Titan / Frieren。
  const queries: string[] = [];
  for (const candidate of [canonicalQuery(title), title]) {
    const value = candidate.trim();
    if (value.length < 2) continue;
    if (queries.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
    queries.push(value);
  }
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
  const tokens = (value: string) =>
    value
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((word) => word.length >= 2);
  // 首词必须是真的第一个词（"To LOVE-Ru Darkness" 的首词是 to，不是 love），
  // 否则 "Love is an Illusion!" 会指到它。
  const firstToken = (value: string) => tokens(value)[0] ?? "";
  const baseTitle = canonicalQuery(title) || title;
  const wanted = normalize(baseTitle);
  const wantedHead = firstToken(baseTitle);
  const wantedTokens = tokens(baseTitle);
  // 罗马字拼法常有出入（Bungou / Bungo），首词差一个字母以内算同一个词。
  const editWithin = (a: string, b: string, limit: number): boolean => {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > limit) return false;
    let i = 0;
    let j = 0;
    let diff = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        i += 1;
        j += 1;
        continue;
      }
      diff += 1;
      if (diff > limit) return false;
      if (a.length > b.length) i += 1;
      else if (a.length < b.length) j += 1;
      else {
        i += 1;
        j += 1;
      }
    }
    return diff + (a.length - i) + (b.length - j) <= limit;
  };
  // 0 完全同名 / 1 互为前缀（"Fairy Tail Plus" → "Fairy Tail"、"Magi: The Labyrinth of Magic" → "Magi"）/
  // 2 首词相同或只差一个字母（"Bungou Stray Dogs" → "Bungo Stray Dogs"）/
  // 3 只沾边 —— 一律丢弃：把「Love is an Illusion!」指到 Nisekoi、
  // 把「Something About Us」指到「No, you na.」，比显示「暂无」更糟。
  const titleScore = (hit: string): number => {
    const name = normalize(hit);
    if (!name) return 3;
    if (name === wanted) return 0;
    if (name.startsWith(wanted) || wanted.startsWith(name)) return 1;
    const head = firstToken(hit);
    // 别名差异极大但共有一个长专名（"Please don't bully me, Nagatoro" → "Don't Toy With Me, Miss Nagatoro"）：
    // 只认长度 ≥ 6 且不是通用词的共同词，否则 "Love Song for Illusion" 会冒充 "Love is an Illusion!"。
    // 只在「查询本身就是一个专名」时启用（"Nagatoro" → "Don't Toy With Me, Miss Nagatoro"）；
    // 多词标题一旦放行共同词，"Love is an Illusion!" 会被 "Love Song for Illusion" 顶替。
    const common = tokens(hit).filter((word) => word.length >= 6 && !STOP_TOKENS.has(word) && wantedTokens.includes(word));
    if (common.length && wantedTokens.length === 1) return 2;
    if (!wantedHead || !head) return 3;
    if (!editWithin(head, wantedHead, 1)) return 3;
    // 首词对上之后，剩下的词还得有一边完整包含另一边，
    // 免得 "Wolf Children: Ame & Yuki" 被塞成 "Wolf Children: Rain and Snow"。
    const restA = tokens(hit).slice(1);
    const restB = tokens(baseTitle).slice(1);
    const [short, long] = restA.length <= restB.length ? [restA, restB] : [restB, restA];
    if (!short.length) return 2;
    return short.every((word) => long.includes(word)) ? 2 : 3;
  };
  // 变体是按「越接近原写法越先试」排的，但上游标题本身可能带不同标点/副标题，
  // 所以不取第一个能查到章节的，而是按标题相似度打分，取分最高的那个；
  // 拿到完全匹配（归一化后相等）就提前收工，避免一路打穿 8 个变体。
  let best: { hit: WcHit; chapters: MdChapter[]; score: number; variant: number } | null = null;
  let budget = 9;
  search: for (const query of queries) {
    const variants = wcQueries(query);
    for (let vi = 0; vi < variants.length; vi += 1) {
      if (budget <= 0) break search;
      const term = variants[vi]!;
      const hits = await wcSearch(term);
      if (!hits.length) continue;
      const ranked = hits
        .map((hit, order) => ({ hit, order, score: titleScore(hit.title) }))
        .filter((row) => row.score < 3)
        .sort((a, b) => a.score - b.score || a.order - b.order)
        .slice(0, 2);
      for (const { hit, score } of ranked) {
        if (best && score >= best.score) continue;
        if (budget <= 0) break search;
        budget -= 1;
        const chapters = await wcChapters(hit.seriesId);
        if (!chapters.length) continue;
        best = { hit, chapters, score, variant: vi };
        if (score === 0) break search;
      }
    }
  }
  if (best) {
    const meta = await wcSeriesMeta(best.hit.seriesId);
    return context.json({
      mangaId: best.hit.seriesId,
      title: best.hit.title,
      cover: meta?.cover ?? "",
      author: meta?.author ?? "",
      source: "weebcentral",
      // 不是完全同名（"Fairy Tail Plus" → "Fairy Tail"、"Something About Us" →
      // "Something's Wrong With Us"）时标成近似，前端会写明命中的是哪一部。
      approx: best.score > 0,
      chapters: best.chapters,
      total: best.chapters.length,
    });
  }
  // 兜底：MangaDex
  const mangaId = await resolveManga(id, title);
  if (!mangaId) return context.json({ error: "not found", mangaId: null }, 404);
  const chapters = await chapterFeed(mangaId);
  return context.json({ mangaId, title: "", source: "mangadex", chapters, total: chapters.length });
});

app.get("/md/series/:mangaId", async (context) => {
  const mangaId = context.req.param("mangaId");
  if (ULID.test(mangaId)) {
    const chapters = await wcChapters(mangaId);
    return context.json({ mangaId, source: "weebcentral", chapters, total: chapters.length });
  }
  const chapters = await chapterFeed(mangaId);
  if (!chapters.length) return context.json({ mangaId, chapters: [], total: 0 });
  return context.json({ mangaId, chapters, total: chapters.length });
});

app.get("/md/chapter/:chapterId", async (context) => {
  const chapterId = context.req.param("chapterId");

  // Weeb Central：token = wc_<seriesId>_<chapterId>
  const wc = parseWcToken(chapterId);
  if (wc) {
    const files = await wcImages(wc.chapterId);
    if (!files.length) return context.json({ error: "no pages" }, 404);
    const siblings = await wcChapters(wc.seriesId);
    const token = wcToken(wc.seriesId, wc.chapterId);
    const index = siblings.findIndex((row) => row.id === token);
    const current = index >= 0 ? siblings[index]! : null;
    return context.json({
      mangaId: wc.seriesId,
      mangaTitle: "",
      chapter: current?.chapter ?? null,
      volume: null,
      title: current?.title ?? null,
      lang: "raw",
      pages: files.map((url) => wcImageProxy(url)),
      prev: index > 0 ? siblings[index - 1]!.id : null,
      next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1]!.id : null,
      total: siblings.length,
      index,
      source: "weebcentral",
    });
  }

  const info = await mdGet<{ data: any }>("/chapter/" + chapterId + "?includes[]=manga");
  const server = await atHome(chapterId);
  if (!server) return context.json({ error: "no pages" }, 404);
  const mangaRel = (info?.data?.relationships ?? []).find((rel: any) => rel.type === "manga");
  const mangaId = mangaRel?.id ? String(mangaRel.id) : "";
  const attrs = info?.data?.attributes ?? {};
  const siblings = mangaId ? await chapterFeed(mangaId) : [];
  const index = siblings.findIndex((row) => row.id === chapterId);
  const mangaTitle =
    (mangaRel?.attributes?.title as Record<string, string> | undefined)?.["en"] ??
    Object.values((mangaRel?.attributes?.title ?? {}) as Record<string, string>)[0] ??
    "";
  return context.json({
    mangaId,
    mangaTitle,
    chapter: attrs.chapter ?? null,
    volume: attrs.volume ?? null,
    title: attrs.title ?? null,
    lang: attrs.translatedLanguage ?? "",
    pages: server.files.map((file) => mdImageProxy(chapterId, file)),
    prev: index > 0 ? siblings[index - 1]!.id : null,
    next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1]!.id : null,
    total: siblings.length,
    index,
    source: "mangadex",
  });
});

// 页图代理：/api/md/img/u_<base64url>（Weeb Central）或 /api/md/img/<mdChapterId>/<file>（MangaDex）。
app.get("/md/img/:chapterId/:file?", async (context) => {
  const chapterId = context.req.param("chapterId");
  const file = context.req.param("file");
  const upstreamUrl = decodeImageToken(chapterId);
  if (upstreamUrl) {
    const cacheKey = new Request("https://moji.internal/wc-img/" + chapterId);
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
    const res = await fetch(upstreamUrl, {
      headers: { "User-Agent": WC_UA, Referer: WC_ORIGIN + "/" },
    });
    if (!res.ok) return context.json({ error: "upstream " + res.status }, 502);
    const out = new Response(res.body, {
      headers: {
        "content-type": res.headers.get("content-type") ?? "image/png",
        "cache-control": "public, max-age=31536000, immutable",
        "access-control-allow-origin": "*",
      },
    });
    await caches.default.put(cacheKey, out.clone());
    return out;
  }
  if (!file) return context.json({ error: "bad request" }, 400);
  const server = await atHome(chapterId);
  if (!server) return context.json({ error: "no pages" }, 404);
  const upstream = server.baseUrl + "/data/" + server.hash + "/" + file;
  const cacheKey = new Request("https://moji.internal/md-img/" + chapterId + "/" + file);
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;
  const res = await fetch(upstream, {
    headers: { "User-Agent": "moji-site/1.0 (manga catalog reader)", Referer: "https://mangadex.org/" },
  });
  if (!res.ok) return context.json({ error: "upstream " + res.status }, 502);
  const out = new Response(res.body, {
    headers: {
      "content-type": res.headers.get("content-type") ?? "image/jpeg",
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*",
    },
  });
  await caches.default.put(cacheKey, out.clone());
  return out;
});

export const onRequest = handle(app);