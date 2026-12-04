import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { mdChapter, mdLangLabel } from "./data";
import type { MdChapterPages } from "./data";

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
  const [loaded, setLoaded] = useState(0);
  // 单页失败要单独兜住：上游偶发漏传一张图（漫蛙 125300 那本就整章 404），
  // 不能因此让整话空白，也不能反复请求同一张坏图。
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const [retryTick, setRetryTick] = useState(0);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const reported = useRef(0);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    setLoaded(0);
    reported.current = 0;
    mdChapter(chapterId)
      .then((next) => {
        if (!alive) return;
        if (!next) {
          setError("这一话取不到页图，换一话试试。");
          return;
        }
        setData(next);
      })
      .catch(() => alive && setError("网络不给力，稍后重试。"));
    return () => {
      alive = false;
    };
  }, [chapterId]);

  // 恢复上次读到的页
  useEffect(() => {
    if (!data) return;
    const saved = loadMdResume(seriesId);
    if (!saved || saved.chapter !== chapterId) return;
    const target = Math.min(saved.page, data.pages.length - 1);
    requestAnimationFrame(() => pageRefs.current[target]?.scrollIntoView({ block: "start" }));
  }, [data, chapterId, seriesId]);

  // 记录读到第几页（按视口最上方那一页）
  useEffect(() => {
    if (!data) return;
    const onScroll = () => {
      let current = 0;
      for (let i = 0; i < pageRefs.current.length; i += 1) {
        const node = pageRefs.current[i];
        if (!node) continue;
        if (node.getBoundingClientRect().top <= 80) current = i;
        else break;
      }
      if (current === reported.current) return;
      reported.current = current;
      saveMdResume(seriesId, chapterId, current);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [data, chapterId, seriesId]);

  // 预取下一话：读者翻到话尾才点「下一话」时，页图列表要回源 + 解密，
  // 冷缓存下要 2–4 s。这里提前把下一话的页列表和前三张图拉进浏览器缓存，
  // 点击时基本是瞬开。只在页面空闲时做，不抢当前话的带宽。
  useEffect(() => {
    if (!data?.next) return;
    const nextId = data.next;
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
    const run = () => {
      mdChapter(nextId)
        .then((next) => {
          if (!next) return;
          next.pages.slice(0, 3).forEach((src) => {
            const img = new Image();
            img.decoding = "async";
            img.src = src;
          });
        })
        .catch(() => undefined);
    };
    if (idle) idle(run);
    else window.setTimeout(run, 1200);
  }, [data?.next]);

  const pageSrc = useCallback(
    (src: string) => (retryTick > 0 && failed.has(src) ? `${src}${src.includes("?") ? "&" : "?"}r=${retryTick}` : src),
    [failed, retryTick],
  );

  const retryPage = useCallback((src: string) => {
    setFailed((prev) => {
      const next = new Set(prev);
      next.delete(src);
      return next;
    });
    setRetryTick((tick) => tick + 1);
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

  if (error) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-24 text-center text-sm text-ink-400">
        <div>{error}</div>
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
            {data && data.pages.length ? ` · ${loaded}/${data.pages.length} 页` : ""}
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
              <p className="text-[15px] text-ink-100">这一话的图源整话缺失</p>
              <p className="text-[13px] leading-relaxed text-ink-400">
                上游（漫蛙）没有这 {data.pages.length} 页的原图，重试也取不到。
                {data.next ? "可以直接看下一话。" : "这是最后一话了，回作品页换一部吧。"}
              </p>
              <div className="flex items-center gap-3">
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
              style={{ containIntrinsicSize: "auto min(1400px, 140vw)", contentVisibility: "auto" }}
            >
              {failed.has(src) ? (
                <div className="flex min-h-[220px] flex-col items-center justify-center gap-3 border-y border-white/10 bg-ink-900 px-6 py-10 text-center">
                  <AlertTriangle size={20} className="text-amber-400" />
                  <p className="text-[13px] text-ink-200">第 {index + 1} 页加载失败</p>
                  <p className="text-[12px] text-ink-500">图源偶尔会漏传单页，重试一次通常就好</p>
                  <button
                    type="button"
                    onClick={() => retryPage(src)}
                    className="rounded-full border border-white/15 px-4 py-1.5 text-[12px] text-ink-100 transition hover:bg-white/10"
                  >
                    重试这一页
                  </button>
                </div>
              ) : (
                <img
                  src={pageSrc(src)}
                  alt={`第 ${index + 1} 页`}
                  loading={index < 3 ? "eager" : "lazy"}
                  decoding="async"
                  onLoad={() => setLoaded((count) => count + 1)}
                  onError={() => setFailed((prev) => new Set(prev).add(src))}
                  className="block h-auto w-full"
                />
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
