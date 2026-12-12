import sourceTitles from "../shared/search-source-titles.json" with { type: "json" };
import {normalizeSearchText,searchWords,respectsMixedSearch} from "../shared/search-text.ts";
import {readableAliasRows} from "../shared/readable-search.ts";
import queryAliases from "../shared/search-aliases.json" with { type: "json" };
// 站点数据层：优先走 Pages Functions + D1（/api/*），失败时退回静态 catalog.json。

export type Entry = [id: string, title: string, year: number, popularity: number, cover: string, source: string];

export type Catalog = {
  generated_at: string;
  count: number;
  items: Entry[];
};

export type ReadableChapter = {
  id: string;
  title: string;
  pageCount:number;
  pages: string[];
  source_url: string | null;
  translation: string | null;
};

export type ReadableSeries = {
  id: string;
  title: string;
  summary: string;
  cover: string | null;
  author: string | null;
  license: string | null;
  license_url: string | null;
  source_url: string | null;
  chapters: ReadableChapter[];
};

export type Readable = {
  generated_at: string;
  pages: number;
  series: ReadableSeries[];
};

let readablePromise: Promise<Readable> | null = null;
let fallbackPromise: Promise<Catalog> | null = null;

export function loadReadable(): Promise<Readable> {
  if (!readablePromise) {
    readablePromise = fetch("/search/reader-index.json")
      .then(async (response) => {
        if (!response.ok) throw new Error(`readable ${response.status}`);
        const data = await response.json() as Readable;
        for (const item of data.series) if (item.cover) item.cover=coverUrl(item.cover);
        return data;
      })
      .catch((error) => {
        readablePromise = null;
        throw error;
      });
  }
  return readablePromise;
}

// 兜底索引只含人气前 2 万条（1.5 MB / br 后 369 KB），用于 Functions 不可用时仍能本地搜索。
export function loadFallback(): Promise<Catalog> {
  if (!fallbackPromise) {
    fallbackPromise = fetch("/catalog-lite.json")
      .then((response) => {
        if (!response.ok) throw new Error(`catalog ${response.status}`);
        return response.json() as Promise<Catalog>;
      })
      .catch((error) => {
        fallbackPromise = null;
        throw error;
      });
  }
  return fallbackPromise;
}

const get = async (path: string, signal?: AbortSignal): Promise<Entry[] | null> => {
  try {
    const response = await fetch(path, {signal});
    if (!response.ok) return null;
    const payload = (await response.json()) as { items: Entry[] };
    return payload.items;
  } catch {
    return null;
  }
};

export const trending = (limit = 12): Promise<Entry[] | null> => get(`/api/trending?limit=${limit}`);

type SearchDetail = {items: Entry[]; partial: boolean};
async function serverSearch(query: string, limit: number, signal?: AbortSignal, complete = false): Promise<SearchDetail | null> {
  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}` + (complete?"&complete=1":""),{signal});
    if(!response.ok) return null;
    const payload=await response.json() as {items?:Entry[]};
    return Array.isArray(payload.items) ? {items:payload.items,partial:response.headers.get("x-moji-search-partial")==="1"}:null;
  } catch {return null;}
}
export const search = async (query: string, limit = 40, signal?: AbortSignal): Promise<Entry[] | null> =>
  (await serverSearch(query,limit,signal))?.items??null;

export async function searchWithFallbackDetail(query: string, limit = 40, signal?: AbortSignal, complete = false): Promise<SearchDetail> {
  const empty = {items:[],partial:false};
  if (signal?.aborted || !query.trim()) return empty;
  const result = await serverSearch(query, limit, signal, complete);
  if (signal?.aborted) return empty;
  if(complete&&!result)throw new Error("full search unavailable");
  const readable=readableAliasRows(query);
  if (result?.items.length) {
    const present=new Set(result.items.map(row=>row[0]));
    const add=readable.filter(row=>!present.has(row[0]));
    return add.length?{...result,items:[...add,...result.items].slice(0,limit)}:result;
  }
  if(readable.length)return {items:readable.slice(0,limit),partial:result?.partial??false};
  const fallback = await localSearchWords(query, limit);
  return signal?.aborted ? empty : {items:fallback,partial:false};
}
export async function searchWithFallback(query: string, limit = 40, signal?: AbortSignal): Promise<Entry[]> {
  return (await searchWithFallbackDetail(query,limit,signal)).items;
}

export const detail = async (id: string): Promise<Record<string, unknown> | null> => {
  try {
    const response = await fetch(`/api/series/${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
};

