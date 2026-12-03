import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AtSign, BookOpen, ChevronRight, Gift, ImageOff, Inbox, Loader2, PanelLeft, Search, X } from "lucide-react";
import { coverUrl, detail, loadFallback, loadReadable, localSearch, search, sourceLabel, trending } from "./data";
import type { Catalog, Entry, Readable, ReadableSeries } from "./data";
import { Reader, loadResume } from "./Reader";
import { RequestView } from "./Request";
import { InboxView } from "./Inbox";
import { AliasesView } from "./Aliases";
import "./style.css";

const SUGGESTIONS = ["one piece", "进击的巨人", "berserk", "葬送的芙莉莲", "chainsaw man", "jojo"];

type Route =
  | { view: "home" }
  | { view: "request" }
  | { view: "inbox" }
  | { view: "aliases" }
  | { view: "series"; id: string }
  | { view: "read"; id: string; chapter: string };

function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#[/]?/, String()).split("/").filter(Boolean);
  if (parts[0] === "request") return { view: "request" };
  if (parts[0] === "inbox") return { view: "inbox" };
  if (parts[0] === "aliases") return { view: "aliases" };
  if (parts[0] === "series" && parts[1]) return { view: "series", id: decodeURIComponent(parts[1]) };
  if (parts[0] === "read" && parts[1])
    return { view: "read", id: decodeURIComponent(parts[1]), chapter: decodeURIComponent(parts[2] ?? "") };
  return { view: "home" };
}

