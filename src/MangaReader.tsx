import {PageSlot} from "./PageSlot";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import rules from "../shared/reading.json";
import { mdChapter, mdLangLabel } from "./data";
import type { MdChapterPages } from "./data";
import { pageNearLine } from "./Reader";
import { recordReadingHistory } from "./reading-history";

type Props = {
  seriesId: string;
  seriesTitle?: string;
  chapterId: string;
  onBack: () => void;
  onChapter: (id: string) => void;
};

const MD_RESUME_KEY = "moji-md-resume";

const readResume = (): Record<string, { chapter: string; page: number }> => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(MD_RESUME_KEY) ?? "{}") as Record<string, unknown>;
    const out: Record<string, { chapter: string; page: number }> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as { chapter?: unknown; page?: unknown };
      if (typeof entry.chapter === "string") out[key] = { chapter: entry.chapter, page: Number(entry.page) || 0 };
    }
    return out;
  } catch {
    return {};
  }
};

export function loadMdResume(seriesId: string): { chapter: string; page: number } | null {
  return readResume()[seriesId] ?? null;
}

const saveMdResume = (seriesId: string, chapter: string, page: number) => {
  try {
    const saved = readResume();
    saved[seriesId] = { chapter, page };
    window.localStorage.setItem(MD_RESUME_KEY, JSON.stringify(saved));
  } catch {
    // 隐私模式忽略
  }
};