// ---- 静态分片兜底：Functions 不可用（D1 读额度耗尽 / Supabase 未配置）时用 ----
// public/search/<bucket>.json 由 scripts/build-search-shards.mjs 生成，按标题首字符分桶，
// 每次搜索只拉一个分片（最大 1.0 MB / 边缘 br 后约 300 KB），不整表下发。

// 记住本次会话里见过的条目，详情页在 /api/series/* 挂掉时靠它兜底。
const known = new Map<string, Entry>();

export function rememberEntries(entries: Entry[]): void {
  for (const entry of entries) known.set(entry[0], entry);
}

export function lookupEntry(id: string): Entry | undefined {
  return known.get(id);
}

// 首页建议词与常见中文译名：本地兜底检索也要和 /api/search 用同一套映射。

const canonicalQuery = (query: string): string => {
  const trimmed = query.trim();
  const aliases: Record<string,string> = queryAliases;
  const key = Object.hasOwn(aliases,trimmed) ? trimmed : trimmed.toLowerCase();
  const normalized=normalizeSearchText(trimmed);
  const external: Record<string,string> = sourceTitles;
  return Object.hasOwn(aliases,key) ? aliases[key]! : Object.hasOwn(aliases, normalized) ? aliases[normalized]! : Object.hasOwn(external,normalized) ? external[normalized]! : trimmed;
};

// 与 scripts/build-search-shards.mjs 的 bucketOf 保持一致：改这里必须同步改脚本。
export function shardBucket(query: string): string {
  const text = query.trimStart();
  if (!text) return "u0";
  const char = text[0]!;
  const lower = char.toLowerCase();
  if (lower >= "a" && lower <= "z") return lower;
  if (lower >= "0" && lower <= "9") return "0";
  const folded = lower.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  if (folded && folded[0]! >= "a" && folded[0]! <= "z") return folded[0]!;
  return "u" + ((char.codePointAt(0) ?? 0) % 8);
}

const shardPromises = new Map<string, Promise<Entry[]>>();

export function loadShard(bucket: string): Promise<Entry[]> {
  const cached = shardPromises.get(bucket);
  if (cached) return cached;
  const promise = fetch(`/search/${bucket}.json`)
    .then((response) => {
      if (!response.ok) throw new Error(`shard ${response.status}`);
      return response.json() as Promise<{ items: Entry[] }>;
    })
    .then((payload) => {
      rememberEntries(payload.items);
      return payload.items;
    })
    .catch((error) => {
      shardPromises.delete(bucket);
      throw error;
    });
  shardPromises.set(bucket, promise);
  return promise;
}

// 热门榜兜底：/search/hot.json 是排除可读作品后的真实热度前 200。
let hotPromise: Promise<Entry[]> | null = null;

export function loadHot(): Promise<Entry[]> {
  if (!hotPromise) {
    hotPromise = fetch("/search/hot.json")
      .then((response) => {
        if (!response.ok) throw new Error(`hot ${response.status}`);
        return response.json() as Promise<{ items: Entry[] }>;
      })
      .then((payload) => {
        rememberEntries(payload.items);
        return payload.items;
      })
      .catch((error) => {
        hotPromise = null;
        throw error;
      });
  }
  return hotPromise;
}

// 打分规则与 /api/search 的前缀优先一致：命中位置越靠前、整词命中、热度越高，排得越前。
function rank(entries: Entry[], needle: string, limit: number): Entry[] {
  const hits: { entry: Entry; score: number }[] = [];
  for (const entry of entries) {
    const rawTitle=entry[1].toLowerCase();
    const title=rawTitle.includes(needle)?rawTitle:normalizeSearchText(rawTitle);
    const at = title.indexOf(needle);
    if (at < 0) continue;
    let score = 1000 - at * 4;
    if (at === 0) score += 600;
    else if (title[at - 1] === " " || title[at - 1] === ":") score += 300;
    if (title.length === needle.length) score += 800;
    score += Math.min(200, Math.log10(1 + entry[3]) * 40);
    hits.push({ entry, score });
  }
  hits.sort((left, right) => right.score - left.score);
  return hits.slice(0, limit).map((hit) => hit.entry);
}

// 旧接口：整表内存检索，仍被 /catalog-lite.json 路径使用。
export function localSearch(catalog: Catalog, query: string, limit = 40): Entry[] {
  const needle=normalizeSearchText(canonicalQuery(query));
  if (!needle) return [];
  return rank(catalog.items, needle, limit);
}