const navigate = (path: string) => {
  window.location.hash = path;
};

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [readable, setReadable] = useState<Readable | null>(null);
  const [fallback, setFallback] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Entry[]>([]);
  const [hot, setHot] = useState<Entry[]>([]);
  const [railOpen, setRailOpen] = useState(false);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(window.location.hash));
      setRailOpen(false);
      window.scrollTo({ top: 0, behavior: "auto" });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    let alive = true;
    loadReadable()
      .then((next) => alive && setReadable(next))
      .catch(() => alive && setError("数据加载失败，请刷新页面重试。"));
    trending(12).then((items) => {
      if (!alive) return;
      if (items) setHot(items);
      else loadFallback().then((catalog) => alive && setFallback(catalog)).catch(() => undefined);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => setTerm(query.trim()), 160);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    let alive = true;
    if (!term) {
      setHits([]);
      return;
    }
    search(term, 40).then((items) => {
      if (!alive) return;
      if (items) {
        setHits(items);
        return;
      }
      loadFallback()
        .then((catalog) => alive && setHits(localSearch(catalog, term, 40)))
        .catch(() => alive && setHits([]));
    });
    return () => {
      alive = false;
    };
  }, [term]);

  const readableById = useMemo(() => {
    const map = new Map<string, ReadableSeries>();
    readable?.series.forEach((series) => map.set(series.id, series));
    return map;
  }, [readable]);

  const onPick = useCallback((id: string) => navigate(`/series/${encodeURIComponent(id)}`), []);

  if (error) {
    return <div className="flex h-full items-center justify-center text-sm text-ink-400">{error}</div>;
  }

  if (!readable) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-400">
        <Loader2 className="animate-spin" size={20} />
        正在载入墨页…
      </div>
    );
  }

  if (route.view === "read") {
    const series = readableById.get(route.id);
    if (series) {
      return (
        <Reader
          series={series}
          chapterId={route.chapter}
          onBack={() => navigate(`/series/${encodeURIComponent(series.id)}`)}
          onChapter={(id) => navigate(`/read/${encodeURIComponent(series.id)}/${encodeURIComponent(id)}`)}
        />
      );
    }
  }

  return (
    <div className="flex h-full">
      <Rail
        open={railOpen}
        readable={readable}
        onClose={() => setRailOpen(false)}
        onHome={() => {
          navigate("/");
          setQuery("");
        }}
        onWish={() => navigate("/request")}
        onInbox={() => navigate("/inbox")}
        onAliases={() => navigate("/aliases")}
        onPick={onPick}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 bg-ink-800/90 px-3 backdrop-blur-md md:hidden">
          <button
            type="button"
            onClick={() => setRailOpen(true)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-ink-300 hover:bg-white/10"
            aria-label="打开侧栏"
          >
            <PanelLeft size={18} />
          </button>
          <div className="flex items-center gap-2 text-sm font-medium">
            <BookOpen size={16} /> 墨页
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto">
          {route.view === "aliases" ? (
            <AliasesView />
          ) : route.view === "inbox" ? (
            <InboxView />
          ) : route.view === "request" ? (
            <RequestView />
          ) : route.view === "series" ? (
            <SeriesView
              id={route.id}
              fallback={fallback}
              series={readableById.get(route.id)}
              onRead={(chapter) => navigate(`/read/${encodeURIComponent(route.id)}/${encodeURIComponent(chapter)}`)}
            />
          ) : (
            <Home
              readable={readable}
              query={query}
              onQuery={setQuery}
              term={term}
              hits={hits}
              hot={hot}
              onPick={onPick}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function Rail({
  open,
  readable,
  onClose,
  onHome,
  onWish,
  onInbox,
  onAliases,
  onPick,
}: {
  open: boolean;
  readable: Readable;
  onClose: () => void;
  onHome: () => void;
  onWish: () => void;
  onInbox: () => void;
  onAliases: () => void;
  onPick: (id: string) => void;
}) {
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={onClose} aria-hidden />}
      <aside
        className={`rail fixed inset-y-0 left-0 z-40 flex w-[264px] shrink-0 flex-col border-r border-black/40 transition-transform duration-200 md:static md:translate-x-0 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between px-3 py-3">
          <button
            type="button"
            onClick={onHome}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-semibold text-ink-100 hover:bg-white/10"
          >
            <BookOpen size={17} /> 墨页
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-300 hover:bg-white/10 md:hidden"
            aria-label="关闭侧栏"
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={onHome}
            className="flex w-full items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-sm text-ink-100 transition hover:bg-white/10"
          >
            <Search size={15} /> 新搜索
          </button>
          <button
            type="button"
            onClick={onWish}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"
          >
            <Gift size={15} /> 许愿求书
          </button>
          <button
            type="button"
            onClick={onInbox}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"
          >
            <Inbox size={15} /> 收件箱
          </button>
          <button
            type="button"
            onClick={onAliases}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"
          >
            <AtSign size={15} /> 邮箱别名
          </button>
        </div>

        <div className="mt-1 min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <div className="px-2 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-ink-400">可读精读</div>
          {readable.series.map((series) => (
            <button
              key={series.id}
              type="button"
              onClick={() => onPick(series.id)}
              className="row flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[13px] text-ink-300"
            >
              <span className="truncate">{series.title}</span>
              <span className="ml-auto shrink-0 text-[11px] text-ink-400">{series.chapters.length} 集</span>
            </button>
          ))}
        </div>

        <div className="border-t border-white/5 px-3 py-3 text-[11px] leading-relaxed text-ink-400">
          已索引十万部作品 · {readable.series.length} 部可读扫描
        </div>
      </aside>
    </>
  );
}

function Composer({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="composer flex items-center gap-2 rounded-[26px] px-4 py-3 shadow-[0_2px_12px_rgba(0,0,0,0.25)]">
      <input
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="min-h-6 flex-1 bg-transparent text-[15px] leading-6 text-ink-100 outline-none placeholder:text-ink-400"
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        disabled={!value.trim()}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink-100 text-ink-950 transition disabled:bg-ink-600 disabled:text-ink-400"
        aria-label="搜索"
      >
        <ChevronRight size={17} />
      </button>
    </div>
  );
}

function Home({
  readable,
  query,
  onQuery,
  term,
  hits,
  hot,
  onPick,
}: {
  readable: Readable;
  query: string;
  onQuery: (next: string) => void;
  term: string;
  hits: Entry[];
  hot: Entry[];
  onPick: (id: string) => void;
}) {
  const readableMatches = term
    ? readable.series.filter((item) => {
        const needle = term.toLowerCase();
        return item.title.toLowerCase().includes(needle) || (item.author ?? "").toLowerCase().includes(needle);
      })
    : [];
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16">
      {!term ? (
        <div className="flex flex-col items-center pt-[12vh]">
          <h1 className="mb-1 text-center text-[28px] font-semibold tracking-tight text-ink-100">墨页</h1>
          <p className="mb-7 text-center text-sm text-ink-400">十万册漫画目录，随手可查；{readable.series.length} 部开源作品可逐页翻阅。</p>
          <div className="w-full">
            <Composer value={query} onChange={onQuery} placeholder="搜索作品标题，例如 one piece" />
          </div>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {SUGGESTIONS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => onQuery(item)}
                className="rounded-full border border-white/10 px-3 py-1.5 text-[13px] text-ink-300 transition hover:bg-white/10"
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="sticky top-0 z-10 -mx-4 bg-ink-800/95 px-4 pb-3 pt-4 backdrop-blur-md">
          <Composer value={query} onChange={onQuery} placeholder="搜索作品标题" />
          <div className="mt-2 px-1 text-xs text-ink-400">
            {readableMatches.length + hits.length > 0 ? `找到 ${readableMatches.length + hits.length} 条匹配` : "没有匹配的作品，换个关键词试试"}
          </div>
        </div>
      )}

      {term ? (
        <div className="mt-2 space-y-0.5">
          {readableMatches.length > 0 && (
            <div className="mb-3 rounded-xl border border-white/10 bg-ink-850/60 p-2">
              <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-400">可读全文</div>
              {readableMatches.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onPick(item.id)}
                  className="row flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left"
                >
                  <div className="h-14 w-11 shrink-0 overflow-hidden rounded-md bg-ink-750">
                    <Artwork src={item.cover} alt={item.title} className="h-full w-full object-cover" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] text-ink-100">{item.title}</div>
                    <div className="truncate text-[11px] text-ink-300">
                      {item.chapters.length} 集 · 
                      {item.chapters.reduce((sum, chapter) => sum + chapter.pages.length, 0).toLocaleString("zh-CN")} 页 · {item.license}
                    </div>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-ink-400" />
                </button>
              ))}
            </div>
          )}
          {hits.map((entry) => (
            <ResultRow key={entry[0]} entry={entry} onPick={onPick} />
          ))}
        </div>
      ) : (
        <>
          <Section title="可读精读">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {readable.series.map((series) => (
                <button
                  key={series.id}
                  type="button"
                  onClick={() => onPick(series.id)}
                  className="group overflow-hidden rounded-2xl border border-white/10 bg-ink-850 text-left transition hover:border-white/20"
                >
                  <div className="aspect-[3/4] overflow-hidden bg-ink-750">
                    <Artwork
                      src={series.cover}
                      alt={series.title}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="px-3 py-2">
                    <div className="truncate text-[13px] font-medium text-ink-100">{series.title}</div>
                    <div className="truncate text-[11px] text-ink-400">
                      {series.chapters.length} 集 · {series.license}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </Section>

          <Section title="人气作品">
            <div className="space-y-0.5">
              {hot.map((entry) => (
                <ResultRow key={entry[0]} entry={entry} onPick={onPick} />
              ))}
            </div>
          </Section>

          <p className="mt-8 text-center text-[11px] text-ink-400">
            目录元数据来自 Kitsu 与 MangaDex，页图仅收录 CC 授权作品。
          </p>
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 px-1 text-[13px] font-medium text-ink-300">{title}</h2>
      {children}
    </section>
  );
}

function ResultRow({ entry, onPick }: { entry: Entry; onPick: (id: string) => void }) {
  const [id, title, year, popularity, cover, source] = entry;
  return (
    <button
      type="button"
      onClick={() => onPick(id)}
      className="row flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left"
    >
      <div className="h-14 w-11 shrink-0 overflow-hidden rounded-md bg-ink-750">
        {cover && <Artwork src={coverUrl(cover)} alt={title} className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] text-ink-100">{title}</div>
        <div className="truncate text-[11px] text-ink-400">
          {[year ? `${year} 年` : null, sourceLabel(source), popularity ? `${popularity.toLocaleString("zh-CN")} 热度` : null]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <ChevronRight size={16} className="shrink-0 text-ink-400" />
    </button>
  );
}

function Artwork({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div className={`flex items-center justify-center text-ink-600 ${className ?? ""}`}>
        <ImageOff size={16} />
      </div>
    );
  }
  return <img src={src} alt={alt} loading="lazy" decoding="async" className={className} onError={() => setFailed(true)} />;
}

function SeriesView({
  id,
  fallback,
  series,
  onRead,
}: {
  id: string;
  fallback: Catalog | null;
  series: ReadableSeries | undefined;
  onRead: (chapter: string) => void;
}) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    let alive = true;
    detail(id).then((next) => alive && setRecord(next));
    return () => {
      alive = false;
    };
  }, [id]);

  const entry = fallback?.items.find((item) => item[0] === id);
  const title = series?.title ?? (record?.title as string | undefined) ?? entry?.[1] ?? id;
  const cover = series?.cover ?? (record?.cover ? coverUrl(String(record.cover)) : entry?.[4] ? coverUrl(entry[4]) : null);
  const year = (record?.year as number | undefined) ?? entry?.[2] ?? 0;
  const popularity = (record?.popularity as number | undefined) ?? entry?.[3] ?? 0;
  const source = (record?.source as string | undefined) ?? entry?.[5] ?? "kitsu";
  const chapters = series?.chapters.length ?? 0;
  const resumeChapter = series
    ? (() => {
        const saved = loadResume(series.id);
        if (!saved) return null;
        const found = series.chapters.findIndex((chapter) => chapter.id === saved);
        // 读完最后一卷就不再提示续读
        return found >= 0 && found < series.chapters.length - 1 ? series.chapters[found]! : null;
      })()
    : null;
  const pages = series?.chapters.reduce((sum, chapter) => sum + chapter.pages.length, 0) ?? 0;

  if (!entry && !series && !record) {
    return <div className="mx-auto max-w-2xl px-4 py-20 text-center text-sm text-ink-400">正在读取…</div>;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6">
      <div className="flex gap-5">
        <div className="h-[168px] w-[124px] shrink-0 overflow-hidden rounded-xl bg-ink-750">
          <Artwork src={cover} alt={title} className="h-full w-full object-cover" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold leading-snug text-ink-100">{title}</h1>
          <div className="mt-1.5 text-xs text-ink-400">
            {[year ? `${year} 年` : null, series ? null : sourceLabel(source), popularity ? `${popularity.toLocaleString("zh-CN")} 热度` : null]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {series ? (
            <div className="mt-3 text-[13px] leading-relaxed text-ink-300">{series.summary}</div>
          ) : (
            <div className="mt-3 text-[13px] leading-relaxed text-ink-400">
              这部作品只有元数据，暂未收录页图。可先搜索其他可读作品。
            </div>
          )}
          {series && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onRead((resumeChapter ?? series.chapters[0]!).id)}
                className="rounded-full bg-ink-100 px-4 py-1.5 text-[13px] font-medium text-ink-950 transition hover:bg-white"
              >
                {resumeChapter ? `续读 ${resumeChapter.title}` : "从第一集开始阅读"}
              </button>
              {resumeChapter && (
                <button
                  type="button"
                  onClick={() => onRead(series.chapters[0]!.id)}
                  className="rounded-full border border-white/15 px-4 py-1.5 text-[13px] text-ink-300 transition hover:bg-white/10"
                >
                  从头开始
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {series && (
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2 text-[12px] text-ink-400">
          <span>{series.author ?? "未知作者"}</span>
          <span>·</span>
          {series.license_url ? (
            <a
              className="underline decoration-dotted hover:text-ink-100"
              href={series.license_url}
              target="_blank"
              rel="noreferrer"
            >
              {series.license}
            </a>
          ) : (
            <span>{series.license}</span>
          )}
          <span className="ml-auto">
            {chapters} 集 · {pages.toLocaleString("zh-CN")} 页
          </span>
        </div>
      )}

      {series && (
        <Section title="目录">
          <div className="space-y-0.5">
            {series.chapters.map((chapter, index) => (
              <button
                key={chapter.id}
                type="button"
                onClick={() => onRead(chapter.id)}
                className="row flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[13px]"
              >
                <span className="w-9 shrink-0 text-ink-400">{String(index + 1).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1 truncate text-ink-100">{chapter.title}</span>
                <span className="shrink-0 text-[11px] text-ink-400">{chapter.pages.length} 页</span>
              </button>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

const host = document.getElementById("root");
if (host) {
  createRoot(host).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