export function MangaReader({ seriesId, seriesTitle, chapterId, onBack, onChapter }: Props) {
  const [data, setData] = useState<MdChapterPages | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const loaded = useRef<HTMLOutputElement>(null);
  // 单页失败要单独兜住：上游偶发漏传一张图（漫蛙 125300 那本就整章 404），
  // 不能因此让整话空白，也不能反复请求同一张坏图。
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [retries, setRetries] = useState<Record<string, number>>({});
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const reported = useRef(0);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);

    setFailed(new Set());
    setRetries({});
    reported.current = 0;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    mdChapter(chapterId, controller.signal)
      .then(next => { if (alive) setData(next); })
      .catch((err: unknown) => {
        if (!alive) return;
        const code = err instanceof Error ? err.message : "";
        setError(code === "quota" ? rules.ui.limit : code === "429" ? "请求过于频繁，请稍后再试。"
          : code === "404" || code === "no_pages" ? "暂时找不到这一话的页图，请稍后重试或换一话。"
          : controller.signal.aborted ? "章节请求超时，请稍后再试。"
          : "暂时无法加载章节，请检查服务状态或稍后重试。");
      }).finally(() => window.clearTimeout(timeout));
    return () => {
      alive = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [chapterId, attempt]);

  const target = useMemo(() => {
    const saved = loadMdResume(seriesId);
    return data && saved?.chapter === chapterId
      ? Math.max(0, Math.min(Math.trunc(saved.page), data.pages.length - 1))
      : 0;
  }, [data, chapterId, seriesId, seriesTitle]);

  // 恢复到已读页，该页本身也是首个高优先级请求。
  useEffect(() => {
    if (!data) return;
    const frame = requestAnimationFrame(() => {
      if (target) pageRefs.current[target]?.scrollIntoView({ block: "start" });
      else window.scrollTo(0, 0);
      reported.current = target;
    });
    return () => cancelAnimationFrame(frame);
  }, [data, target]);

  useEffect(() => {
    if (!data) return;
    const save = (page: number) => {
      saveMdResume(seriesId, chapterId, page);
      recordReadingHistory({
        seriesId,
        title: seriesTitle || seriesId,
        chapterId,
        chapterTitle: data.chapter ? `第 ${data.chapter} 话` : data.title || undefined,
        page,
        totalPages: data.pages.length,
      });
    };
    reported.current = target;
    save(target);
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const current = pageNearLine(pageRefs.current, 80, data.pages.length);
        if (current === reported.current) return;
        reported.current = current;
        save(current);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [data, chapterId, seriesId, seriesTitle, target]);

  const pageSrc = useCallback((src: string) => {
    const retry = Object.hasOwn(retries, src) ? retries[src] : 0;
    return retry ? `${src}${src.includes("?") ? "&" : "?"}r=${retry}` : src;
  }, [retries]);

  const retryPage = useCallback((src: string) => {
    setFailed((prev) => {
      const next = new Set(prev);
      next.delete(src);
      return next;
    });
    setRetries((prev) => ({ ...prev, [src]: (Object.hasOwn(prev, src) ? prev[src] : 0) + 1 }));
  }, []);

  const jump = useCallback(
    (target: string | null) => {
      if (target) onChapter(target);
    },
    [onChapter],
  );

  // 键盘：←/→ 换话，空格/PageDown 翻屏
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!data) return;
      if (event.key === "ArrowLeft" && data.prev) jump(data.prev);
      if (event.key === "ArrowRight" && data.next) jump(data.next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [data, jump]);

  const label = useMemo(() => {
    if (!data) return "载入中…";
    const bits = [data.volume ? `第 ${data.volume} 卷` : null, data.chapter ? `第 ${data.chapter} 话` : null, data.title];
    return bits.filter(Boolean).join(" · ") || "本话";
  }, [data]);

  const statusLink = <a href="https://status.lilyco42.top/" target="_blank" rel="noopener noreferrer"
    className="inline-flex min-h-11 items-center text-sm text-ink-200 underline underline-offset-4">查看服务状态</a>;
  const retryChapter = <button type="button" onClick={() => retry(n => n + 1)}
    className="min-h-11 rounded-full bg-ink-100 px-5 text-sm text-ink-950">重试本话</button>;

  if (error) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-24 text-center text-sm text-ink-400">
        <div role="alert">{error}</div>
        <a className="inline-flex min-h-11 items-center underline" href="#/account">查看额度与签到</a>
        {statusLink}
        {retryChapter}
        <button
          type="button"
          onClick={onBack}
          className="rounded-full border border-white/15 px-4 py-1.5 text-[13px] text-ink-200 transition hover:bg-white/10"
        >
          返回作品页
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col bg-ink-950">
      <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b border-white/5 bg-ink-900/90 px-2 backdrop-blur-md">
        <button
          type="button"
          onClick={onBack}
          className="flex h-8 w-8 items-center justify-center rounded-full text-ink-300 hover:bg-white/10"
          aria-label="返回作品页"
        >
          <ArrowLeft size={16} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-ink-100">
            {data?.mangaTitle || seriesTitle || "在线试读"}
          </div>
          <div className="truncate text-[11px] text-ink-400">
            {label}
            {data ? ` · ${mdLangLabel(data.lang)}` : ""}
            {data && data.total ? ` · ${data.index + 1}/${data.total}` : ""}
            {data && data.pages.length ? <> · <output aria-live="off" ref={loaded}>0</output>/{data.pages.length} 页</> : ""}
          </div>
        </div>
        <button
          type="button"
          disabled={!data?.prev}
          onClick={() => jump(data?.prev ?? null)}
          className="flex h-8 items-center gap-1 rounded-full px-2 text-[12px] text-ink-300 transition enabled:hover:bg-white/10 disabled:opacity-30"
        >
          <ChevronLeft size={15} /> 上一话
        </button>
        <button
          type="button"
          disabled={!data?.next}
          onClick={() => jump(data?.next ?? null)}
          className="flex h-8 items-center gap-1 rounded-full px-2 text-[12px] text-ink-300 transition enabled:hover:bg-white/10 disabled:opacity-30"
        >
          下一话 <ChevronRight size={15} />
        </button>
      </header>

      {!data ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-32 text-sm text-ink-400">
          <Loader2 className="animate-spin" size={16} /> 正在取页…
        </div>
      ) : (
        <div className="mx-auto w-full max-w-[900px] px-0 pb-24">
          {data.pages.length > 0 && failed.size >= data.pages.length ? (
            <div className="mx-auto flex max-w-[560px] flex-col items-center gap-4 px-6 py-24 text-center">
              <AlertTriangle size={22} className="text-amber-400" />
              <p className="text-[15px] text-ink-100">这一话的图片暂时无法加载</p>
              <p className="text-[13px] leading-relaxed text-ink-400">
                共 {data.pages.length} 页加载失败，可能与网络、服务或图源有关。
                {data.next ? "可以直接看下一话。" : "请稍后重试。"}
              </p>
              {statusLink}
              <div className="flex flex-wrap items-center justify-center gap-3">
                {retryChapter}
                {data.next ? (
                  <button
                    type="button"
                    onClick={() => jump(data.next)}
                    className="rounded-full bg-ink-100 px-5 py-2 text-[13px] font-medium text-ink-950 transition hover:bg-white"
                  >
                    看下一话
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={onBack}
                  className="rounded-full border border-white/15 px-5 py-2 text-[13px] text-ink-200 transition hover:bg-white/10"
                >
                  回作品页
                </button>
              </div>
            </div>
          ) : null}
          {(data.pages.length > 0 && failed.size >= data.pages.length ? [] : data.pages).map((src, index) => (
            <div
              key={src}
              ref={(node) => {
                pageRefs.current[index] = node;
              }}
              className="relative bg-ink-900"
              style={{ containIntrinsicSize: "auto min(1400px, 140vw)", contentVisibility: "auto", scrollMarginTop: "48px" }}
            >
              {failed.has(src) ? (
                <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 border-y border-white/10 bg-ink-900 px-6 py-10 text-center">
                  <AlertTriangle size={20} className="text-amber-400" />
                  <p className="text-[13px] text-ink-200">第 {index + 1} 页加载失败</p>
                  <p className="text-[12px] text-ink-500">可以单独重试这一页，其他页面不受影响。</p>
                  {statusLink}
                  <button
                    type="button"
                    onClick={() => retryPage(src)}
                    className="rounded-full border border-white/15 px-4 py-1.5 text-[12px] text-ink-100 transition hover:bg-white/10"
                  >
                    重试这一页
                  </button>
                </div>
              ) : (
                <PageSlot priority={index === target}><img
                  style={{aspectRatio:"auto 5 / 7"}}
                  src={pageSrc(src)}
                  alt={`第 ${index + 1} 页`}
                  loading={index === target ? "eager" : "lazy"}
                  fetchPriority={index === target ? "high" : "auto"}
                  decoding="async"
                  onLoad={() => {if(loaded.current) loaded.current.value=String(Number(loaded.current.value)+1)}}
                  onError={() => setFailed((prev) => new Set(prev).add(src))}
                  className="block h-auto w-full"
                /></PageSlot>
              )}
            </div>
          ))}
          <div
            className={
              data.pages.length > 0 && failed.size >= data.pages.length
                ? "hidden"
                : "flex items-center justify-center gap-3 py-8"
            }
          >
            <button
              type="button"
              disabled={!data.prev}
              onClick={() => jump(data.prev)}
              className="rounded-full border border-white/15 px-4 py-1.5 text-[13px] text-ink-200 transition enabled:hover:bg-white/10 disabled:opacity-30"
            >
              上一话
            </button>
            <button
              type="button"
              onClick={onBack}
              className="rounded-full bg-ink-100 px-4 py-1.5 text-[13px] font-medium text-ink-950 transition hover:bg-white"
            >
              作品页
            </button>
            <button
              type="button"
              disabled={!data.next}
              onClick={() => jump(data.next)}
              className="rounded-full border border-white/15 px-4 py-1.5 text-[13px] text-ink-200 transition enabled:hover:bg-white/10 disabled:opacity-30"
            >
              下一话
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
