import { isRecommendationGenre, recommendationGenres, type RecommendationGenre } from "./recommend-rank";

export type TaggedWork = {
  id: string;
  title: string;
  genres: readonly RecommendationGenre[];
  cover?: string;
  author?: string;
};

export type WorkEngagement = { likes?: number; favorites?: number; commenters?: number };

export type CoOccurrenceSignal = {
  /** Cosine/normalized item-item collaborative filtering score (0..1+) */
  score: number;
  /** Number of distinct opt-in peers who co-engaged */
  peers: number;
};

export type RecommendationSignalKind =
  | "collaborative"
  | "graph"
  | "browsing"
  | "persona"
  | "popular"
  | "curated";

export type RankedTaggedWork = TaggedWork & {
  reason: string;
  signal: RecommendationSignalKind;
  matchPct?: number;
};

export type PersonaGenreWeight = {
  id: RecommendationGenre;
  label: string;
  pct: number;
};

export type ReaderPersona = {
  archetype: string;
  topGenres: PersonaGenreWeight[];
  browsingCount: number;
  collaborativePeers: number;
  authorCount: number;
};

type RankOptions = {
  candidates: readonly TaggedWork[];
  preferred?: readonly RecommendationGenre[];
  historyGenres?: readonly RecommendationGenre[];
  /** Recency-decayed reading/browsing history genre weights */
  browsingGenres?: readonly { genre: RecommendationGenre; weight: number }[];
  /** Author citation/affinity weights derived from reading history & reactions */
  authorWeights?: ReadonlyMap<string, number>;
  /** Item-item collaborative filtering (similar readers co-engagement) */
  coOccurrence?: ReadonlyMap<string, CoOccurrenceSignal>;
  engagement?: ReadonlyMap<string, WorkEngagement>;
  cohort?: ReadonlyMap<string, number>;
  exclude?: ReadonlySet<string>;
  limit?: number;
};

const MIN_COHORT_USERS = 5;
const CAP = 512;
const amount = (n: number | undefined, max: number) =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(max, n) : 0;
const distinctGenres = (values: readonly RecommendationGenre[]) => [
  ...new Set(values.filter(isRecommendationGenre)),
];

const ARCHETYPES: Record<string, string> = {
  "fantasy+adventure": "奇幻冒险探索者",
  "fantasy+mystery": "异界谜题追寻者",
  "sci-fi+mystery": "硬核推理漫迷",
  "slice-of-life+humor": "轻松日常治愈派",
  "history+adventure": "史诗历史鉴赏家",
  "education+history": "深度人文读者",
};

export function buildReaderPersona({
  preferred = [],
  historyGenres = [],
  browsingGenres = [],
  authorWeights,
  coOccurrence,
  browsingCount = 0,
}: {
  preferred?: readonly RecommendationGenre[];
  historyGenres?: readonly RecommendationGenre[];
  browsingGenres?: readonly { genre: RecommendationGenre; weight: number }[];
  authorWeights?: ReadonlyMap<string, number>;
  coOccurrence?: ReadonlyMap<string, CoOccurrenceSignal>;
  browsingCount?: number;
}): ReaderPersona {
  const scores = new Map<RecommendationGenre, number>();
  for (const g of distinctGenres(preferred)) {
    scores.set(g, (scores.get(g) ?? 0) + 4);
  }
  const histCounts = new Map<RecommendationGenre, number>();
  for (const g of historyGenres.slice(0, 160)) {
    if (isRecommendationGenre(g)) {
      histCounts.set(g, Math.min(6, (histCounts.get(g) ?? 0) + 1));
    }
  }
  for (const [g, count] of histCounts) {
    scores.set(g, (scores.get(g) ?? 0) + Math.min(3, Math.log2(1 + count)));
  }
  for (const entry of browsingGenres) {
    if (!isRecommendationGenre(entry.genre) || !(entry.weight > 0)) continue;
    scores.set(entry.genre, (scores.get(entry.genre) ?? 0) + Math.min(3.5, entry.weight));
  }

  const total = [...scores.values()].reduce((sum, v) => sum + v, 0);
  const topGenres: PersonaGenreWeight[] =
    total > 0
      ? [...scores.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([id, value]) => ({
            id,
            label: recommendationGenres[id],
            pct: Math.max(1, Math.round((value / total) * 100)),
          }))
      : [];

  let archetype = "多元探索漫迷";
  if (topGenres.length >= 2) {
    const pairA = `${topGenres[0].id}+${topGenres[1].id}`;
    const pairB = `${topGenres[1].id}+${topGenres[0].id}`;
    archetype =
      ARCHETYPES[pairA] ??
      ARCHETYPES[pairB] ??
      `${topGenres[0].label} × ${topGenres[1].label} 读者`;
  } else if (topGenres.length === 1) {
    archetype = `${topGenres[0].label}偏好读者`;
  }

  let collaborativePeers = 0;
  if (coOccurrence) {
    for (const sig of coOccurrence.values()) {
      collaborativePeers = Math.max(collaborativePeers, sig.peers);
    }
  }

  return {
    archetype,
    topGenres,
    browsingCount,
    collaborativePeers,
    authorCount: authorWeights?.size ?? 0,
  };
}

