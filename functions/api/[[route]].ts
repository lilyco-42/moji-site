import { createLilycoIssuer } from "./_lib/lilyco-issuer";
import sourceTitles from "../../shared/search-source-titles.json" with { type: "json" };
import {normalizeSearchText,searchWords,respectsMixedSearch} from "../../shared/search-text.ts";
import {readableAliasRows} from "../../shared/readable-search.ts";
import queryAliases from "../../shared/search-aliases.json" with { type: "json" };
import aliasCatalogue from "../../shared/search-alias-catalogue.json" with { type: "json" };
import { verifiedKitsuCover } from "../../shared/kitsu-cover.ts";
import { fetchCoverSource, coverIdentifier, kitsuCover, mangaDexArtwork, safeManwaCover } from "./_lib/catalog-cover";
import { keepSearchCovers, softDeadline, sufficientLocal } from "./_lib/search-deadline";
import { openSocialPostgres } from "./_lib/social-postgres";
import type { MiddlewareHandler } from "hono";
import { createAuthRoutes } from "./_lib/social-auth";
import { createAdminRoutes } from "./_lib/social-admin";
import { recommendationRoutes } from "./_lib/recommendations";
import { developerMangaApiRoutes, membershipRoutes } from "./_lib/membership";
import { unifiedWalletRoutes } from "./_lib/unified-wallet";
import { readSiteQuota } from "./_lib/site-quota";
import { socialRoutes } from "./_lib/social";
import { getArchiveWeek, getSocialRank } from "./_lib/social-rank";
import { Hono, type Context as HonoContext } from "hono";
import { handle } from "hono/cloudflare-pages";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";
import { memoGet, memoOnce, memoSet } from "./_lib/memo";
import { withEdgeCache } from "./_lib/edge";
import { fetchWithRetry, isFailure } from "./_lib/upstream";
import {
  anagramScan,
  escapeRegExp,
  mwFullCoverUrl,
  mwFullLineAt,
  mwFullPosition,
  mwFullTitle,
  parseMwFullIndex,
  parseMwTagIndex,
  type MwFullIndex,
} from "./_lib/manwa-full";
import {
  CATALOG_CACHE_SECONDS,
  FIND_CHAPTER_BUDGET,
  FIND_PROBE_CONCURRENCY,
  FIND_SEARCH_VARIANTS,
  SEARCH_DB_TIMEOUT_MS,
  SEARCH_OPTIONAL_LIVE_MS,
  TRENDING_DB_TIMEOUT_MS,
} from "./_lib/config";

type Bindings = {
  DB: D1Database;
  WISHES: R2Bucket;
  // Pages 自己的静态资产（dist/），D1 打满时用来直接读 /search/*.json 分片。
  ASSETS: { fetch: (input: Request) => Promise<Response> };
  // 可选：指向 Supabase（或任何 PostgREST）的 REST 基址，例如 https://<ref>.supabase.co/rest/v1。
  // 配了就优先走 Postgres，D1 只作为兜底；两个都没配也不会启动失败。
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  MOJI_SOCIAL_DATABASE_URL?: string;
  MOJI_SOCIAL_HYPERDRIVE?: Hyperdrive;
  MOJI_SOCIAL_DB_LOCAL_DEV?: string;
  LILYCO_ACCOUNT_ENABLED?: string;
  MOJI_CATALOG_DB?: D1Database;
  STATIC_CATALOG_SEARCH?: string;
  MOJI_MODERATION_ENABLED?: string;
  MOJI_ADMIN_USER_ID?: string;
  AFDIAN_USER_ID?: string;
  AFDIAN_TOKEN?: string;
  AFDIAN_CREATOR_SLUG?: string;
  AFDIAN_PLAN_URL?: string;
  CLOUDFLARE_ANALYTICS_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CF_DAILY_QUOTA_LIMIT?: string;
};
// 之前用 Parameters<Parameters<App["post"]>[1]>[0] 反推上下文类型，
// Hono 升级后 post 的重载变多，反推出来是 never，整份文件全红。直接用官方 Context 泛型。
type Context = HonoContext<{ Bindings: Bindings }>;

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

// D1 在额度打满或冷启动时会挂住十几秒，直接把 Worker 拖到 CPU 上限。
// 超过预算就按失败处理，让上层落到静态分片 —— 用户至少还能搜到东西。
// D1 熔断：日读额度打满（code 7500）时每个请求都去撞一次墙，白等 1.5 s 再回落。
// 一旦判定不可用，60 秒内直接走静态分片，不再尝试。
const DB_DOWN_KEY = "db:down";
const dbDown = (): boolean => memoGet<boolean>(DB_DOWN_KEY) === true;
const tripDb = (reason: string): void => {
  memoSet(DB_DOWN_KEY, true, 60);
  console.error(JSON.stringify({ at: "db-breaker", open: true, reason: reason.slice(0, 160) }));
};

