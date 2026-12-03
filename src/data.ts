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
    readablePromise = fetch("/readable.json")
      .then((response) => {
        if (!response.ok) throw new Error(`readable ${response.status}`);
        return response.json() as Promise<Readable>;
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

const get = async (path: string): Promise<Entry[] | null> => {
  try {
    const response = await fetch(path);
    if (!response.ok) return null;
    const payload = (await response.json()) as { items: Entry[] };
    return payload.items;
  } catch {
    return null;
  }
};

export const trending = (limit = 12): Promise<Entry[] | null> => get(`/api/trending?limit=${limit}`);

export const search = (query: string, limit = 40): Promise<Entry[] | null> =>
  get(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}`);

export const detail = async (id: string): Promise<Record<string, unknown> | null> => {
  try {
    const response = await fetch(`/api/series/${encodeURIComponent(id)}`);
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
};

// 静态兜底检索（仅在 API 不可用时使用）。
let lowered: string[] | null = null;

export function localSearch(catalog: Catalog, query: string, limit = 40): Entry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  if (!lowered) lowered = catalog.items.map((entry) => entry[1].toLowerCase());
  const titles = lowered;
  const hits: { entry: Entry; score: number }[] = [];
  for (let index = 0; index < titles.length; index += 1) {
    const title = titles[index]!;
    const at = title.indexOf(needle);
    if (at < 0) continue;
    let score = 1000 - at * 4;
    if (at === 0) score += 600;
    else if (title[at - 1] === " " || title[at - 1] === ":") score += 300;
    if (title.length === needle.length) score += 800;
    const entry = catalog.items[index]!;
    score += Math.min(200, Math.log10(1 + entry[3]) * 40);
    hits.push({ entry, score });
  }
  hits.sort((left, right) => right.score - left.score);
  return hits.slice(0, limit).map((hit) => hit.entry);
}

export const coverUrl = (stem: string): string => `/covers/${stem}.avif`;

export const sourceLabel = (source: string): string => (source === "kitsu" ? "Kitsu" : "MangaDex");
