import { useEffect, useState } from "react";
import { ChevronRight, Flame, ImageOff, Loader2 } from "lucide-react";
import { CommunitySection } from "./Social";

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

export function HotRank({ getCover }: { getCover: (id: string) => string | null }) {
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
    <div className="rise mx-auto w-full min-w-0 max-w-2xl px-4 pb-16 pt-8">
      <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-ink-100">
        <Flame size={19} aria-hidden="true" />社区热度榜
      </h1>
      <p className="mt-1 text-sm text-ink-400">按点赞、收藏和参与评论的人数计分。</p>

      <CommunitySection title={"最近 " + selected[1]} aside={
        <div role="group" aria-label="榜单时间范围" className="flex max-w-full flex-wrap gap-0.5">
          {tabs.map((tab) => (
            <button
              type="button" key={tab} aria-pressed={period === tab}
              data-active={period === tab} className="row min-h-9 rounded-lg px-2.5 text-[12px] text-ink-300 aria-pressed:text-ink-100"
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
      }>
        <div aria-busy={loading}>
          {loading ? (
            <p role="status" className="flex items-center gap-2 px-1 text-[13px] text-ink-400"><Loader2 size={15} className="animate-spin" aria-hidden="true" />正在读取榜单…</p>
          ) : error ? (
            <div role="status" className="flex items-center gap-2 px-1 text-[13px] text-ink-400">
              热度榜暂不可用。
              <button type="button" className="row min-h-9 rounded-lg px-2 text-[12px] text-ink-100" onClick={() => {
                setResults(null);
                setFailed(null);
                setAttempt((n) => n + 1);
              }}>重试</button>
            </div>
          ) : current?.items.length ? (
            <ol className="space-y-0.5">
              {current.items.map((work, index) => {
                const cover = getCover(work.id);
                return (
                <li key={work.id} className="min-w-0">
                  <a href={safeHref(work)} className="row flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2.5 sm:gap-3">
                    <span className={"w-6 shrink-0 text-center text-[12px] tabular-nums " + (index < 3 ? "font-semibold text-ink-100" : "text-ink-400")}>
                      {index + 1}
                    </span>
                    <span className="relative grid h-12 w-9 shrink-0 place-items-center overflow-hidden rounded bg-white/5 text-ink-400" aria-hidden="true">
                      <ImageOff size={14} />
                      {cover && <img src={cover} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" onError={event => { event.currentTarget.hidden = true; }} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink-100" title={work.title}>{work.title}</span>
                      <span className="mt-0.5 block break-words text-[11px] text-ink-400">赞 {work.likes} · 收藏 {work.favorites} · 评论用户 {work.comments}</span>
                    </span>
                    <span className="shrink-0 text-right text-[12px] tabular-nums text-ink-300" aria-label={work.score + " 热度分"}>
                      {work.score} 分
                    </span>
                    <ChevronRight size={14} className="shrink-0 text-ink-400" aria-hidden="true" />
                  </a>
                </li>
                );
              })}
            </ol>
          ) : (
            <p className="px-1 text-[13px] text-ink-400">这段时间还没有互动，去给喜欢的作品点个赞吧。</p>
          )}
        </div>
        <p className="mt-5 px-1 text-[11px] leading-relaxed text-ink-400">
          点赞 1 分，收藏 2 分，评论 3 分。同一用户对同一作品的多条评论只计一次。
        </p>
      </CommunitySection>
    </div>
  );
}