const withTimeout = async <T>(task: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label + " timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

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

// 漫蛙侧的「同书异名」：上游用的是汉化组/台版译名，用户打的是大陆通行译名。
// 这张表只做中文→中文的改写，查完仍走漫蛙（英文源里没有这些名字）。
const MW_ALIASES: Record<string, string> = {
  龙珠: "七龙珠",
  七龍珠: "七龙珠",
  五等分的新娘: "五等分的花嫁",
  五等分新娘: "五等分的花嫁",
  东京喰种: "东京食尸鬼",
  東京喰種: "东京食尸鬼",
  "re:从零开始": "Re:从零开始的异世界生活",
  "re：从零开始": "Re:从零开始的异世界生活",
  从零开始的异世界生活: "Re:从零开始的异世界生活",
  排球少年: "排球少年！！",
  // 港译「数码暴龙」= 台译「数码宝贝」，漫蛙上按后者收录。
  数码暴龙: "数码宝贝",
  數碼暴龍: "数码宝贝",
  哆啦a梦: "哆啦A梦",
};

// 这些作品漫蛙上**只有**分篇/同人/图集，正传只在 Weeb Central 有。
// 实测依据见 docs/media-and-deploy.md「中文标题解析」：逐条打过上游搜索，
// 前 10 条里没有任何一条是正传。这类必须先去英文源，查不到再回漫蛙兜底。
const WC_FIRST = new Set([
  "刀剑神域",
  "刀劍神域",
  "哆啦a梦",
  "哆啦A梦",
  "樱桃小丸子",
  "櫻桃小丸子",
  "宠物小精灵",
  "寵物小精靈",
  "神奇宝贝",
  "神奇寶貝",
  "高达",
  "高達",
  "足球小将",
  "足球小將",
]);

const canonicalQuery = (query: string): string => {
  const trimmed = query.trim();
  const aliases: Record<string,string> = queryAliases;
  const key = Object.hasOwn(aliases,trimmed) ? trimmed : trimmed.toLowerCase();
  const normalized = normalizeSearchText(trimmed);
  const mapped = Object.hasOwn(aliases,key) ? aliases[key] : Object.hasOwn(aliases,normalized) ? aliases[normalized] : undefined;
  const external: Record<string,string> = sourceTitles;
  return mapped ?? (Object.hasOwn(external,normalized) ? external[normalized] : undefined) ?? trimmed;
};

const manwaQuery = (query: string): string => {
  const trimmed = query.trim();
  return MW_ALIASES[trimmed] ?? MW_ALIASES[trimmed.toLowerCase()] ?? trimmed;
};

type SeriesRow = {
  id: string;
  title: string;
  year: number | null;
  popularity: number | null;
  cover: string | null;
  source: string;
};

// 前端约定的定长数组：[id, title, year, popularity, cover, source]。
// 显式标成元组，避免下游 entry[0] 被推成 unknown 再到处 as string。
type Row = [string, string, number, number, string, string];

const row = (item: Record<string, unknown>): Row => [
  String(item.id ?? ""),
  String(item.title ?? ""),
  Number(item.year ?? 0),
  Number(item.popularity ?? 0),
  String(item.cover ?? ""),
  String(item.source ?? ""),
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

// 构建时生成目录和词索引，避免未命中缓存的搜索扫描 D1 全表。

type AssetEntry = [string, string, number, number, string, string];

// 分片读一次就挂在 isolate 内存里：a.json 495 KB、cjk.json 1.7 MB，
// 每次请求都 ASSETS.fetch + JSON.parse 是搜索延迟的主要来源。
// 纯文本资产（全量索引是每行一条的 TSV，不是 JSON）。
const assetText = async (context: Context, path: string): Promise<string | null> => {
  const memoKey = "text:" + path;
  const memoized = memoGet<string>(memoKey);
  if (memoized !== null) return memoized;
  try {
    const url = new URL(path, context.req.url);
    const res = await context.env.ASSETS.fetch(new Request(url.toString(), { cf: { cacheTtl: 86400 } }));
    if (!res.ok) return null;
    const value = await res.text();
    memoSet(memoKey, value, 600);
    return value;
  } catch (error) {
    console.error("asset text failed", path, String(error));
    return null;
  }
};

const assetJson = async <T>(context: Context, path: string): Promise<T | null> => {
  const memoKey = "asset:" + path;
  const memoized = memoGet<T>(memoKey);
  if (memoized !== null) return memoized;
  try {
    const url = new URL(path, context.req.url);
    const res = await context.env.ASSETS.fetch(new Request(url.toString(), { cf: { cacheTtl: 86400 } }));
    if (!res.ok) return null;
    const value = (await res.json()) as T;
    memoSet(memoKey, value, 300);
    return value;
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
  const rawTitle = String(entry[1]).toLowerCase();
  const title = rawTitle.includes(needle)?rawTitle:normalizeSearchText(rawTitle);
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

// 合并多路结果并按 id 去重：静态分支原来直接 [...mw, ...items]，同一部作品会被
// 本地快照与上游搜索各塞一次（实测「灌篮高手」第 5、6 条重复）。
// 合并多路结果。以前是「先来的整组排前面」，于是漫蛙组里的
// 「One piece chopp stick」会压过静态目录里的正传「One Piece」。
// 现在按标题与查询词的贴合度重排，同分保持各路原始顺序。
const mergeRows = (groups: Row[][], limit: number, query = ""): Row[] => {
  const out: { row: Row; order: number; rank: number }[] = [];
  const needle = query.trim().toLowerCase();
  for (const entry of keepSearchCovers(groups.flat())) {
      const title = entry[1].toLowerCase();
      const rank = !needle
        ? 1
        : title === needle
          ? 0
          : title.startsWith(needle)
            ? 1
            : title.includes(needle)
              ? 2
              : 3;
      out.push({ row: entry, order: out.length, rank });
  }
  return out
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, limit)
    .map((item) => item.row);
};

const markSearchPartial = (context: Context) => {
  context.header("cache-control", "no-store");
  context.header("x-moji-search-partial", "1");
};

const assetSearch = async (context: Context, query: string, limit: number): Promise<AssetEntry[]> => {
  const needle=normalizeSearchText(query)||query.toLowerCase();
  const home=bucketOf(needle);
  const tokens=searchWords(needle);
  const [homeShard, ...wordIndexes] = await Promise.all([
    assetJson<{ items: AssetEntry[] }>(context, "/search/" + home + ".json"),
    ...tokens.map((token) => assetJson<Record<string, [string, number][]>>(context, "/search/words/" + token[0] + ".json")),
  ]);
  if (homeShard === null || wordIndexes.some(index=>index === null)) markSearchPartial(context);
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
  if (loaded.some(shard=>shard === null)) markSearchPartial(context);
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

app.get("/trending", (context) => {
  const limit = clamp(context.req.query("limit"), 12);
  // 热门榜 5 分钟不变，同一 URL 第二次起直接吃边缘缓存。
  return withEdgeCache(context.req.url, { seconds: 300 }, () => trending(context, limit));
});

const trending = async (context: Context, limit: number) => {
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
  if (context.env.STATIC_CATALOG_SEARCH === "1" || dbDown()) {
    const hot = await assetJson<{ items: AssetEntry[] }>(context, "/search/hot.json");
    return context.json({ items: (hot?.items ?? []).slice(0, limit), backend: "static" });
  }
  try {
    const result = await withTimeout<D1Result<SeriesRow>>(
      context.env.DB.prepare(
        "SELECT id, title, year, popularity, cover, source FROM series WHERE source <> 'readable' ORDER BY popularity DESC LIMIT ?1",
      )
        .bind(limit)
        .all<SeriesRow>(),
      TRENDING_DB_TIMEOUT_MS,
      "trending",
    );
    return context.json({ items: result.results.map(row), backend: "d1" });
  } catch (error) {
    // D1 日读额度打满（code 7500）时不能让首页热门榜变空白：切到静态 hot.json。
    tripDb(String(error));
    const hot = await assetJson<{ items: AssetEntry[] }>(context, "/search/hot.json");
    // hot.json 里已经是 [id, title, year, popularity, cover, source] 数组，直接透出。
    return context.json({ items: (hot?.items ?? []).slice(0, limit), backend: "static" });
  }
};

// 前缀命中优先（人气排序），不足再从 title 中段补齐；可读作品的人气值刻意给高，搜索时排在最前。
// 目录里的十万部是英文/日文标题，中文关键词（"欺妻复欺妻"）在 D1 / 分片里必然 0 命中，
// 所以含中文的查询额外并一路漫蛙实时检索（结果按标题相似度重排，只留真名与近似名）。
const MW_PREFIX = "mw-";
const isMwId = (id: string): boolean => id.startsWith(MW_PREFIX);
const hasCjk = (value: string): boolean => /[\u4e00-\u9fff]/.test(value);

type MwSnapshotItem = { id: number; title: string; author: string; tags: string; status: string; cover: string };
type MwSnapshot = { generated_at?: string; count: number; items: MwSnapshotItem[] };

// 3 MB 的快照只解析一次，之后挂在 isolate 内存里；边缘缓存负责跨 isolate。
const mwSnapshot = async (context: Context): Promise<MwSnapshot | null> =>
  memoOnce<MwSnapshot | null>("mw-snapshot", 600, async () => {
    const snapshot = await assetJson<MwSnapshot>(context, "/manwa.json");
    return snapshot && snapshot.items?.length ? snapshot : null;
  });

// 全量索引（约 17 万部）：/api/cate 只暴露 15,189 部，其余靠按 id 枚举探测后离线落成
// public/manwa-all.txt。这份索引只有 id + 标题 + 封面键，用来「定位」；详情仍回源上游。
const mwFullIndex = async (context: Context): Promise<MwFullIndex | null> =>
  memoOnce<MwFullIndex | null>("mw-full-index", 1800, async () => {
    const text = await assetText(context, "/manwa-all.txt");
    return text ? parseMwFullIndex(text) : null;
  });

// 标签倒排（13 个 UI 标签 → id 列表，约 280 KB）。目录快照只有 1.5 万部，
// 按它筛标签会漏掉九成长尾，所以标签浏览也改走全量索引。
const mwTagIndex = async (context: Context): Promise<Map<string, Int32Array> | null> =>
  memoOnce<Map<string, Int32Array> | null>("mw-tag-index", 1800, async () => {
    const text = await assetText(context, "/manwa-tags.txt");
    return text ? parseMwTagIndex(text) : null;
  });

// 全量索引上的打分：与 mwLocalSearch 同一套规则，只是数据源换成 17 万部、没有作者字段。
//
// 实现要点（前两版都在这里翻过车）：
//   · 上一版逐行 `title.toLowerCase()` 再 `includes`，17 万次小写转换实测 280 ms，
//     叠加在 `/search` 的多路并行里会把 isolate 的 CPU 顶穿，线上表现为随机
//     `Error 1102 Worker exceeded resource limits`。这一版改成「正则扫原串 +
//     二分定位行」：`indexOf`/正则都是原生实现，实测 1.7–2.5 ms。
//   · 同字异序不能靠逐行 `charOverlap`（4 万条候选 × Map 构造 = 55 ms），
//     改成 `anagramScan` 的时间戳表，整轮 4–7 ms。
//   · 命中数上限 2000：宽泛词（`a`、`的`）能匹配上万行，堆进数组再排序就是自找 503。
const FULL_MATCH_CAP = 2_000;

const mwFullSearch = async (context: Context, query: string, limit: number): Promise<ReturnType<typeof row>[]> => {
  const needle = query.trim();
  if (needle.length < 2) return [];
  const index = await mwFullIndex(context);
  if (!index) return [];
  const lowered = needle.toLowerCase();
  const scored = new Map<number, { position: number; score: number; title: string }>();
  const consider = (position: number, score: number) => {
    if (position < 0) return;
    const title = mwFullTitle(index, position);
    if (!title) return;
    const previous = scored.get(position);
    if (previous && previous.score <= score) return;
    scored.set(position, { position, score, title });
  };

  // 一、字面命中：exact 0 / 前缀 1 / 包含 2。
  // 用正则而不是 indexOf 是因为要大小写不敏感又不想复制一份 8 MB 的小写串。
  const pattern = new RegExp(escapeRegExp(needle), "gi");
  let match: RegExpExecArray | null;
  let seen = 0;
  while ((match = pattern.exec(index.text)) !== null) {
    if (seen++ >= FULL_MATCH_CAP) break;
    const offset = match.index;
    const position = mwFullLineAt(index, offset);
    if (position < 0) continue;
    // 命中点必须落在标题字段里：`/en_images/20254/cover/…` 里的数字与月份不该被算作命中。
    if (offset < index.titleStarts[position]! || offset >= index.titleEnds[position]!) continue;
    const title = index.text.slice(index.titleStarts[position]!, index.titleEnds[position]!);
    const titleLower = title.toLowerCase();
    const score = titleLower === lowered ? 0 : titleLower.startsWith(lowered) ? 1 : 2;
    consider(position, score);
  }

  // 二、同字异序：只在含汉字时做，0.999 以上算同名（`欺妻复欺妻` → `欺妻复妻欺`）。
  if (hasCjk(needle)) {
    anagramScan(index, needle, 0.75, (position, overlap) => {
      if (scored.size >= FULL_MATCH_CAP) return;
      consider(position, overlap >= 0.999 ? 1 : 3);
    });
  }

  const rows: { position: number; score: number; title: string }[] = [];
  for (const item of scored.values()) {
    let score = item.score;
    const isExact = item.title.toLowerCase() === lowered;
    if (!isExact && DERIVATIVE.test(item.title)) score += 2;
    score += noisePenalty(needle, item.title);
    if (score < 9) rows.push({ ...item, score });
  }
  // 同分优先标题长度接近查询的：搜「灌篮高手」时正传排在「全国大赛篇」前面。
  const gap = (title: string) => Math.abs(title.length - needle.length);
  rows.sort((a, b) => a.score - b.score || gap(a.title) - gap(b.title) || index.ids[a.position]! - index.ids[b.position]!);
  return rows.slice(0, limit).map(({ position, title }) =>
    row({
      id: MW_PREFIX + index.ids[position]!,
      title,
      year: 0,
      popularity: 0,
      cover: mwCoverProxy(mwFullCoverUrl(index, position)),
      source: "manwa",
    }),
  );
};

// 上游搜索接口只回 20 条、按它自己的相关度排序，长尾作品经常搜不到。
// 本地快照里有全部 15,188 部的标题与作者，先在这里过一遍：
// 完全同名 / 前缀 / 包含 / 字符多重集（同字异序）逐级降分，作者命中排最后。
// 画集/同人/汉化/番外 这类衍生条目：标题里出现就降权，避免压过正传。
const DERIVATIVE = /原画集|画集|设定集|同人|汉化|番外|短篇|合集|总集篇|公式书|外传/;
// 标题以方括号开头的基本都是汉化组/社团命名的同人本（`[5t5汉化][Accel Art] …`）。
const BRACKETED = /^\s*[\[【(（]/;

// 同人本/衍生作的统一降权：顿号串多个 CP 或场景、带 × 配对、标题长到不像书名。
// 本地快照与上游结果都要过这一层，否则「海贼王喜欢肛交、足交的乌塔」会排到剧场版前面。
const noisePenalty = (query: string, candidate: string): number => {
  if (candidate.toLowerCase() === query.toLowerCase()) return 0;
  let penalty = 0;
  if (DERIVATIVE.test(candidate)) penalty += 2;
  if (/、|×|✕/.test(candidate)) penalty += 3;
  if (candidate.length > query.length * 2 + 6) penalty += 3;
  // 查询词只出现在标题中段/末尾＝衍生作特征：
  // 「Passion Fruit(ONE PIECE)」是海贼王同人本，不该压过正传。
  const lowered = candidate.toLowerCase();
  if (lowered.includes(query.toLowerCase()) && !lowered.startsWith(query.toLowerCase())) penalty += 4;
  return penalty;
};

const mwLocalSearch = async (context: Context, query: string, limit: number): Promise<ReturnType<typeof row>[]> => {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return [];
  const snapshot = await mwSnapshot(context);
  if (!snapshot) return [];
  const cjk = hasCjk(query);
  const scored: { item: MwSnapshotItem; score: number }[] = [];
  for (const item of snapshot.items) {
    const title = item.title.toLowerCase();
    let score = 9;
    if (title === needle) score = 0;
    else if (title.startsWith(needle)) score = 1;
    else if (title.includes(needle)) score = 2;
    else if (cjk && charOverlap(query, item.title) >= 0.999) score = 1;
    else if (cjk && charOverlap(query, item.title) >= 0.75) score = 3;
    else if (item.author && item.author.toLowerCase().includes(needle)) score = 4;
    // 衍生品降权：搜「灌篮高手」时原画集、同人本、汉化组改图不该压过正传。
    if (score < 9 && DERIVATIVE.test(item.title) && item.title.toLowerCase() !== needle) score += 2;
    // 同人本特征：顿号串多个 CP/场景、带 × 的配对、或标题长到不像书名
    // （「海贼王喜欢肛交、足交的乌塔(海贼王)」这类）。降权而不是丢弃，
    // 用户真搜这些词时它们仍会出现。
    if (score < 9) score += noisePenalty(query, item.title);
    if (score < 9) scored.push({ item, score });
  }
  // 同分时优先标题更短、更接近查询长度的：搜「灌篮高手」时
  // 「灌篮高手全国大赛篇(全彩版本)」不该压过正传。
  const gap = (item: MwSnapshotItem) => Math.abs(item.title.length - query.length);
  scored.sort((a, b) => a.score - b.score || gap(a.item) - gap(b.item) || a.item.id - b.item.id);
  return scored.slice(0, limit).map(({ item }) =>
    row({
      id: MW_PREFIX + item.id,
      title: item.title,
      year: 0,
      popularity: 0,
      cover: mwCoverProxy(item.cover),
      source: "manwa",
    }),
  );
};

const mwEntries = async (query: string, limit: number): Promise<ReturnType<typeof row>[]> => {
  const hits = await mwSearch(query,true);
  if (!hits.length) return [];
  return hits
    .map((hit, order) => ({ hit, order, score: mwScore(query, hit.title) }))
    .filter((item) => item.score < 9)
    .sort((a, b) => a.score - b.score || b.hit.hits - a.hit.hits || a.order - b.order)
    .slice(0, limit)
    .map(({ hit }) =>
      row({
        id: MW_PREFIX + hit.id,
        title: hit.title,
        year: 0,
        popularity: hit.hits,
        cover: mwCoverProxy(hit.cover),
        source: "manwa",
      }),
    );
};

app.get("/search", (context) => {
  const typed = (context.req.query("q") ?? "").trim();
  // Preserve links shared with the missing character in this title.
  const raw = typed === "葬送的芙莲" ? "葬送的芙莉莲" : normalizeSearchText(typed)||typed;
  const limit = clamp(context.req.query("limit"), 24);
  // 同一个查询 2 分钟内结果稳定：命中边缘缓存后不再回源、不再查 D1、不再解分片。
  // 带 limit 的完整 URL 做 key，不同 limit 互不污染。
  const complete = context.req.query("complete") === "1";
  const key = new URL("/api/search",context.req.url);
  // Keep the full catalog pass separate from the fast static index.
  key.search = new URLSearchParams({ q: raw, limit: String(limit), schema: "8", mode: complete ? "full" : "fast" }).toString();
  return withEdgeCache(key.href, { seconds: 120 }, () => search(context, raw, limit, complete), p => context.executionCtx.waitUntil(p));
});

const search = async (context: Context, raw: string, limit: number, complete: boolean) => {
  const query = canonicalQuery(raw);
  const normalized=normalizeSearchText(query)||query.toLowerCase();
  const supplement=()=>normalized!==query.toLowerCase()?assetSearch(context,normalized,limit):Promise.resolve([] as Row[]);
  const aliases = aliasCatalogue as unknown as Record<string, Row[]>;
  const readableMatch=readableAliasRows(raw);
  const pinned = Object.hasOwn(aliases,normalized) ? aliases[normalized] ?? [] : [];
  const externalAlias=Object.hasOwn(sourceTitles,raw)&&!Object.hasOwn(queryAliases,raw);
  const ranked=(mw:Row[],items:Row[])=>{
    const groups=[readableMatch,mw,items];
    return mergeRows(query===raw?groups.map(rows=>rows.filter(row=>respectsMixedSearch(raw,row[1]))):groups,
      limit,externalAlias?query:raw);
  };
  if (query.length < 2) return context.json({ items: [], mode: "prefix" });
  // 中文查询并行拉漫蛙。注意用原始词而不是 canonicalQuery 的结果：
  // 「咒术回战」「海贼王」会被别名表转成英文，那样漫蛙那边就查不到了。
  // 中文用原始词（别名表会把「海贼王」转成英文，那样漫蛙查不到）；
  // 拉丁词同样要查漫蛙——站里有大量英文标题的同人/短篇（`Parasitize`），
  // 只走静态分片会漏。命中质量由 mwScore 把关，跑题的会被打成 9 丢掉。
  const cleaned=raw.normalize("NFKC").replace(/^[\s!?.:《》「」]+|[\s!?.:《》「」]+$/gu,"").trim();
  const mwTerm = cleaned.length >= 2 ? cleaned : "";
  // 保留全文索引和静态快照；外部实时来源只在结果稀少时是硬依赖。
  const indexed = mwTerm ? Promise.all([
    mwFullSearch(context, mwTerm, Math.min(24, limit)).catch(() => []),
    mwLocalSearch(context, mwTerm, Math.min(16, limit)).catch(() => []),
  ]) : Promise.resolve([[], []] as [Row[], Row[]]);
  const live = mwTerm ? mwEntries(mwTerm, Math.min(12, limit)).then(list =>
    DERIVATIVE.test(mwTerm) ? list : list.filter(entry => !DERIVATIVE.test(entry[1]) && !BRACKETED.test(entry[1])),
  ).catch(() => null) : Promise.resolve([] as Row[]);
  const quickLive = softDeadline(live, SEARCH_OPTIONAL_LIVE_MS);
  const mergeLive = async (items: Row[]) => {
    const [full, local] = await indexed;
    const result = !complete && sufficientLocal([...full, ...local, ...items], raw, query, limit)
      ? await quickLive : {ready:true as const,value:await live};
    const remote = result.ready ? result.value??[] : [];
    if (!result.ready || result.value===null) {
      markSearchPartial(context);
    }
        const merged = keepSearchCovers([...full, ...local, ...remote]);
        // 上游搜索是「相关度 + 热度」，正传常被画集/同人挤到后面（搜「灌篮高手」时
        // 「全国大赛篇」排在正传前）。这里按 mwScore 重排一遍，同分保持原顺序。
        // 同分时短的排前面：搜「灌篮高手」正传要压过「…全国大赛篇(全彩版本)」。
        return merged
          .map((entry, order) => ({ entry, order, score: mwScore(mwTerm, entry[1]) + noisePenalty(mwTerm, entry[1]) }))
          // 9 分＝和查询词毫无关系（上游搜索是模糊的，`one piece` 会带出一堆
          // 完全无关的中文标题）。拉丁词查询尤其需要这一刀。
          .filter(({ score }) => score < 9)
          .sort(
            (a, b) =>
              a.score - b.score ||
              Math.abs(a.entry[1].length - mwTerm.length) - Math.abs(b.entry[1].length - mwTerm.length) ||
              a.order - b.order,
          )
          .map(({ entry }) => entry);
  };
  const api = rest(context.env);
  if (api) {
    // Postgres 侧把「前缀优先 + 中段补齐」压进一个 SQL 函数（search_series），一次往返拿全。
    const items = await restJson<Record<string, unknown>[]>(
      api.base + "/rpc/search_series",
      { method: "POST", body: JSON.stringify({ q: query, lim: limit }) },
      api.headers,
    );
    if (items) {
      const local = keepSearchCovers([...items.map(row), ...pinned, ...await supplement()]);
      const mw = await mergeLive(local);
      return context.json({ items: ranked(mw,local), mode: "rpc", backend: "postgres" });
    }
  }
  // Avoid scanning the full D1 catalog on every search cache miss.
  if (context.env.STATIC_CATALOG_SEARCH === "1" || dbDown()) {
    const items = keepSearchCovers([...(await assetSearch(context, query, limit)), ...pinned]);
    const mw = await mergeLive(items);
    return context.json({
      items: ranked(mw,items),
      mode: mw.length ? "static+manwa" : "static",
      backend: "static",
    });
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
      withTimeout<D1Result<SeriesRow>>(
        readableStmt.bind("%" + safe + "%", Math.min(8, limit)).all<SeriesRow>(),
        SEARCH_DB_TIMEOUT_MS,
        "search-readable",
      ),
      withTimeout<D1Result<SeriesRow>>(
        statement.bind(safe + "%", limit).all<SeriesRow>(),
        SEARCH_DB_TIMEOUT_MS,
        "search-prefix",
      ),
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
      const contains = await withTimeout<D1Result<SeriesRow>>(
        statement.bind("%" + safe + "%", limit).all<SeriesRow>(),
        SEARCH_DB_TIMEOUT_MS,
        "search-contains",
      );
      contains.results.map(row).forEach(push);
      mode = "prefix+contains";
    }
    const local = keepSearchCovers([...items, ...pinned, ...await supplement()]);
    const mw = await mergeLive(local);
    // 与静态分支一致：按标题贴合度重排，别让漫蛙组整组压在正传前面。
    return context.json({
      items: ranked(mw,local),
      mode: mw.length ? mode + "+manwa" : mode,
      backend: "d1",
    });
  } catch (error) {
    // D1 日读额度打满时改用 Pages 自带的 /search 分片 + 词索引，检索能力基本不降级。
    tripDb(String(error));
    const items = keepSearchCovers([...(await assetSearch(context, query, limit)), ...pinned]);
    const mw = await mergeLive(items);
    return context.json({ items: ranked(mw,items), mode: mw.length ? "static+manwa" : "static", backend: "static" });
  }
};

app.get("/series/:id", async (context) => {
  const id = context.req.param("id");
  // 漫蛙来源的条目不在 D1 里，详情直接问上游。
  if (isMwId(id)) {
    const comicId = id.slice(MW_PREFIX.length);
    const [detail, chapters] = await Promise.all([mwDetail(comicId), mwChapters(comicId)]);
    if (!detail || !chapters.length) return context.json({ error: "not found" }, 404);
    return context.json({
      id,
      title: detail.title,
      year: null,
      popularity: 0,
      cover: mwCoverProxy(detail.cover),
      source: "manwa",
      chapters: chapters.length,
      categories: detail.tags ? detail.tags.split(/[,，]/).filter(Boolean) : [],
      author: detail.author,
      summary: detail.intro,
      backend: "manwa",
    });
  }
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

// 上游的标题里混着命名实体（&ldquo; &mdash; &times; &hellip; 等），只解数字实体不够，
// 149 部作品的标题会带 &ldquo; 这种原始串直接显示给用户。
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  bull: "•",
  times: "×",
  divide: "÷",
  hearts: "♥",
  omega: "Ω",
  Omega: "Ω",
  alpha: "α",
  beta: "β",
  deg: "°",
  copy: "©",
  reg: "®",
  trade: "™",
  eacute: "é",
  egrave: "è",
  larr: "←",
  rarr: "→",
  uarr: "↑",
  darr: "↓",
  ne: "≠",
  le: "≤",
  ge: "≥",
  plusmn: "±",
  Oslash: "Ø",
  oslash: "ø",
  ouml: "ö",
  auml: "ä",
  Eacute: "É",
  dagger: "†",
  Dagger: "‡",
  nabla: "∇",
  Aacute: "Á",
  iacute: "í",
  oacute: "ó",
  uacute: "ú",
  szlig: "ß",
  ccedil: "ç",
  ntilde: "ñ",
  frac12: "½",
  frac14: "¼",
  laquo: "«",
  raquo: "»",
};

const decodeEntities = (value: string): string =>
  value
    .replace(/&([a-zA-Z]+);/g, (all, name: string) => NAMED_ENTITIES[name] ?? all)
    .replace(/&#x([0-9a-f]+);/gi, (_all, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_all, code: string) => String.fromCodePoint(Number(code)));

// 上游偶尔 429/5xx（并发一高就限流）；Sec-Fetch-* 与 Referer 让请求更像一次真实翻页，
// 减少被 Cloudflare 挑战的概率。重试与超时统一交给 fetchWithRetry。
const wcFetch = async (path: string): Promise<string | null> => {
  const res = await fetchWithRetry(
    WC_ORIGIN + path,
    {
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
    },
    "weebcentral" + path.split("?")[0]!,
  );
  if (isFailure(res)) return null;
  try {
    return await res.text();
  } catch (error) {
    console.error(JSON.stringify({ at: "weebcentral-text", path, reason: String(error) }));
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
        external: null,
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

// ---------- 中文源：漫蛙（manwauu.cc） ----------
// 目录里十万部是英文/日文标题（Kitsu / MangaDex），中文名（"欺妻复欺妻"）搜不到，
// 商业长篇也只有 Weeb Central 的英译。漫蛙补上中文这一块：
//   · GET  /api/search?type=mh&page=1&pageSize=20&keyword=   标题搜索
//   · GET  /api/comic/<id>                                   详情
//   · GET  /api/comic/<id>/chapters                          全量章节（正序，带 picCount）
//   · GET  /api/comic/image/<chapterId>?page=1&page_size=100 页图（分页，上限 100）
//   · GET  /api/comic/chapter/info/<chapterId>               上一话 / 下一话
// 章节 token 用 mw_<comicId>_<chapterId>（纯数字），页图复用 /api/md/img/u_<base64url>。
const MW_ORIGIN = "https://manwauu.cc";
const MW_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

type MwHit = {
  id: number;
  title: string;
  author: string;
  cover: string;
  tags: string;
  status: number;
  hits: number;
};

const mwJson = async <T>(path: string): Promise<T | null> => {
  const res = await fetchWithRetry(
    MW_ORIGIN + path,
    {
      headers: {
        "User-Agent": MW_UA,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: MW_ORIGIN + "/",
      },
    },
    "manwa" + path.split("?")[0]!,
  );
  if (isFailure(res)) return null;
  try {
    const payload = (await res.json()) as { code?: number; data?: T };
    // 业务码不是 200 时上游仍然返回 HTTP 200，这层要单独判。
    if (payload?.code !== 200) {
      console.error(JSON.stringify({ at: "manwa-code", path, code: payload?.code ?? null }));
      return null;
    }
    return (payload.data ?? null) as T | null;
  } catch (error) {
    console.error(JSON.stringify({ at: "manwa-json", path, reason: String(error) }));
    return null;
  }
};

// 上游搜索是全文匹配，弱相关结果很多（搜"欺妻复欺妻"会带出"犬大欺主"）。
// 中文没有词边界，用「字符多重集」比较：真名《欺妻复妻欺》与查询《欺妻复欺妻》
// 字完全相同只是顺序不同，字符重合度 1.0，能认出来。
const cjkChars = (value: string): string[] => value.replace(/[^\u4e00-\u9fff]/g, "").split("");
const charOverlap = (query: string, title: string): number => {
  const a = cjkChars(query);
  if (!a.length) return 0;
  const pool = new Map<string, number>();
  for (const char of cjkChars(title)) pool.set(char, (pool.get(char) ?? 0) + 1);
  let hit = 0;
  for (const char of a) {
    const left = pool.get(char) ?? 0;
    if (left > 0) {
      hit += 1;
      pool.set(char, left - 1);
    }
  }
  return hit / a.length;
};

// 0 完全同名 / 1 前缀或同字异序 / 2 包含 / 3 字符重合 ≥ 0.75 / 9 丢掉
const mwScore = (query: string, title: string): number => {
  const q = query.trim().toLowerCase();
  const t = title.trim().toLowerCase();
  if (!q || !t) return 9;
  if (q === t) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;
  const overlap = charOverlap(query, title);
  if (overlap >= 0.999) return 1;
  if (overlap >= 0.75) return 3;
  return 9;
};

const mwSearch = async (keyword: string, requireSource = false): Promise<MwHit[]> => {
  const term = keyword.trim();
  if (term.length < 2) return [];
  const cacheKey = new Request("https://moji.internal/mw-search/v2/" + encodeURIComponent(term.toLowerCase()));
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as MwHit[];
  const data = await mwJson<{ list?: Record<string, unknown>[] }>(
    "/api/search?type=mh&page=1&pageSize=20&keyword=" + encodeURIComponent(term),
  );
  if (!Array.isArray(data?.list)){
    if(requireSource)throw new Error("catalogue source unavailable");
    return [];
  }
  const out: MwHit[] = [];
  for (const row of data.list) {
    const id = Number(row.id);
    if (!id) continue;
    out.push({
      id,
      title: String(row.title ?? "").trim(),
      author: String(row.author ?? "").trim(),
      cover: String(row.cover ?? ""),
      tags: String(row.tags ?? ""),
      status: Number(row.status ?? 0),
      hits: Number(row.thits ?? 0),
    });
  }
  await caches.default.put(
    cacheKey,
    new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
    }),
  );
  return out;
};

type MwDetail = { id: number; title: string; author: string; cover: string; tags: string; status: number; intro: string };

const mwDetail = async (comicId: string): Promise<MwDetail | null> => {
  if (!/^\d+$/.test(comicId)) return null;
  const cacheKey = new Request("https://moji.internal/mw-detail/" + comicId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as MwDetail;
  const data = await mwJson<Record<string, unknown>>("/api/comic/" + comicId);
  if (!data) return null;
  const out: MwDetail = {
    id: Number(data.id),
    title: String(data.title ?? ""),
    author: String(data.author ?? ""),
    cover: String(data.cover ?? ""),
    tags: String(data.tags ?? ""),
    status: Number(data.status ?? 0),
    intro: String(data.intro ?? ""),
  };
  await caches.default.put(
    cacheKey,
    new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" },
    }),
  );
  return out;
};

const mwToken = (comicId: string, chapterId: string): string => "mw_" + comicId + "_" + chapterId;
const parseMwToken = (token: string): { comicId: string; chapterId: string } | null => {
  if (!token.startsWith("mw_")) return null;
  const parts = token.split("_");
  if (parts.length !== 3) return null;
  const [, comicId, chapterId] = parts;
  if (!comicId || !chapterId || !/^\d+$/.test(comicId) || !/^\d+$/.test(chapterId)) return null;
  return { comicId, chapterId };
};

const mwChapters = async (comicId: string): Promise<MdChapter[]> => {
  if (!/^\d+$/.test(comicId)) return [];
  const cacheKey = new Request("https://moji.internal/mw-chapters/" + comicId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as MdChapter[];
  const data = await mwJson<{ list?: Record<string, unknown>[] }>("/api/comic/" + comicId + "/chapters");
  const out: MdChapter[] = [];
  for (const row of data?.list ?? []) {
    const id = Number(row.id);
    if (!id) continue;
    const label = String(row.title ?? "").trim();
    const number = chapterNumberOf(label);
    out.push({
      id: mwToken(comicId, String(id)),
      chapter: number === null ? null : String(number),
      volume: null,
      title: number === null ? label || null : null,
      lang: "zh",
      pages: Number(row.picCount ?? 0),
      external: null,
    });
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

// 一话最多 100 图/页；页数超过 100 的话继续翻页拉完。
const mwImages = async (chapterId: string): Promise<string[]> => {
  if (!/^\d+$/.test(chapterId)) return [];
  const cacheKey = new Request("https://moji.internal/mw-images/" + chapterId);
  const cached = await caches.default.match(cacheKey);
  if (cached) return (await cached.json()) as string[];
  const out: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const data = await mwJson<{ images?: { url?: string }[]; pagination?: { total_pages?: number } }>(
      "/api/comic/image/" + chapterId + "?page=" + page + "&page_size=100",
    );
    if (!data?.images?.length) break;
    for (const image of data.images) {
      const url = String(image.url ?? "");
      if (/^https?:\/\//.test(url)) out.push(url);
    }
    const pages = Number(data.pagination?.total_pages ?? 1);
    if (page >= pages) break;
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

// 详情页 / 阅读页都直接给上游 URL 包一层代理，避免移动端对 IP 证书挑刺。
// 上游 CDN 同时给了 IP:端口 与域名两种入口。Workers 的 fetch 对「带端口的裸 IP」会报
// upstream 403（TLS SNI 不匹配），所以统一把图片地址收敛到域名 CDN 再代理。
const mwCdn = (url: string): string =>
  url.replace(/^https:\/\/(52\.128\.238\.250:5367|38\.246\.114\.12:8067|tu\.mwzu\.cc)\//, "https://tu.mhttu.cc/");
const mwCoverProxy = (url: string): string => (url ? wcImageProxy(mwCdn(url)) : "");

// Cover-only recovery; never fetch page images/chapters while populating search results.
app.get("/catalog-cover/:id",context=>{
  const key=coverIdentifier(context.req.param("id"));
  if(!key)return context.json({cover:null},400);
  return withEdgeCache(new URL("/api/catalog-cover/"+context.req.param("id")+"?schema=2",context.req.url).href,{seconds:3600},async()=>{
    if(key.source==="manwa"){
      const detail=await mwDetail(key.id);
      if(!detail)return context.json({cover:null},404);
      const normalized=mwCdn(detail.cover);
      return context.json({cover:safeManwaCover(normalized)?mwCoverProxy(normalized):null});
    }
    if(key.source==="kitsu"){
      const known=verifiedKitsuCover("kitsu-"+key.id);
      if(known)return context.json({cover:known});
      let absent=false;
      for(const host of ["https://kitsu.app","https://kitsu.io"]){
        try{
          const metadata=await fetchCoverSource(host+"/api/edge/manga/"+key.id,
            {Accept:"application/vnd.api+json"},1800);
          if(metadata.ok)return context.json({cover:kitsuCover(key.id,await metadata.json().catch(()=>null))});
          if(metadata.status===404)absent=true;
        }catch{}
      }
      return context.json({cover:null},absent?404:503);
    }
    return mangaDexCoverMetadata(key.id);
  },promise=>context.executionCtx.waitUntil(promise));
});

async function mangaDexCoverMetadata(id:string):Promise<Response>{
  try{
    const response=await fetch(MD_API+"/manga/"+id+"?includes%5B%5D=cover_art",{
      headers:{"User-Agent":"moji-site/1.0 (manga catalog reader)",Accept:"application/json"},
      signal:AbortSignal.timeout(3000),
    });
    if(!response.ok)return Response.json({cover:null},{status:response.status===404?404:503});
    return Response.json(mangaDexArtwork(id,await response.json()));
  }catch{return Response.json({cover:null},{status:503});}
}

// Serve safe, exact-ID thumbnails via our domain. Browser cross-origin responses can
// be blocked even when a server/head request for the same thumbnail succeeds.
app.get("/catalog-cover-image/:id",async context=>{
  const fullId=context.req.param("id");
  const key=coverIdentifier(fullId);
  if(key?.source!=="mangadex")return context.body(null,404);
  const cacheKey=new Request("https://moji.internal/catalog-cover-image/v1/"+fullId);
  const cached=await caches.default.match(cacheKey).catch(()=>undefined);
  if(cached)return cached;
  // A build-time supply of previously validated safe thumbnails covers regional
  // CDN failures. Only exact-ID JPEG assets generated by the seed script count.
  const warm=await context.env.ASSETS.fetch(new Request(new URL("/catalog-thumbnails/"+fullId+".jpg",context.req.url))).catch(()=>null);
  if(warm?.ok && warm.headers.get("content-type")?.startsWith("image/jpeg")){
    return new Response(warm.body,{headers:{"Content-Type":"image/jpeg","X-Content-Type-Options":"nosniff","Cache-Control":"public, max-age=86400"}});
  }
  const metadata=await withEdgeCache(new URL("/api/catalog-cover/"+fullId+"?schema=2",context.req.url).href,
    {seconds:3600},()=>mangaDexCoverMetadata(key.id),promise=>context.executionCtx.waitUntil(promise));
  if(!metadata.ok)return context.body(null,metadata.status===404?404:502,{"X-Moji-Cover-Stage":"metadata"});
  const {cover}=await metadata.json() as {cover:string|null};
  if(!cover)return context.body(null,404);
  try{
    const response=await fetchCoverSource(cover,
      {Accept:"image/jpeg,image/webp,image/png","User-Agent":"moji-site/1.0 (manga catalog reader)"},3500);
    const mime=(response.headers.get("content-type")??"").split(";")[0].trim().toLowerCase();
    if(!response.ok||!["image/jpeg","image/png","image/webp","image/avif"].includes(mime))return context.body(null,502,{"X-Moji-Cover-Stage":"image"});
    const out=new Response(response.body,{headers:{"Content-Type":mime,"X-Content-Type-Options":"nosniff",
      "Cache-Control":"public, max-age=86400"}});
    context.executionCtx.waitUntil(caches.default.put(cacheKey,out.clone()).catch(()=>{}));
    return out;
  }catch{return context.body(null,502,{"X-Moji-Cover-Stage":"image"});}
});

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
  // 漫蛙条目：目录里点进来时 id 就是 mw-<comicId>，标题可能还没解析出来（前端会先拿 id 顶替）。
  // 这条分支必须放在最前面，否则 "mw-153647" 会当成英文标题去搜 Weeb Central 并 404。
  const mwId = isMwId(id) ? id : isMwId(title) ? title : "";
  if (mwId) {
    const comicId = mwId.slice(MW_PREFIX.length);
    // 章节表与详情互不依赖，并行拉；串行的话冷缓存要多等一个 RTT。
    const [chapters, detail] = await Promise.all([mwChapters(comicId), mwDetail(comicId)]);
    if (!chapters.length) return context.json({ error: "not found", mangaId: null }, 404);
    return context.json({
      mangaId: comicId,
      title: detail?.title ?? "",
      cover: mwCoverProxy(detail?.cover ?? ""),
      author: detail?.author ?? "",
      tags: detail?.tags ?? "",
      intro: detail?.intro ?? "",
      status: detail?.status ?? 0,
      source: "manwa",
      approx: false,
      chapters,
      total: chapters.length,
    });
  }
  // 主源：Weeb Central（商业长篇只有这里有）。标题先过一遍中文别名映射，
  // 所以「进击的巨人」「葬送的芙莉莲」也能落到 Attack on Titan / Frieren。
  const queries: string[] = [];
  for (const candidate of [canonicalQuery(title), title]) {
    const value = candidate.trim();
    if (value.length < 2) continue;
    if (queries.some((item) => item.toLowerCase() === value.toLowerCase())) continue;
    queries.push(value);
  }
  // 中文标题先问漫蛙（英文源里根本没有中文名），命中就直接返回；
  // 查不到再继续走 Weeb Central，两者互不阻塞。
  // 拉丁标题也问一遍，但门槛更高（只认完全同名/前缀）：漫蛙有大量英文标题的
  // 同人短篇（`Parasitize`、`Frieren` 之类），只靠 Weeb Central 会漏掉它们。
  //
  // 但有一类例外：漫蛙上**只有**分篇/同人/图集的作品（《刀剑神域》《哆啦A梦》…），
  // 先问漫蛙只会拿到「圣母圣咏篇 15 话」「哆啦A梦S历险记 12 话」这种残篇。
  // 这类先去 Weeb Central 拿正传，真拿不到再回漫蛙兜底。名单见 WC_FIRST。
  const wcFirst = WC_FIRST.has(title) || WC_FIRST.has(title.toLowerCase());
  const tryManwa = async (): Promise<Response | null> => {
    const mwTitle = manwaQuery(title);
    // 先查本地索引（全量 17 万部 + 目录快照 15,189 部，0 网络开销、上游抖动也不受影响），
    // 再用上游结果补足。只靠上游的话，漫蛙接口一慢，作品页就整段空白。
    const [fullRows, local] = await Promise.all([
      mwFullSearch(context, mwTitle, 4).catch(() => []),
      mwLocalSearch(context, mwTitle, 3).catch(() => []),
    ]);
    const localHits: { id: number; title: string; score: number }[] = [...fullRows, ...local].map((entry) => ({
      id: Number(entry[0].slice(MW_PREFIX.length)),
      title: entry[1],
      // 用与上游同一套打分，approx 标注才对得上；本地顺序已按相关度排好。
      score: mwScore(mwTitle, entry[1]),
    }));
    const hits = await mwSearch(mwTitle).catch(() => []);
    const ranked = hits
      .map((hit, order) => ({ hit, order, score: mwScore(mwTitle, hit.title) }))
      .filter((item) => item.score < 9)
      .sort((a, b) => a.score - b.score || b.hit.hits - a.hit.hits || a.order - b.order)
      .map(({ hit, score }) => ({ id: hit.id, title: hit.title, score }));
    const seenLocal = new Set(localHits.map((item) => item.id));
    // 查询里没写「原画集/同人/汉化」这类词时，衍生条目一律不作为正传候选：
    // 搜「我的英雄学院」命中一本 H 同人本比给不出结果更糟。
    const wantsDerivative = DERIVATIVE.test(mwTitle);
    // 「像正传」的判定：标题等于/紧接查询词，且没有比查询长太多。
    // 漫蛙同人本的标题长这样：「[5t5汉化][Accel Art] 恶堕变形记-丽日御茶子（我的英雄学院）」，
    // 包含查询词但明显是衍生作 —— 这类必须丢掉，否则用户点进去看到的是一本 H 同人。
    const likeMain = (candidate: string) => {
      const value = candidate.trim();
      // 拉丁标题大小写不能当差异：用户打 `parasitize`、上游存的是 `Parasitize`，
      // 按原串比会一路落到 404（这条实测过）。
      const valueKey = value.toLowerCase();
      const queryKey = mwTitle.toLowerCase();
      const exact = valueKey === queryKey;
      // 正传经常是「查询词 + 副标题」（辉夜大小姐想让我告白 -天才们的恋爱头脑战-），
      // 前缀匹配因此不限长度；靠 exact > 前缀 > 包含 的打分把正传排到前面。
      const prefix = valueKey.startsWith(queryKey);
      const contained = valueKey.includes(queryKey) && value.length <= mwTitle.length + 6 && !/[\[【(（]/.test(value);
      // 同字异序也要留：「欺妻复欺妻」→「欺妻复妻欺」是同一部，字序被改过。
      const reordered = charOverlap(mwTitle, value) >= 0.999 && value.length <= mwTitle.length + 2;
      return exact || prefix || contained || reordered;
    };
    const keep = (candidate: string) => DERIVATIVE.test(candidate) === wantsDerivative && likeMain(candidate);
    // 拉丁标题的「近似」没有中文那么可靠：漫蛙上「Naruto」会命中一堆英文名同人短篇，
    // 而 Weeb Central 上《Naruto》有 701 话。所以拉丁标题只认完全同名，其余交给英文源。
    const merged = [...localHits, ...ranked.filter((item) => !seenLocal.has(item.id))].filter((item) =>
      keep(item.title) && (hasCjk(mwTitle) || item.score === 0),
    );
    // 前 3 名并行探章节表：正传通常几百话，画集只有 1 话，章节数是判断「是不是正传」
    // 最可靠的信号（漫蛙没有 volumes 字段，标题又常被汉化组改写）。
    const probes = await Promise.all(
      merged.slice(0, 3).map(async (item) => ({ ...item, chapters: await mwChapters(String(item.id)).catch(() => []) })),
    );
    probes.sort((a, b) => a.score - b.score || b.chapters.length - a.chapters.length || a.title.length - b.title.length);
    for (const { id: hitId, title: hitTitle, score, chapters } of probes) {
      if (!chapters.length) continue;
      const detail = await mwDetail(String(hitId));
      return context.json({
        mangaId: String(hitId),
        title: detail?.title || hitTitle,
        cover: mwCoverProxy(detail?.cover ?? ""),
        author: detail?.author ?? "",
        tags: detail?.tags ?? "",
        intro: detail?.intro ?? "",
        source: "manwa",
        approx: score > 0,
        chapters,
        total: chapters.length,
      });
    }
    return null;
  };
  if (!wcFirst) {
    const found = await tryManwa();
    if (found) return found;
  }
  // 变音符号要先折叠再比：上游写「Pokémon Adventures」「Bungō Stray Dogs」，
  // 直接按 [^a-z0-9] 过滤会把 é/ō 整个删掉，变成 "pokmonadventures" 永远对不上。
  const normalize = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
  const tokens = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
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
  // 之前是「串行试 8 个变体 × 每个 2 个候选」，最坏 9 次章节表请求一个接一个，
  // 冷缓存下要 8–15 s。改成两段并行：
  //   ① 变体搜索并行（wcSearch 自带边缘缓存，重复查询不重复回源）；
  //   ② 候选章节表并行探测（并发 3），拿到完全同名就提前结束。
  const variants = [...new Set(queries.flatMap((query) => wcQueries(query)))].slice(0, FIND_SEARCH_VARIANTS * 2);
  const searched = await Promise.all(
    variants.map(async (term) => ({ term, hits: await wcSearch(term) })),
  );
  const candidates: { hit: WcHit; score: number; order: number }[] = [];
  const seenSeries = new Set<string>();
  for (const { hits } of searched) {
    hits
      .map((hit, order) => ({ hit, order, score: titleScore(hit.title) }))
      .filter((row) => row.score < 3)
      .sort((a, b) => a.score - b.score || a.order - b.order)
      .slice(0, 2)
      .forEach((row) => {
        if (seenSeries.has(row.hit.seriesId)) return;
        seenSeries.add(row.hit.seriesId);
        candidates.push(row);
      });
  }
  candidates.sort((a, b) => a.score - b.score || a.order - b.order);
  const shortlist = candidates.slice(0, FIND_CHAPTER_BUDGET);
  let best: { hit: WcHit; chapters: MdChapter[]; score: number } | null = null;
  for (let start = 0; start < shortlist.length; start += FIND_PROBE_CONCURRENCY) {
    const wave = shortlist.slice(start, start + FIND_PROBE_CONCURRENCY);
    const probed = await Promise.all(
      wave.map(async (row) => ({ ...row, chapters: await wcChapters(row.hit.seriesId) })),
    );
    for (const row of probed) {
      if (!row.chapters.length) continue;
      if (best && row.score >= best.score) continue;
      best = { hit: row.hit, chapters: row.chapters, score: row.score };
    }
    // 已经拿到完全同名（score 0）就没有更好的了，剩下的波次不必再打上游。
    if (best && best.score === 0) break;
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
  // 兜底：MangaDex。走到这里说明漫蛙和 Weeb Central 都没有，
  // 对 WC_FIRST 里的作品先补一次漫蛙（英文源也没收录时至少给个能看的分篇）。
  if (wcFirst) {
    const fallback = await tryManwa();
    if (fallback) return fallback;
  }
  const mangaId = await resolveManga(id, title);
  if (!mangaId) return context.json({ error: "not found", mangaId: null }, 404);
  const chapters = await chapterFeed(mangaId);
  return context.json({ mangaId, title: "", source: "mangadex", chapters, total: chapters.length });
});

// 中文源检索：先按字符重合度挑出真名，再取章节表。查不到就返回 404，
// 让前端继续走 Weeb Central（英文名 / 罗马字）。
app.get("/mw/find", async (context) => {
  const title = (context.req.query("title") ?? "").trim();
  if (title.length < 2) return context.json({ error: "bad query" }, 400);
  const hits = await mwSearch(title);
  if (!hits.length) return context.json({ error: "not found" }, 404);
  const ranked = hits
    .map((hit, order) => ({ hit, order, score: mwScore(title, hit.title) }))
    .filter((row) => row.score < 9)
    .sort((a, b) => a.score - b.score || b.hit.hits - a.hit.hits || a.order - b.order);
  if (!ranked.length) return context.json({ error: "not found" }, 404);
  for (const { hit, score } of ranked.slice(0, 3)) {
    const chapters = await mwChapters(String(hit.id));
    if (!chapters.length) continue;
    const detail = await mwDetail(String(hit.id));
    return context.json({
      mangaId: String(hit.id),
      title: detail?.title || hit.title,
      cover: mwCoverProxy(detail?.cover || hit.cover),
      author: detail?.author || hit.author,
      tags: detail?.tags || hit.tags,
      intro: detail?.intro ?? "",
      status: detail?.status ?? hit.status,
      source: "manwa",
      approx: score > 0,
      chapters,
      total: chapters.length,
    });
  }
  return context.json({ error: "not found" }, 404);
});

// 漫蛙全站目录快照（scripts/sync-manwa.mjs 生成，15,188 部）：
// 上游实时搜索有相关度噪声，快照用来做「按标签/关键词本地过滤」与上游抖动时的兜底。
app.get("/mw/catalog", (context) => {
  // 目录分页 5 分钟内不变；3 MB 快照的解析与过滤只做一次。
  return withEdgeCache(context.req.url, { seconds: CATALOG_CACHE_SECONDS }, () => mwCatalog(context));
});

const mwCatalog = async (context: Context) => {
  const query = (context.req.query("q") ?? "").trim();
  const tag = (context.req.query("tag") ?? "").trim();
  const page = Math.max(1, Number.parseInt(context.req.query("page") ?? "1", 10) || 1);
  const size = Math.min(60, Math.max(1, Number.parseInt(context.req.query("size") ?? "40", 10) || 40));
  const index = await mwFullIndex(context);

  // 全量索引优先：它是「全站所有资源」的唯一口径（17.2 万部）。
  // 目录快照只有 1.5 万部，仅当全量索引或标签倒排缺失时兜底。
  if (index) {
    if (query) {
      // 关键词检索：全量索引打分，取前 200 条；前端固定第一页，所以 total 报实际命中数。
      let hits = await mwFullSearch(context, query, 200);
      if (tag) {
        const ids = (await mwTagIndex(context))?.get(tag);
        if (ids) {
          const allowed = new Set(Array.from(ids, (id) => MW_PREFIX + id));
          hits = hits.filter((entry) => allowed.has(entry[0]));
        }
      }
      return context.json({ total: hits.length, page: 1, size, count: index.count, scope: "all", items: hits.slice(0, size) });
    }

    // 标签浏览：走倒排 id 列表，倒序即新作在前。
    if (tag) {
      const ids = (await mwTagIndex(context))?.get(tag);
      if (ids) {
        const start = (page - 1) * size;
        const items: ReturnType<typeof row>[] = [];
        for (let offset = start; offset < Math.min(ids.length, start + size); offset += 1) {
          const id = ids[ids.length - 1 - offset];
          if (!id) continue;
          const position = mwFullPosition(index, id);
          if (position < 0) continue;
          items.push(
            row({
              id: MW_PREFIX + id,
              title: mwFullTitle(index, position),
              year: 0,
              popularity: 0,
              cover: mwCoverProxy(mwFullCoverUrl(index, position)),
              source: "manwa",
            }),
          );
        }
        return context.json({ total: ids.length, page, size, count: index.count, scope: "tag", items });
      }
    }

    // 纯浏览：id 是上游递增分配的（封面月份也随时间往后走），倒序遍历＝新作在前。
    const start = (page - 1) * size;
    const items: ReturnType<typeof row>[] = [];
    for (let offset = start; offset < Math.min(index.count, start + size); offset += 1) {
      const position = index.count - 1 - offset;
      if (position < 0) break;
      items.push(
        row({
          id: MW_PREFIX + index.ids[position]!,
          title: mwFullTitle(index, position),
          year: 0,
          popularity: 0,
          cover: mwCoverProxy(mwFullCoverUrl(index, position)),
          source: "manwa",
        }),
      );
    }
    return context.json({ total: index.count, page, size, count: index.count, scope: "all", items });
  }

  // 兜底：全量索引缺失时用目录快照（带 tags / author，能按标签筛但只有 1.5 万部）。
  const snapshot = await mwSnapshot(context);
  if (!snapshot) return context.json({ error: "catalog missing" }, 503);
  let rows = snapshot.items;
  if (tag) rows = rows.filter((item) => item.tags.includes(tag));
  if (query) {
    const needle = query.toLowerCase();
    rows = rows
      .map((item) => ({
        item,
        score: item.title.toLowerCase().includes(needle) ? 0 : item.author.toLowerCase().includes(needle) ? 2 : 9,
      }))
      .filter((row) => row.score < 9)
      .sort((a, b) => a.score - b.score)
      .map((row) => row.item);
  }
  const start = (page - 1) * size;
  return context.json({
    total: rows.length,
    page,
    size,
    count: snapshot.count,
    scope: tag ? "tag" : "snapshot",
    items: rows.slice(start, start + size).map((item) =>
      row({
        id: "mw-" + item.id,
        title: item.title,
        year: 0,
        popularity: 0,
        cover: mwCoverProxy(item.cover),
        source: "manwa",
      }),
    ),
  });
};

app.get("/mw/series/:comicId", async (context) => {
  const comicId = context.req.param("comicId");
  if (!/^\d+$/.test(comicId)) return context.json({ error: "bad id" }, 400);
  const chapters = await mwChapters(comicId);
  if (!chapters.length) return context.json({ error: "not found" }, 404);
  const detail = await mwDetail(comicId);
  return context.json({
    mangaId: comicId,
    title: detail?.title ?? "",
    cover: mwCoverProxy(detail?.cover ?? ""),
    author: detail?.author ?? "",
    tags: detail?.tags ?? "",
    intro: detail?.intro ?? "",
    status: detail?.status ?? 0,
    source: "manwa",
    chapters,
    total: chapters.length,
  });
});

app.get("/mw/chapter/:chapterId", async (context) => {
  const token = context.req.param("chapterId");
  const mw = parseMwToken(token);
  if (!mw) return context.json({ error: "bad token" }, 400);
  const files = await mwImages(mw.chapterId);
  if (!files.length) return context.json({ error: "no pages" }, 404);
  const siblings = await mwChapters(mw.comicId);
  const index = siblings.findIndex((row) => row.id === token);
  const current = index >= 0 ? siblings[index]! : null;
  return context.json({
    mangaId: mw.comicId,
    mangaTitle: "",
    chapter: current?.chapter ?? null,
    volume: null,
    title: current?.title ?? null,
    lang: "zh",
    pages: files.map((url) => wcImageProxy(mwCdn(url))),
    prev: index > 0 ? siblings[index - 1]!.id : null,
    next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1]!.id : null,
    total: siblings.length,
    index,
    source: "manwa",
  });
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

  // 漫蛙：token = mw_<comicId>_<chapterId>，和 Weeb Central 共用同一个阅读器。
  const mwTokenParts = parseMwToken(chapterId);
  if (mwTokenParts) {
    // 页图列表与章节表并行：阅读器首屏最在乎的是 pages，章节表只用来算上下话。
    const [files, siblings] = await Promise.all([
      mwImages(mwTokenParts.chapterId),
      mwChapters(mwTokenParts.comicId),
    ]);
    if (!files.length) return context.json({ error: "no pages" }, 404);
    const index = siblings.findIndex((row) => row.id === chapterId);
    const current = index >= 0 ? siblings[index]! : null;
    return context.json({
      mangaId: mwTokenParts.comicId,
      mangaTitle: "",
      chapter: current?.chapter ?? null,
      volume: null,
      title: current?.title ?? null,
      lang: "zh",
      pages: files.map((url) => wcImageProxy(mwCdn(url))),
      prev: index > 0 ? siblings[index - 1]!.id : null,
      next: index >= 0 && index < siblings.length - 1 ? siblings[index + 1]!.id : null,
      total: siblings.length,
      index,
      source: "manwa",
    });
  }

  // Weeb Central：token = wc_<seriesId>_<chapterId>
  const wc = parseWcToken(chapterId);
  if (wc) {
    const [files, siblings] = await Promise.all([wcImages(wc.chapterId), wcChapters(wc.seriesId)]);
    if (!files.length) return context.json({ error: "no pages" }, 404);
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

// 漫蛙的图不是明文：前 16 字节是 AES-CBC 的 IV，其余是密文，密钥写在前端 base.js 里。
// 解密后是 WEBP（800×933 这类竖版），Worker 里用 WebCrypto 还原，前端拿到的仍是图片字节。
const MW_AES_KEY = "0B6666A0-BB59-1381-B746-a0E4C9AC";

const looksLikeImage = (bytes: Uint8Array): boolean => {
  if (bytes.length < 4) return false;
  const [a, b] = bytes;
  return (
    (a === 0xff && b === 0xd8) || // JPEG
    (a === 0x89 && b === 0x50) || // PNG
    (a === 0x47 && b === 0x49) || // GIF
    (a === 0x52 && b === 0x49) || // WEBP (RIFF)
    (a === 0x42 && b === 0x4d) // BMP
  );
};

const mwDecrypt = async (buffer: ArrayBuffer): Promise<{ body: ArrayBuffer; type: string } | null> => {
  const bytes = new Uint8Array(buffer);
  if (looksLikeImage(bytes)) {
    const type = bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x89 ? "image/png" : "image/webp";
    return { body: buffer, type };
  }
  if (bytes.length < 32) return null;
  try {
    const iv = bytes.slice(0, 16);
    const ciphertext = bytes.slice(16);
    const keyBytes = new TextEncoder().encode(MW_AES_KEY).slice(0, 32);
    const cryptoKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, ciphertext);
    const head = new Uint8Array(plain).slice(0, 4);
    // RIFF....WEBP
    const isWebp = head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46;
    const isJpeg = head[0] === 0xff && head[1] === 0xd8;
    const isPng = head[0] === 0x89 && head[1] === 0x50;
    return { body: plain, type: isWebp ? "image/webp" : isJpeg ? "image/jpeg" : isPng ? "image/png" : "image/jpeg" };
  } catch (error) {
    console.error("manwa decrypt failed", String(error));
    return null;
  }
};

// 页图代理：/api/md/img/u_<base64url>（Weeb Central）或 /api/md/img/<mdChapterId>/<file>（MangaDex）。
app.get("/md/img/:chapterId/:file?", async (context) => {
  const chapterId = context.req.param("chapterId");
  const file = context.req.param("file");
  const upstreamUrl = decodeImageToken(chapterId);
  if (upstreamUrl) {
    // v2：漫蛙图在 v1 时代被当成密文缓存过，换 key 避免旧脏数据继续发。
    const cacheKey = new Request("https://moji.internal/wc-img/v2/" + chapterId);
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
    // 漫蛙的图走自己的 CDN，Referer 给漫蛙；其余仍按 Weeb Central 发。
    const isManwa = /manwauu|mhttu|mwzu|52\.128\.238\.250|38\.246\.114\.12/.test(upstreamUrl);
    if (isManwa) {
      // 三套 CDN 互为备份：任一域名抖动就换下一个，而不是把 502 直接甩给读者。
      // （裸 IP:端口 在 Workers 里会因 SNI 不匹配被 403，所以只轮换域名。）
      const hosts = ["https://tu.mhttu.cc", "https://tu.mwzu.cc"];
      const path = upstreamUrl.replace(/^https:\/\/[^/]+/, "");
      let lastStatus = 0;
      for (const host of hosts) {
        const attempt = await fetchWithRetry(
          host + path,
          { headers: { "User-Agent": WC_UA, Referer: MW_ORIGIN + "/" } },
          "manwa-img",
        );
        if (isFailure(attempt)) {
          lastStatus = attempt.status ?? 0;
          continue;
        }
        const plain = await mwDecrypt(await attempt.arrayBuffer());
        if (!plain) {
          lastStatus = 502;
          continue;
        }
        const out = new Response(plain.body, {
          headers: {
            "content-type": plain.type,
            "content-length": String(plain.body.byteLength),
            "cache-control": "public, max-age=31536000, immutable",
            "access-control-allow-origin": "*",
          },
        });
        context.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone()).catch(() => {}));
        return out;
      }
      return context.json({ error: "upstream " + (lastStatus || 502) }, 502);
    }
    const res = await fetch(upstreamUrl, {
      headers: { "User-Agent": WC_UA, Referer: WC_ORIGIN + "/" },
    });
    if (!res.ok) return context.json({ error: "upstream " + res.status }, 502);
    const out = new Response(res.body, {
      headers: {
        "content-type": res.headers.get("content-type") ?? "image/png",
        "content-length": res.headers.get("content-length") ?? "",
        "cache-control": "public, max-age=31536000, immutable",
        "access-control-allow-origin": "*",
      },
    });
    context.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone()).catch(() => {}));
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
  context.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone()).catch(() => {}));
  return out;
});

const communityDb: MiddlewareHandler<{ Bindings: Bindings }> = async (c,next) => {
  const upstream = c.env.MOJI_SOCIAL_HYPERDRIVE?.connectionString;
  const url = upstream || c.env.MOJI_SOCIAL_DATABASE_URL;
  if (!url) { await next(); return; }
  let pg: ReturnType<typeof openSocialPostgres>;
  try { pg = openSocialPostgres(url, c.env.MOJI_SOCIAL_DB_LOCAL_DEV === "1", !!upstream); }
  catch { return c.json({error:"社区数据库暂不可用"},503); }
  c.env = { ...c.env, MOJI_CATALOG_DB: c.env.DB, DB: pg.db };
  try { await next(); }
  finally { await pg.close().catch(() => undefined); }
};
app.use("/account/*", communityDb);
app.use("/social/*", communityDb);
app.use("/recommendations/*", communityDb);
app.route("/recommendations", recommendationRoutes());
app.use("/membership/*", communityDb);
app.route("/membership", membershipRoutes());
app.use("/wallet/*", communityDb);
app.route("/wallet", unifiedWalletRoutes());
app.route("/v1/manga", developerMangaApiRoutes());
app.use("/admin/*", communityDb);
app.route("/admin", createAdminRoutes());
app.get("/social/health", async c => {
  c.header("Cache-Control","no-store");
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ok:true,backend:(c.env.MOJI_SOCIAL_HYPERDRIVE || c.env.MOJI_SOCIAL_DATABASE_URL)?"postgres":"d1"});
  } catch { return c.json({ok:false,error:"社区数据库暂不可用"},503); }
});
app.get("/status/quota", async (c) => {
  const cacheKey = new Request("https://moji.lilyco42.top/api/status/quota");
  const cached = await caches.default.match(cacheKey).catch(() => undefined);
  if (cached) return cached;
  const snapshot = await readSiteQuota(c.env);
  const res = new Response(JSON.stringify({ ok: true, ...snapshot }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, s-maxage=60",
      "Access-Control-Allow-Origin": "*",
    },
  });
  try {
    c.executionCtx.waitUntil(caches.default.put(cacheKey, res.clone()));
  } catch {
    // ignore outside worker executionCtx
  }
  return res;
});
app.route("/lilyco", createLilycoIssuer());
app.route("/account", createAuthRoutes());
app.get("/social/archive-week", getArchiveWeek);
app.get("/social/rank", getSocialRank);
app.route("/social", socialRoutes(async (id, req, env) => {
  const appEnv = env as Bindings;
  const catalogEnv = { ...appEnv, DB: appEnv.MOJI_CATALOG_DB ?? appEnv.DB };
  let bucket = 0;
  for (let i=0; i<id.length; i++) bucket=(Math.imul(bucket,31)+id.charCodeAt(i))&255;
  try {
    const indexed = await catalogEnv.ASSETS.fetch(new Request(new URL("/search/work-ids/" + bucket + ".json", req.url)));
    if (indexed.ok) {
      const rows = await indexed.json() as [string,string][];
      const value = Array.isArray(rows) ? rows.find(row => row[0] === id)?.[1] : undefined;
      if (typeof value === "string" && value) return value;
    }
  } catch { /* can fall back to the existing metadata route */ }
  const response = await app.fetch(new Request(new URL("/api/series/" + encodeURIComponent(id), req.url)), catalogEnv);
  if (!response.ok) return null;
  const data = await response.json() as { id?: string; title?: string };
  return data.id === id && typeof data.title === "string" ? data.title : null;
}));

export const onRequest = handle(app);