import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import type { ReadableSeries } from "./data";

type Props = {
  series: ReadableSeries;
  chapterId: string | undefined;
  onBack: () => void;
  onChapter: (id: string) => void;
};

const RESUME_KEY = "moji-resume";

type Resume = { chapter: string; page: number };

const readResume = (): Record<string, Resume> => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(RESUME_KEY) ?? "{}") as Record<string, unknown>;
    const out: Record<string, Resume> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (value && typeof value === "object") {
        const entry = value as Partial<Resume>;
        if (typeof entry.chapter === "string") out[key] = { chapter: entry.chapter, page: Number(entry.page) || 0 };
      } else if (typeof value === "string") {
        // 兼容旧版本只记卷 id 的格式
        out[key] = { chapter: value, page: 0 };
      }
    }
    return out;
  } catch {
    return {};
  }
};

// 阅读进度只存本机：按作品记住最近读到的卷与页，详情页可一键续读。
export function loadResume(seriesId: string): Resume | null {
  return readResume()[seriesId] ?? null;
}

const saveResume = (seriesId: string, chapter: string, page: number) => {
  try {
    const saved = readResume();
    saved[seriesId] = { chapter, page };
    window.localStorage.setItem(RESUME_KEY, JSON.stringify(saved));
  } catch {
    // 隐私模式下 localStorage 不可写，忽略即可
  }
};

// Page wrappers are laid out in document order; avoid inspecting every previous
// page on each scroll frame in hundred-page chapters.
export function pageNearLine(pages: readonly (HTMLDivElement | null)[], line: number, count = pages.length): number {
  let low = 0;
  let high = count - 1;
  let page = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const node = pages[middle];
    if (!node || node.getBoundingClientRect().top > line) high = middle - 1;
    else {
      page = middle;
      low = middle + 1;
    }
  }
  return page;
}

export function allowReaderPrefetch(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !connection?.saveData && !/(^|-)2g$/.test(connection?.effectiveType ?? "");
}

export function Reader({ series, chapterId, onBack, onChapter }: Props) {
  const index = Math.max(0, series.chapters.findIndex((chapter) => chapter.id === chapterId));
  const chapter = series.chapters[index]!;
  const [progress, setProgress] = useState(0);
  const [seen, setSeen] = useState(0);
  const [restored, setRestored] = useState(false);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const reported = useRef(-1);
  const target = useMemo(() => {
    const saved = loadResume(series.id);
    return saved?.chapter === chapter.id
      ? Math.max(0, Math.min(Math.trunc(saved.page), chapter.pages.length - 1))
      : 0;
  }, [chapter.id, chapter.pages.length, series.id]);

  // 换卷：先把该卷上次读到的页滚进视口，再开始记录新进度。
  useEffect(() => {
    setProgress(0);
    setRestored(false);
    reported.current = -1;
    let frame = 0;
    const scrollToPage = () => {
      const node = pageRefs.current[target];
      if (node) node.scrollIntoView({ block: "start", behavior: "auto" });
      setSeen(target);
      setRestored(true);
      // 页图是 content-visibility:auto + 估算高度占位，图片解码后每页高度会变，
      // 一次 scrollIntoView 之后落点会被后面几十页的高度回填带偏（实测偏 2 页）。
      // 用「连续稳定 20 帧才算落定」的对齐循环把位置钉住，最多持续 6 秒。
      if (!node) return;
      const deadline = performance.now() + 6000;
      let stable = 0;
      const align = () => {
        if (performance.now() > deadline) return;
        const offset = node.getBoundingClientRect().top - 64;
        if (Math.abs(offset) > 8) {
          stable = 0;
          node.scrollIntoView({ block: "start", behavior: "auto" });
        } else {
          stable += 1;
        }
        if (stable < 20) frame = window.requestAnimationFrame(align);
      };
      frame = window.requestAnimationFrame(align);
    };
    // 首图还没解码时页面高度不准，用 requestAnimationFrame 等一帧再定位。
    frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(scrollToPage); });
    return () => window.cancelAnimationFrame(frame);
  }, [chapter.id, series.id, target]);

  useEffect(() => {
    const onScroll = () => {
      const span = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(span > 0 ? Math.min(1, window.scrollY / span) : 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // 记录当前读到的页：以视口顶部往下 1/3 处命中的那一页为准，写回 localStorage。
  useEffect(() => {
    if (!restored) return;
    let frame = 0;
    const pick = () => {
      frame = 0;
      const line = window.innerHeight / 3;
      const current = pageNearLine(pageRefs.current, line, chapter.pages.length);
      if (current === reported.current) return;
      reported.current = current;
      setSeen(current);
      saveResume(series.id, chapter.id, current);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(pick);
    };
    pick();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [chapter.id, chapter.pages.length, restored, series.id]);

  // Only warm one next-chapter image once the reader is near the end.
  const nextFirst = series.chapters[index + 1]?.pages[0];
  const [readyChapter, setReadyChapter] = useState<string | null>(null);
  const nearEnd = restored && readyChapter === chapter.id && seen >= Math.max(0, chapter.pages.length - 3);
  useEffect(() => {
    if (!nextFirst || !nearEnd || !allowReaderPrefetch()) return;
    const timer = window.setTimeout(() => {
      const image = new Image();
      image.fetchPriority = "low";
      image.decoding = "async";
      image.src = nextFirst;
    }, 500);
    return () => window.clearTimeout(timer);
  }, [nearEnd, nextFirst]);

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

  const total = chapter.pages.length;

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
              {chapter.title} · {seen + 1}/{total} 页 · {Math.round(((seen + 1) / total) * 100)}%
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
              ref={(node) => {
                pageRefs.current[position] = node;
              }}
              // 一集动辄三百多页，content-visibility 让浏览器跳过视口外页面的排版与绘制，
              // 长章节首屏只排前几页；contain-intrinsic-size 按页图常见的 1200:2200 比例先占位（宽屏封顶 1362px、窄屏随宽度缩放），滚动条不会跳。
              style={{ contentVisibility: "auto", containIntrinsicSize: "auto min(1362px, 183vw)", scrollMarginTop: "64px" }}
            >
              <ReaderImage page={page} eager={position === target}
                alt={`${series.title} ${chapter.title} 第 ${position + 1} 页`}
                onReady={() => setReadyChapter(chapter.id)} />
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

function ReaderImage({page, alt, eager, onReady}: {
  page: string; alt: string; eager: boolean; onReady: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  if (failed) return (
    <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 px-4 text-center text-sm text-ink-200">
      <p>{alt} 加载失败</p>
      <button type="button" className="min-h-11 rounded-full border border-white/20 px-4"
        onClick={() => { setRetry(n => n + 1); setFailed(false); }}>重试这一页</button>
      <a href="https://status.lilyco42.top/" target="_blank" rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center underline underline-offset-4">查看服务状态</a>
    </div>
  );
  const src = retry ? page + (page.includes("?") ? "&" : "?") + "r=" + retry : page;
  return (
    <img
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      onLoad={eager ? onReady : undefined}
      onError={() => setFailed(true)}
      decoding="async"
      className="mx-auto block w-full rounded-xl bg-ink-850"
    />
  );
}
