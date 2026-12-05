import { useEffect, useState } from "react";
import { ArrowUpRight, Flame } from "lucide-react";

const PERIODS = { day: ["日榜", "24 小时"], week: ["周榜", "7 天"], year: ["年榜", "365 天"] } as const;
const tabs = ["day", "week", "year"] as const;
type Period = (typeof tabs)[number];
type Work = {
  id: string;
  title: string;
  href: string;
  score: number;
  likes: number;
  favorites: number;
  comments: number;
};

const safeHref = (w: Work) =>
  /^#\/series\/[A-Za-z0-9%._~-]+$/.test(w.href) ? w.href : "#/series/" + encodeURIComponent(w.id);

export function HotRank() {
  const [period, setPeriod] = useState<Period>("week");
  const [results, setResults] = useState<{ period: Period; items: Work[] } | null>(null);
  const [failed, setFailed] = useState<Period | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch("/api/social/rank?period=" + period, {
          credentials: "omit",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error("rank unavailable");
        const body = await res.json() as { period?: Period; items?: Work[] };
        if (body.period !== period || !Array.isArray(body.items)) throw new Error("invalid rank");
        if (!controller.signal.aborted) {
          setResults({ period, items: body.items });
          setFailed(null);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(period);
      }
    };
    void load();
    return () => controller.abort();
  }, [period, attempt]);

  const selected = PERIODS[period];
  const current = results?.period === period ? results : null;
  const error = failed === period;
  const loading = !current && !error;

  return (
    <section aria-labelledby="community-rank-title" className="rise mx-auto w-full max-w-4xl min-w-0 px-4 py-5 sm:px-6">
      <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="community-rank-title" className="flex items-center gap-2 text-xl font-semibold text-ink-100">
            <Flame className="size-5 text-amber-300" aria-hidden="true" />
            社区热度榜
          </h1>
          <p className="mt-1 text-sm text-ink-300">最近 {selected[1]}，按用户互动计分</p>
        </div>
        <div role="group" aria-label="榜单时间范围" className="flex rounded-full border border-ink-600 bg-ink-850 p-1">
          {tabs.map((tab) => (
            <button
              type="button" key={tab} aria-pressed={period === tab}
              className={period === tab
                ? "rounded-full bg-ink-100 px-3 py-1.5 text-sm font-medium text-ink-950"
                : "rounded-full px-3 py-1.5 text-sm text-ink-300 hover:bg-ink-700 hover:text-ink-100"}
              onClick={() => {
                if (tab !== period) {
                  setFailed(null);
                  setPeriod(tab);
                }
              }}
            >
              {PERIODS[tab][0]}
            </button>
          ))}
        </div>
      </header>

      <div aria-busy={loading} className="rounded-xl border border-ink-700 bg-ink-850">
        {loading ? (
          <p role="status" className="p-6 text-center text-sm text-ink-300">加载热度榜…</p>
        ) : error ? (
          <div role="status" className="p-6 text-center text-sm text-ink-300">
            热度榜暂不可用。
            <button type="button" className="ml-1 text-ink-100 underline" onClick={() => {
              setResults(null);
              setFailed(null);
              setAttempt((n) => n + 1);
            }}>重试</button>
          </div>
        ) : current?.items.length ? (
          <ol className="divide-y divide-ink-700">
            {current.items.map((work, index) => (
              <li key={work.id} className="min-w-0">
                <a href={safeHref(work)} className="row flex min-w-0 items-center gap-3 px-3 py-3.5 sm:gap-4 sm:px-5">
                  <span className={index < 3 ? "w-7 shrink-0 text-center font-semibold tabular-nums text-amber-300" : "w-7 shrink-0 text-center tabular-nums text-ink-300"}>
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink-100" title={work.title}>{work.title}</span>
                    <span className="mt-1 block text-xs text-ink-300">赞 {work.likes} · 收藏 {work.favorites} · 评论用户 {work.comments}</span>
                  </span>
                  <span className="shrink-0 text-right text-sm tabular-nums text-ink-100" aria-label={work.score + " 热度分"}>
                    {work.score} <span className="text-xs text-ink-300">分</span>
                  </span>
                  <ArrowUpRight className="hidden size-4 shrink-0 text-ink-300 sm:block" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ol>
        ) : (
          <p className="p-6 text-center text-sm text-ink-300">这段时间还没有互动，去给喜欢的作品点个赞吧。</p>
        )}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-ink-300">
        点赞 1 分，收藏 2 分，评论 3 分。同一用户对同一作品的多条评论只计一次。
      </p>
    </section>
  );
}