// 分片检索：只拉命中首字符的那一个桶。
export async function localSearchShards(query: string, limit = 40): Promise<Entry[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const items = await loadShard(shardBucket(needle));
  return rank(items, needle, limit);
}

// ---- 在线试读（MangaDex 代理）----
export type MdChapter = {
  id: string;
  chapter: string | null;
  volume: string | null;
  title: string | null;
  lang: string;
  pages: number;
};

export type MdChapterPages = {
  mangaId: string;
  mangaTitle: string;
  chapter: string | null;
  volume: string | null;
  title: string | null;
  lang: string;
  pages: string[];
  prev: string | null;
  next: string | null;
  total: number;
  index: number;
  source?: string;
};

export type MdSeries = {
  mangaId: string;
  title?: string;
  cover?: string;
  author?: string;
  tags?: string;
  intro?: string;
  status?: number;
  source?: string;
  approx?: boolean;
  chapters: MdChapter[];
  total: number;
};

// 按本地目录 id / 标题反查 MangaDex，拿到可读章节表。
export async function mdFind(id: string, title: string): Promise<MdSeries | null> {
  try {
    const response = await fetch(
      "/api/md/find?id=" + encodeURIComponent(id) + "&title=" + encodeURIComponent(title),
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as MdSeries;
    return payload.chapters?.length ? payload : null;
  } catch {
    return null;
  }
}

export async function mdChapter(chapterId: string, signal = AbortSignal.timeout(20000)): Promise<MdChapterPages> {
  const response = await fetch("/api/md/chapter/" + encodeURIComponent(chapterId), {signal,headers:{"X-Moji-Reader":"1"}});
  if(response.status===429&&response.headers.get("x-moji-quota")==="exhausted")throw new Error("quota");
  if (!response.ok) throw new Error(String(response.status));
  const data: MdChapterPages = await response.json();
  if (!Array.isArray(data?.pages) || !data.pages.length || !data.pages.every(src => typeof src === "string" && src.trim()))
    throw new Error("no_pages");
  return data;
}

export const mdLangLabel = (lang: string): string => {
  const map: Record<string, string> = {
    "zh-hans": "简中",
    "zh-hk": "繁中(港)",
    "zh-hant": "繁中",
    "zh-tw": "繁中(台)",
    en: "英",
    ja: "日",
    "ko-ro": "韩",
    raw: "英",
    zh: "中文",
  };
  return map[lang] ?? lang;
};

// ---- 词索引：解决「标题中段词」跨桶搜不到 ----------------
// public/search/words/<字母>.json 形如 { term: [[桶, 桶内下标], ...] }，由同一个脚本生成，
// 每词只保留热度前 12 条，值只存指针（不重复存整条记录），所以 43,764 个词只占 1.9 MB。
type Posting = [bucket: string, index: number];
type WordIndex = Record<string, Posting[]>;

const wordPromises = new Map<string, Promise<WordIndex>>();

export function loadWordIndex(letter: string): Promise<WordIndex> {
  const cached = wordPromises.get(letter);
  if (cached) return cached;
  const promise = fetch(`/search/words/${letter}.json`)
    .then((response) => {
      if (!response.ok) throw new Error(`words ${response.status}`);
      return response.json() as Promise<WordIndex>;
    })
    .catch((error) => {
      wordPromises.delete(letter);
      throw error;
    });
  wordPromises.set(letter, promise);
  return promise;
}

const termPostings = async (term: string): Promise<Posting[]> => {
  try {
    const index = await loadWordIndex(term[0]!);
    return index[term] ?? [];
  } catch {
    return [];
  }
};

// 取候选：单词直接用它的 postings；多词优先取交集（搜 "old doc" 应给 Old Doc Yak），
// 交集为空再退化成并集，按命中的词数排序。
async function wordCandidates(query: string, cap = 48): Promise<Posting[]> {
  const tokens=searchWords(query);
  if (!tokens.length) return [];
  const lists = await Promise.all(tokens.map((token) => termPostings(token)));
  if (lists.some((list) => list.length === 0)) return lists[0] ?? [];
  if (lists.length === 1) return (lists[0] ?? []).slice(0, cap);
  const hits = new Map<string, { posting: Posting; count: number; order: number }>();
  lists.forEach((list, rankIndex) => {
    for (const posting of list) {
      const key = posting[0] + "#" + posting[1];
      const seen = hits.get(key);
      if (seen) seen.count += 1;
      else hits.set(key, { posting, count: 1, order: rankIndex });
    }
  });
  const ranked = [...hits.values()].sort((left, right) => right.count - left.count || left.order - right.order);
  const full = ranked.filter((item) => item.count === tokens.length);
  return (full.length ? full : ranked).slice(0, cap).map((item) => item.posting);
}

// ---- 汉字二元组索引 ----
// 中文没有词边界，拉丁词索引对「欺妻复欺妻」这类查询完全无效；
// public/search/cjk.json 存 二元组 -> postings，取前两个二元组求交即可召回同字异序标题。
type CjkIndex = Record<string, Posting[]>;

let cjkPromise: Promise<CjkIndex> | null = null;

export function loadCjkIndex(): Promise<CjkIndex> {
  if (cjkPromise) return cjkPromise;
  cjkPromise = fetch("/search/cjk.json")
    .then((response) => {
      if (!response.ok) throw new Error(`cjk ${response.status}`);
      return response.json() as Promise<CjkIndex>;
    })
    .catch((error) => {
      cjkPromise = null;
      throw error;
    });
  return cjkPromise;
}

const cjkGrams = (text: string): string[] => {
  const chars = text.replace(/[^\u4e00-\u9fff]/g, "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const gram = chars.slice(i, i + 2);
    if (seen.has(gram)) continue;
    seen.add(gram);
    out.push(gram);
  }
  return out;
};

// 字符多重集重合度：真名《欺妻复妻欺》与查询《欺妻复欺妻》字全同只是顺序不同 → 1.0
const cjkOverlap = (query: string, title: string): number => {
  const wanted = query.replace(/[^\u4e00-\u9fff]/g, "").split("");
  if (!wanted.length) return 0;
  const pool = new Map<string, number>();
  for (const char of title.replace(/[^\u4e00-\u9fff]/g, "")) pool.set(char, (pool.get(char) ?? 0) + 1);
  let hit = 0;
  for (const char of wanted) {
    const left = pool.get(char) ?? 0;
    if (left > 0) {
      hit += 1;
      pool.set(char, left - 1);
    }
  }
  return hit / wanted.length;
};

const cjkCandidates = async (query: string, cap = 48): Promise<Posting[]> => {
  const grams = cjkGrams(query);
  if (!grams.length) return [];
  let index: CjkIndex;
  try {
    index = await loadCjkIndex();
  } catch {
    return [];
  }
  const lists = grams.map((gram) => index[gram] ?? []).filter((list) => list.length);
  if (!lists.length) return [];
  if (lists.length === 1) return (lists[0] ?? []).slice(0, cap);
  // 用最短的两张表求交，命中「同字异序」这类标题
  const sorted = [...lists].sort((left, right) => left.length - right.length).slice(0, 2);
  const keyOf = (posting: Posting): string => posting[0] + "#" + posting[1];
  const small = new Set(sorted[0]!.map(keyOf));
  const hit = sorted[1]!.filter((posting) => small.has(keyOf(posting)));
  if (hit.length) return hit.slice(0, cap);
  const union = new Map<string, Posting>();
  for (const list of lists) for (const posting of list) union.set(keyOf(posting), posting);
  return [...union.values()].slice(0, cap);
};

// 中文查询专用：二元组召回 → 分片解引用 → 字符重合度排序。
export async function localSearchCjk(query: string, limit = 40): Promise<Entry[]> {
  const postings = await cjkCandidates(query);
  if (!postings.length) return [];
  const buckets = new Map<string, number[]>();
  for (const [bucket, index] of postings) {
    const list = buckets.get(bucket);
    if (list) list.push(index);
    else buckets.set(bucket, [index]);
  }
  const rows = new Map<string, Entry[]>();
  await Promise.all(
    [...buckets.keys()].map(async (bucket) => {
      try {
        rows.set(bucket, await loadShard(bucket));
      } catch {
        rows.set(bucket, []);
      }
    }),
  );
  const scored: { entry: Entry; score: number }[] = [];
  const seen = new Set<string>();
  for (const [bucket, indexes] of buckets) {
    const list = rows.get(bucket) ?? [];
    for (const index of indexes) {
      const entry = list[index];
      if (!entry || seen.has(entry[0])) continue;
      seen.add(entry[0]);
      const overlap = cjkOverlap(query, entry[1]);
      if (overlap < 0.5) continue;
      scored.push({ entry, score: overlap * 1000 + (entry[1] === query ? 500 : 0) });
    }
  }
  scored.sort((left, right) => right.score - left.score);
  return scored.slice(0, limit).map((row) => row.entry);
}

// 分片检索升级版：词索引给候选 → 首字符分片解引用 → 统一打分。
// 纯 CJK 或短于 3 字符的查询没有词条，直接走单桶分片。
export async function localSearchWords(query: string, limit = 40): Promise<Entry[]> {
  const needle=normalizeSearchText(canonicalQuery(query));
  if (!needle) return [];
  // 纯中文查询走二元组索引；拉丁查询仍用词索引。
  if (/[\u4e00-\u9fff]/.test(needle)) {
    const cjk = await localSearchCjk(needle, limit);
    if (cjk.length) return cjk.filter(row=>respectsMixedSearch(needle,row[1]));
  }
  const home = shardBucket(needle);
  const [shard, postings] = await Promise.all([
    loadShard(home).catch(() => [] as Entry[]),
    wordCandidates(needle),
  ]);
  // 词条里的 postings 已按热度降序，这里只保留前 MAX_BUCKETS 个桶：
  // 否则一个常见词会把二十几个分片（约 6 MB）全拉下来，得不偿失。
  const MAX_BUCKETS = 3;
  const byBucket = new Map<string, number[]>();
  for (const [bucket, index] of postings) {
    const list = byBucket.get(bucket);
    if (list) list.push(index);
    else if (byBucket.size < MAX_BUCKETS) byBucket.set(bucket, [index]);
  }
  // 只拉候选真正落到的桶（多词查询通常 2–4 个），主页桶复用上面的结果。
  const bucketEntries = new Map<string, Entry[]>([[home, shard]]);
  await Promise.all(
    [...byBucket.keys()]
      .filter((bucket) => bucket !== home)
      .map(async (bucket) => {
        try {
          bucketEntries.set(bucket, await loadShard(bucket));
        } catch {
          bucketEntries.set(bucket, []);
        }
      }),
  );
  const fromWords: Entry[] = [];
  const seen = new Set<string>();
  for (const [bucket, indexes] of byBucket) {
    const rows = bucketEntries.get(bucket) ?? [];
    for (const index of indexes) {
      const entry = rows[index];
      if (!entry || seen.has(entry[0])) continue;
      seen.add(entry[0]);
      fromWords.push(entry);
    }
  }
  const result = rank(fromWords, needle, limit);
  const picked = new Set(result.map((entry) => entry[0]));
  for (const entry of rank(shard, needle, limit)) {
    if (result.length >= limit) break;
    if (picked.has(entry[0])) continue;
    picked.add(entry[0]);
    result.push(entry);
  }
  // 词索引命中的条目即使不含完整短语（词序被打散）也补进去，热度高的在前。
  const rest = fromWords.filter((entry) => !picked.has(entry[0])).sort((left, right) => (right[3] ?? 0) - (left[3] ?? 0));
  for (const entry of rest) {
    if (result.length >= limit) break;
    if (picked.has(entry[0])) continue;
    picked.add(entry[0]);
    result.push(entry);
  }
  return result;
}
// 媒体走同源鉴权，旧域名仅用于解析目录里的路径。
// 站内相对路径（/pages/**、/covers/**）统一补上媒体域，已经是绝对地址的原样返回；
// 裸 stem（kitsu-123）按封面约定拼成 /covers/<stem>.avif。
export const MEDIA_BASE = "";

export const coverUrl = (stem: string): string => {
  if(stem.startsWith("https://media.lilyco42.top/covers/"))return new URL(stem).pathname;
  if (stem.startsWith("http://") || stem.startsWith("https://")) return stem;
  // /api/** 是本站函数（漫蛙封面与页图都走 /api/md/img 代理），不能拼媒体域。
  if (stem.startsWith("/api/")) return stem;
  if (stem.startsWith("/")) return MEDIA_BASE + stem;
  return `${MEDIA_BASE}/covers/${stem}.avif`;
};

export const sourceLabel = (source: string): string =>
  source === "kitsu"
    ? "Kitsu"
    : source === "mangadex"
      ? "MangaDex"
      : source === "readable"
        ? "可读全文"
        : source === "manwa"
          ? "漫蛙"
          : source === "weebcentral"
            ? "Weeb Central"
            : source;
