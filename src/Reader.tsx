import { useEffect, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import type { ReadableSeries } from "./data";

type Props = {
  series: ReadableSeries;
  chapterId: string | undefined;
  onBack: () => void;
  onChapter: (id: string) => void;
};

const RESUME_KEY = "moji-resume";

// 阅读进度只存本机：按作品记住最近读到的卷，详情页可一键续读。
export function loadResume(seriesId: string): string | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(RESUME_KEY) ?? "{}") as Record<string, string>;
    return saved[seriesId] ?? null;
  } catch {
    return null;
  }
}

const saveResume = (seriesId: string, chapter: string) => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(RESUME_KEY) ?? "{}") as Record<string, string>;
    saved[seriesId] = chapter;
    window.localStorage.setItem(RESUME_KEY, JSON.stringify(saved));
  } catch {
    // 隐私模式下 localStorage 不可写，忽略即可
  }
};

export function Reader({ series, chapterId, onBack, onChapter }: Props) {
  const index = Math.max(0, series.chapters.findIndex((chapter) => chapter.id === chapterId));
  const chapter = series.chapters[index]!;
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "auto" });
    setProgress(0);
    saveResume(series.id, chapter.id);
  }, [chapter.id, series.id]);

  useEffect(() => {
    const onScroll = () => {
      const span = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(span > 0 ? Math.min(1, window.scrollY / span) : 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // 预取下一卷首图：读者读到底部按方向键时，新卷第一页已经在缓存里。
  const nextFirst = series.chapters[index + 1]?.pages[0];
  useEffect(() => {
    if (!nextFirst) return;
    const image = new Image();
    image.src = nextFirst;
  }, [nextFirst]);

  const previous = series.chapters[index - 1];
  const next = series.chapters[index + 1];

  // 左右方向键翻卷，翻页阅读时不必回到顶栏。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "ArrowLeft" && previous) onChapter(previous.id);
      if (event.key === "ArrowRight" && next) onChapter(next.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, onChapter, previous]);

  return (
    <div className="min-h-full">
      <div className="sticky top-0 z-20 backdrop-blur-md bg-[#171717]/90 border-b border-black/40">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-3 px-4">
          <button
            type="button"
            onClick={onBack}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-300 transition hover:bg-white/10 hover:text-ink-100"
            aria-label="返回目录"
          >
            <ArrowLeft size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{series.title}</div>
            <div className="truncate text-xs text-ink-400">
              {chapter.title} · {chapter.pages.length} 页 · {Math.round(progress * 100)}%
            </div>
          </div>
          <div className="hidden items-center gap-1 sm:flex">
            <button
              type="button"
              disabled={!previous}
              onClick={() => previous && onChapter(previous.id)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-ink-300 transition hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent"
              aria-label="上一集"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              disabled={!next}
              onClick={() => next && onChapter(next.id)}
              className="flex h-9 w-9 items-center justify-center rounded-full text-ink-300 transition hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent"
              aria-label="下一集"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
        <div className="h-0.5 w-full bg-white/5">
          <div className="h-full bg-ink-100 transition-[width] duration-150" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>

      <div className="mx-auto max-w-3xl px-3 py-6 sm:px-6">
        <div className="space-y-3">
          {chapter.pages.map((page, position) => (
            <div
              key={page}
              // 一集动辄三百多页，content-visibility 让浏览器跳过视口外页面的排版与绘制，
              // 长章节首屏只排前几页；contain-intrinsic-size 按页图常见的 1200:2200 比例先占位（宽屏封顶 1362px、窄屏随宽度缩放），滚动条不会跳。
              style={{ contentVisibility: "auto", containIntrinsicSize: "auto min(1362px, 183vw)" }}
            >
              <img
                src={page}
                alt={`${series.title} ${chapter.title} 第 ${position + 1} 页`}
                loading={position < 3 ? "eager" : "lazy"}
                decoding="async"
                className="mx-auto block w-full rounded-xl bg-ink-850"
              />
            </div>
          ))}
        </div>

        <div className="mt-8 rounded-2xl border border-white/10 p-4 text-xs leading-relaxed text-ink-400">
          <div className="mb-1 text-ink-300">
            原作 {series.author ?? "未知"}· {series.license ?? "未标注许可"}
          </div>
          {series.license_url && (
            <a className="underline decoration-dotted hover:text-ink-100" href={series.license_url} target="_blank" rel="noreferrer">
              {series.license_url}
            </a>
          )}
          {series.source_url && (
            <div className="mt-1">
              原站：
              <a className="underline decoration-dotted hover:text-ink-100" href={series.source_url} target="_blank" rel="noreferrer">
                {series.source_url}
              </a>
            </div>
          )}
          {chapter.translation && <div className="mt-1">翻译：{chapter.translation}</div>}
        </div>

        <div className="mt-6 flex items-center justify-between gap-3 pb-10">
          <button
            type="button"
            disabled={!previous}
            onClick={() => previous && onChapter(previous.id)}
            className="rounded-full border border-white/15 px-4 py-2 text-sm text-ink-300 transition hover:bg-white/10 disabled:opacity-30"
          >
            {previous ? previous.title : "已是第一集"}
          </button>
          <button
            type="button"
            disabled={!next}
            onClick={() => next && onChapter(next.id)}
            className="rounded-full border border-white/15 px-4 py-2 text-sm text-ink-300 transition hover:bg-white/10 disabled:opacity-30"
          >
            {next ? next.title : "已是最后一集"}
          </button>
        </div>
      </div>
    </div>
  );
}
