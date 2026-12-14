import catalog from "../../../shared/readable-search.json" with { type: "json" };
import type { Context } from "hono";

const PERIODS = { day: 24 * 3600, week: 7 * 24 * 3600, year: 365 * 24 * 3600 } as const;
type Period = keyof typeof PERIODS;
type RankContext = Pick<Context<{ Bindings: { DB: D1Database } }>, "env" | "req" | "json" | "header">;

type RankedWork = {
  id: string;
  title: string;
  href: string;
  score: number;
  likes: number;
  favorites: number;
  comments: number;
};

// Do not allow user-supplied work metadata to turn the chart into an external link.
const seriesHref = (id: string, path: string) =>
  /^#?\/series\/[A-Za-z0-9%._~-]+$/.test(path)
    ? (path.startsWith("#") ? path : "#" + path)
    : "#/series/" + encodeURIComponent(id);

export const RANK_SQL = `
WITH signals AS (
  SELECT work_id,
    sum(CASE WHEN kind = 'like' THEN 1 ELSE 0 END) AS likes,
    sum(CASE WHEN kind = 'favorite' THEN 1 ELSE 0 END) AS favorites,
    0 AS comments
  FROM moji_social_reactions
  WHERE created_at >= ?1 AND created_at <= ?2 AND kind IN ('like', 'favorite')
  GROUP BY work_id
  UNION ALL
  SELECT work_id, 0, 0, count(DISTINCT user_id)
  FROM moji_social_comments
  WHERE created_at >= ?1 AND created_at <= ?2
  GROUP BY work_id
), scores AS (
  SELECT work_id, sum(likes) AS likes, sum(favorites) AS favorites, sum(comments) AS comments,
    sum(likes + 2 * favorites + 3 * comments) AS score
  FROM signals GROUP BY work_id
)
SELECT w.work_id AS id, w.title, w.href, s.score, s.likes, s.favorites, s.comments
FROM scores s JOIN moji_social_works w ON w.work_id = s.work_id
WHERE s.score > 0
ORDER BY s.score DESC, s.likes DESC, s.favorites DESC, w.work_id ASC
LIMIT 24
`;

export async function getSocialRank(c: RankContext) {
  const raw = c.req.query("period") ?? "week";
  if (raw !== "day" && raw !== "week" && raw !== "year") {
    return c.json({ error: "period 只能为 day、week 或 year" }, 400);
  }
  const period: Period = raw;
  const through = Math.floor(Date.now() / 1000);
  const since = through - PERIODS[period];
  try {
    const result = await c.env.DB.prepare(RANK_SQL).bind(since, through).all<RankedWork>();
    if (!result.success) return c.json({ error: "热度榜暂不可用，请稍后再试" }, 503);
    const items = result.results.map((row) => ({ ...row, href: seriesHref(row.id, row.href), score: Number(row.score), likes: Number(row.likes), favorites: Number(row.favorites), comments: Number(row.comments) }));
    // This route returns only public aggregate counts. Never cache a failure.
    c.header("Cache-Control", "public, max-age=30");
    return c.json({ period, since, through, items });
  } catch (error) {
    console.error("social-rank", error instanceof Error ? error.message.slice(0, 160) : "unavailable");
    return c.json({ error: "热度榜暂不可用，请稍后再试" }, 503);
  }
}

// Only catalog IDs leave the community DB. Keep the full chart behind login.
let weekly: { expires: number; ids: string[] } | undefined;
export async function getArchiveWeek(c: RankContext) {
  const now = Math.floor(Date.now() / 1000);
  try {
    if (!weekly || weekly.expires <= now) {
      const result = await c.env.DB.prepare(RANK_SQL).bind(now - PERIODS.week, now).all<{ id: string }>();
      if (!result.success) throw new Error();
      const ids = result.results.map(row => row.id.replace(/^local:/, ""))
        .filter(id => Object.hasOwn(catalog.rows, id));
      weekly = { expires: now + 300, ids: [...new Set(ids)].slice(0, 24) };
    }
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ ids: weekly.ids });
  } catch {
    return c.json({ error: "归档周榜暂不可用" }, 503);
  }
}