export function rankTaggedWorks({
  candidates,
  preferred = [],
  historyGenres = [],
  browsingGenres = [],
  authorWeights,
  coOccurrence,
  engagement,
  cohort,
  exclude,
  limit = 12,
}: RankOptions): RankedTaggedWork[] {
  const wanted = new Set(distinctGenres(preferred));
  const history = new Map<RecommendationGenre, number>();
  for (const genre of historyGenres.slice(0, 160)) {
    if (isRecommendationGenre(genre)) history.set(genre, Math.min(6, (history.get(genre) ?? 0) + 1));
  }
  const browsing = new Map<RecommendationGenre, number>();
  for (const entry of browsingGenres) {
    if (isRecommendationGenre(entry.genre) && entry.weight > 0) {
      browsing.set(entry.genre, Math.min(4, (browsing.get(entry.genre) ?? 0) + entry.weight));
    }
  }

  // Inverse Document Frequency (IDF) over candidate pool so niche genres aren't drowned by generic tags
  const docFreq = new Map<RecommendationGenre, number>();
  const sliced = candidates.slice(0, CAP);
  for (const item of sliced) {
    for (const g of distinctGenres(item.genres)) {
      docFreq.set(g, (docFreq.get(g) ?? 0) + 1);
    }
  }
  const idf = (g: RecommendationGenre) => {
    const n = Math.max(1, sliced.length);
    const df = docFreq.get(g) ?? 1;
    return 1 + 0.25 * Math.log(1 + n / df);
  };

  const weight = (genre: RecommendationGenre) =>
    (wanted.has(genre) ? 4 : 0) +
    Math.min(3, Math.log2(1 + (history.get(genre) ?? 0))) +
    Math.min(3.2, browsing.get(genre) ?? 0);

  const allGenres = Object.keys(recommendationGenres) as RecommendationGenre[];
  const length = Math.sqrt(allGenres.reduce((sum, g) => sum + (weight(g) * idf(g)) ** 2, 0));

  // 2-hop citation/graph propagation: aggregate author & genre energy from co-occurring items
  const propagatedAuthor = new Map<string, number>();
  const propagatedGenre = new Map<RecommendationGenre, number>();
  if (coOccurrence && coOccurrence.size > 0) {
    for (const item of sliced) {
      const cf = coOccurrence.get(item.id);
      if (!cf || cf.score <= 0) continue;
      const energy = Math.min(1.8, cf.score * 0.45);
      if (item.author) {
        propagatedAuthor.set(
          item.author,
          Math.min(2.2, (propagatedAuthor.get(item.author) ?? 0) + energy),
        );
      }
      for (const g of distinctGenres(item.genres)) {
        propagatedGenre.set(g, Math.min(1.5, (propagatedGenre.get(g) ?? 0) + energy * 0.35));
      }
    }
  }

  const selected: RankedTaggedWork[] = [];
  const seen = new Set<string>();
  const usedGenre = new Map<RecommendationGenre, number>();
  const usedAuthor = new Map<string, number>();
  const max = Math.max(0, Math.min(30, Number.isFinite(limit) ? Math.floor(limit) : 12));

  const pool = sliced.flatMap((item) => {
    if (!item.id || !item.title || seen.has(item.id) || exclude?.has(item.id)) return [];
    const genres = distinctGenres(item.genres);
    if (!genres.length) return [];
    seen.add(item.id);

    const itemNorm = Math.sqrt(genres.reduce((sum, g) => sum + idf(g) ** 2, 0));
    const similarity =
      length && itemNorm
        ? genres.reduce((sum, g) => sum + weight(g) * idf(g) * idf(g), 0) / (itemNorm * length)
        : 0;

    // Collaborative filtering (item-item co-engagement)
    const cf = coOccurrence?.get(item.id);
    const cfBoost = cf && cf.score > 0 ? Math.min(2.6, cf.score * 1.45) : 0;

    // Citation / Author-Topic Graph 2-hop score
    const directAuthor = item.author ? Math.min(2.4, authorWeights?.get(item.author) ?? 0) : 0;
    const hopAuthor = item.author ? propagatedAuthor.get(item.author) ?? 0 : 0;
    const hopGenre =
      genres.reduce((sum, g) => sum + (propagatedGenre.get(g) ?? 0), 0) / genres.length;
    const graphBoost = directAuthor + 0.35 * hopAuthor + 0.35 * hopGenre;

    // Combine relevance tier cleanly while preserving strict tier separation for unit tests
    const combinedAffinity = similarity + (cfBoost > 0 ? 0.18 : 0) + (directAuthor > 0 ? 0.15 : 0);
    const relevance =
      combinedAffinity > 0 ? Math.max(1, Math.floor(Math.min(1.25, combinedAffinity) * 20 + 1e-9)) : 0;

    const best = genres.reduce((a, b) => (weight(a) >= weight(b) ? a : b));
    const stats = engagement?.get(item.id);
    const hot =
      0.65 * Math.log1p(amount(stats?.likes, 1000)) +
      0.9 * Math.log1p(amount(stats?.favorites, 1000)) +
      0.35 * Math.log1p(amount(stats?.commenters, 500));

    const votes = cohort?.get(item.id) ?? 0;
    const group =
      similarity > 0 && Number.isSafeInteger(votes) && votes >= MIN_COHORT_USERS
        ? Math.min(2, Math.log1p(votes) / 2)
        : 0;

    return [
      {
        item: { ...item, genres },
        relevance,
        similarity,
        best,
        hot,
        group,
        cfBoost,
        cfPeers: cf?.peers ?? 0,
        directAuthor,
        graphBoost,
        fromBrowsing: (browsing.get(best) ?? 0) > 0 && !wanted.has(best),
      },
    ];
  });

  // Greedy MMR-style diversity selection (penalize repeated primary genre & same author)
  while (pool.length && selected.length < max) {
    let bestIndex = 0;
    const score = (x: (typeof pool)[number]) => {
      const genrePenalty = (usedGenre.get(x.best) ?? 0) * 0.28;
      const authorPenalty = x.item.author ? (usedAuthor.get(x.item.author) ?? 0) * 0.65 : 0;
      return x.hot + x.group + x.cfBoost + x.graphBoost - genrePenalty - authorPenalty;
    };
    for (let i = 1; i < pool.length; i++) {
      const a = pool[i],
        b = pool[bestIndex];
      const delta = a.relevance - b.relevance || score(a) - score(b) || a.similarity - b.similarity;
      if (delta > 0 || (delta === 0 && a.item.id < b.item.id)) bestIndex = i;
    }
    const [picked] = pool.splice(bestIndex, 1);
    const { item, similarity, best, hot, group, cfBoost, cfPeers, directAuthor, fromBrowsing } =
      picked;
    usedGenre.set(best, (usedGenre.get(best) ?? 0) + 1);
    if (item.author) usedAuthor.set(item.author, (usedAuthor.get(item.author) ?? 0) + 1);

    let signal: RecommendationSignalKind = "curated";
    let reason = "站内精选";
    if (cfBoost > 0) {
      signal = "collaborative";
      reason = cfPeers >= 2 ? `同好聚合 · ${cfPeers} 位相似读者常看` : "同好聚合推荐";
    } else if (group > 0) {
      signal = "collaborative";
      reason = "同好也喜欢";
    } else if (directAuthor > 0 && item.author) {
      signal = "graph";
      reason = `同作者关联 · ${item.author}`;
    } else if (fromBrowsing) {
      signal = "browsing";
      reason = `结合你的阅读记录：${recommendationGenres[best]}`;
    } else if (similarity > 0) {
      signal = "persona";
      reason =
        (wanted.has(best) ? "与你选的题材相符：" : "与你最近喜欢的题材相近：") +
        recommendationGenres[best];
    } else if (hot > 0) {
      signal = "popular";
      reason = "站内热门";
    }

    const matchPct =
      similarity > 0 || cfBoost > 0 || directAuthor > 0
        ? Math.min(99, Math.max(55, Math.round(58 + similarity * 32 + Math.min(12, cfBoost * 5))))
        : undefined;

    selected.push({ ...item, reason, signal, ...(matchPct ? { matchPct } : {}) });
  }
  return selected;
}
