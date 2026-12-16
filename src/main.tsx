import { LocalReader } from "./Reading";
import {mergeSearchPasses} from "../shared/search-text.ts";
import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Sparkles, AtSign, BookOpen, Bookmark, ChevronRight, Flame, Gift, ImageOff, Inbox, Library, Loader2, PanelLeft, Search, Share2, X } from "lucide-react";
import { coverUrl, detail, loadFallback, loadHot, loadReadable, lookupEntry, mdFind, mdLangLabel, rememberEntries, searchWithFallbackDetail, sourceLabel, trending } from "./data";
import type { Entry, MdSeries, Readable, ReadableSeries } from "./data";
import { loadResume } from "./Reader";
import { MangaReader, loadMdResume } from "./MangaReader";
import {
  clearReadingHistory,
  hydrateMissingHistoryMeta,
  loadReadingHistory,
  patchReadingHistoryMeta,
  removeReadingHistory,
  subscribeReadingHistory,
  type ReadingHistoryEntry,
} from "./reading-history";
import { api, useSocialAccount } from "./social-session";
import { canResolveCover, knownMirroredKitsuCover, resolveSearchCover, RESTRICTED_COVER, cachedMangaDexThumbnail } from "./search-covers";
import "./style.css";

import { AccountView, WorkSocial } from "./Social";
import { QuotaBanner } from "./QuotaBanner";
import { OfflineRescue } from "./OfflineRescue";
const RequestView=lazy(()=>import("./Request").then(x=>({default:x.RequestView})));
const InboxView=lazy(()=>import("./Inbox").then(x=>({default:x.InboxView})));
const AliasesView=lazy(()=>import("./Aliases").then(x=>({default:x.AliasesView})));
const AdminUsers=lazy(()=>import("./AdminUsers").then(x=>({default:x.AdminUsers})));
const Recommendations=lazy(()=>import("./Recommendations").then(x=>({default:x.Recommendations})));
const RelatedWorks=lazy(()=>import("./RelatedWorks").then(x=>({default:x.RelatedWorks})));
const HotRank=lazy(()=>import("./HotRank").then(x=>({default:x.HotRank})));
const MembershipShop=lazy(()=>import("./MembershipShop").then(x=>({default:x.MembershipShop})));
const SharePreview=lazy(()=>import("./SharePreview").then(x=>({default:x.SharePreview})));

const SUGGESTIONS = ["one piece", "进击的巨人", "berserk", "葬送的芙莉莲", "chainsaw man", "jojo"];

type Route =
  | { view: "home" }
  | { view: "account" }
  | { view: "membership" }
  | { view: "activate"; receipt: string }
  | { view: "share"; token: string }
  | { view: "rank" }
  | { view: "admin" }
  | { view: "offline" }
  | { view: "recommend" }
  | { view: "request" }
  | { view: "inbox" }
  | { view: "aliases" }
  | { view: "manwa"; tag: string; page: number }
  | { view: "search"; term: string }
  | { view: "series"; id: string }
  | { view: "read"; id: string; chapter: string };

function parseRoute(hash: string): Route {
  if (hash.startsWith("#/membership?")) {
    const receipt = new URLSearchParams(hash.slice(hash.indexOf("?") + 1)).get("receipt");
    return receipt ? { view: "activate", receipt } : { view: "membership" };
  }
  const parts = hash.replace(/^#[/]?/, String()).split("/").filter(Boolean);
  if (parts[0] === "account") return { view: "account" };
  if (parts[0] === "membership" || parts[0] === "shop") return { view: "membership" };
  if (parts[0] === "share" && parts[1]) return { view: "share", token: decodeURIComponent(parts[1]) };
  if (parts[0] === "rank") return { view: "rank" };
  if (parts[0] === "admin") return { view: "admin" };
  if (parts[0] === "offline") return { view: "offline" };
  if (parts[0] === "recommend") return { view: "recommend" };
  if (parts[0] === "request") return { view: "request" };
  if (parts[0] === "inbox") return { view: "inbox" };
  if (parts[0] === "aliases") return { view: "aliases" };
  if (parts[0] === "manwa")
    return {
      view: "manwa",
      tag: decodeURIComponent(parts[1] ?? ""),
      page: Math.max(1, Number.parseInt(parts[2] ?? "1", 10) || 1),
    };
  if (parts[0] === "search") return { view: "search", term: decodeURIComponent(parts.slice(1).join("/") || "") };
  if (parts[0] === "series" && parts[1]) return { view: "series", id: decodeURIComponent(parts[1]) };
  if (parts[0] === "read" && parts[1])
    return { view: "read", id: decodeURIComponent(parts[1]), chapter: decodeURIComponent(parts[2] ?? "") };
  return { view: "home" };
}

const navigate = (path: string) => {
  window.location.hash = path;
};

const emptyReadable: Readable = {generated_at:"", pages:0, series:[]};

function ActivateMembership({ receipt, account }: {
  receipt: string;
  account: ReturnType<typeof useSocialAccount>;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  async function activate() {
    if (!account.user || busy || done) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await api<{ ok: boolean; alreadyFulfilled: boolean; tier: string }>(
        "/api/membership/fulfill", "POST", { receipt, expectedUserId: account.user.id },
      );
      if (!result.ok) throw new Error("未确认激活结果，请重试。");
      history.replaceState(null, "", "#/membership");
      setDone(true);
      setMessage(result.alreadyFulfilled ? "此凭证已在当前账号核销，未重复扣款。" : `墨页 ${result.tier.toUpperCase()} 会员已激活。`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "激活暂未完成，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  return <main className="mx-auto max-w-lg px-4 pt-16">
    <section className="space-y-4 rounded-2xl border border-white/10 bg-ink-850/75 p-6">
      <h1 className="text-xl font-semibold">墨页会员激活</h1>
      {!account.user ? <><p>请登录要开通会员的墨页账号，再确认激活。</p><AccountView account={account} /></> :
        !done && <>
          <p>确认将这份会员权益激活到 <strong>{account.user.username}</strong>？激活后无法转给其他账号，无需再次支付。</p>
          <button type="button" className="rounded-full bg-[#E6C875] px-5 py-3 font-semibold text-[#141417]" disabled={busy} onClick={() => void activate()}>
            {busy ? "正在激活…" : "确认激活"}
          </button>
        </>}
      {message && <p role="status">{message}</p>}
      <a href="#/" className="block text-sm underline">返回墨页</a>
    </section>
  </main>;
}

export function App() {
  const account = useSocialAccount();
  const [guestRoute, setGuestRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onHash = () => setGuestRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (guestRoute.view === "offline") {
    return <OfflineRescue onBack={() => navigate("/")} />;
  }
  if (guestRoute.view === "share") {
    return (
      <Suspense fallback={<p role="status" className="pt-24 text-center">正在打开推荐试读…</p>}>
        <SharePreview
          token={guestRoute.token}
          onHome={() => navigate("/")}
          onOpenSeries={(workId) => navigate(`/series/${encodeURIComponent(workId)}`)}
        />
      </Suspense>
    );
  }
  if (account.loading) return <p role="status" className="pt-24 text-center">正在检查登录状态…</p>;
  if (guestRoute.view === "activate") {
    return <ActivateMembership key={guestRoute.receipt} receipt={guestRoute.receipt} account={account} />;
  }
  if (!account.user) {
    if (guestRoute.view === "membership") {
      return (
        <Suspense fallback={<p role="status" className="pt-24 text-center">正在加载会员中心…</p>}>
          <MembershipShop signedIn={false} />
        </Suspense>
      );
    }
    return <main className="mx-auto max-w-lg pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center justify-between px-4 pt-12">
        <div className="flex items-center gap-2 text-lg font-semibold"><BookOpen aria-hidden/>墨页</div>
        <div className="flex items-center gap-2">
          <a href="#/offline" className="rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] text-ink-200 no-underline hover:bg-white/10">离线缓存 / 客户端</a>
          <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] text-ink-400">免费 · 无广</span>
        </div>
      </div>
      <AccountView account={account}/>
      {account.problem && <OfflineRescue compact />}
    </main>;
  }
  return <LibraryApp key={account.user.id} account={account}/>;
}

function LibraryApp({account}:{account:ReturnType<typeof useSocialAccount>}) {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [readable, setReadable] = useState<Readable | null>(null);
  const [catalogError,setCatalogError]=useState(false);
  const [catalogRetry,setCatalogRetry]=useState(0);
  const [requestedRailCatalog,setRequestedRailCatalog]=useState(false);
  const [query, setQuery] = useState(() => {
    const initial = parseRoute(window.location.hash);
    return initial.view === "search" ? initial.term : "";
  });
  const [searchResult,setSearchResult]=useState<{term:string;hits:Entry[];failed:boolean;partial:boolean;full:boolean}|null>(null);
  const [fullSearchTerm,setFullSearchTerm]=useState<string|null>(null);
  const [searchRetry,setSearchRetry]=useState(0);
  const [hot, setHot] = useState<Entry[]>([]);
  const [railOpen, setRailOpen] = useState(false);

  const readingRoute=route.view==="series"||route.view==="read";
  const shouldLoadReadable=readingRoute||route.view==="home"||route.view==="search"||requestedRailCatalog;
  const isHome=route.view==="home";
  const requestCatalog=()=>{setRequestedRailCatalog(true);setCatalogError(false);setCatalogRetry(n=>n+1);};

  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(window.location.hash));
      setRailOpen(false);
      window.scrollTo({ top: 0, behavior: "auto" });
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // ⌘K / Ctrl+K 聚焦搜索框，Esc 收起焦点 —— 对齐 chatgpt.com 的键盘习惯。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        const next = parseRoute(window.location.hash);
        if (next.view !== "home" && next.view !== "search") navigate("/");
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-moji-search]")?.focus());
        return;
      }
      if (event.key === "Escape" && document.activeElement instanceof HTMLInputElement) {
        document.activeElement.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!shouldLoadReadable || readable) return;
    let alive = true;
    loadReadable()
      .then(next=>{ if(alive) {setReadable(next);setCatalogError(false);} })
      .catch(()=>{ if(alive)setCatalogError(true); });
    return () => { alive = false; };
  }, [shouldLoadReadable, readable, catalogRetry]);

  useEffect(() => {
    if (!isHome) return;
    let alive = true;
    loadHot().catch(()=>trending(12)).then((items) => {
      if (!alive) return;
      if (items) {
        rememberEntries(items);
        setHot(items.slice(0, 12));
        return;
      }
      setHot([]);
    });
    return () => { alive = false; };
  }, [isHome]);

  // URL is the sole submitted query; typing only updates the input.
  const term = route.view==="search" ? route.term.trim() : "";
  const current = searchResult?.term===term ? searchResult : null;
  const hits = current?.hits ?? [];
  const fullSearch=fullSearchTerm===term;
  const searchPending = !!term && !current;
  const searchMorePending=!!(fullSearch&&current?.partial&&!current.full);
  useEffect(() => { setQuery(term); }, [term]);

  const submitSearch = useCallback((next: string) => {
    const value=next.trim();
    setQuery(value);
    if(value)navigate(`/search/${encodeURIComponent(value)}`);
    else navigate("/");
  }, []);

  useEffect(() => {
    if (!term) return;
    const controller=new AbortController();
    const apply=(items:Entry[],failed=false,partial=false)=>{
      if(controller.signal.aborted)return;
      if(items.length)rememberEntries(items);
      startTransition(()=>{if(!controller.signal.aborted)setSearchResult(previous=>{
        if(fullSearch&&previous?.term===term){
          if(failed)return {...previous,full:true,partial:true};
          return {term,hits:mergeSearchPasses(previous.hits,items),failed:false,partial,full:true};
        }
        return {term,hits:items,failed,partial,full:fullSearch};
      });});
    };
    void searchWithFallbackDetail(term,40,controller.signal,fullSearch)
      .then(({items,partial})=>apply(items,false,partial))
      .catch(()=>apply([],true));
    return ()=>controller.abort();
  },[term,fullSearch,searchRetry]);
  useEffect(()=>{
    if(!term){setFullSearchTerm(null);return;}
    if(!current?.partial||fullSearch||current.full)return;
    const timer=window.setTimeout(()=>setFullSearchTerm(term),250);
    return ()=>window.clearTimeout(timer);
  },[term,current?.partial,current?.full,fullSearch]);

  const readableById = useMemo(() => {
    const map = new Map<string, ReadableSeries>();
    readable?.series.forEach((series) => map.set(series.id, series));
    return map;
  }, [readable]);

  const onPick = useCallback((id: string) => navigate(`/series/${encodeURIComponent(id)}`), []);

  if (readingRoute && !readable) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-ink-400">
        {catalogError ? <>
          <span role="alert">作品目录暂时加载失败。</span>
          <button type="button" className="row rounded-lg border border-white/10 px-3 py-2" onClick={requestCatalog}>重试</button>
          <a className="underline" href="#/">回首页</a>
        </> : <><Loader2 className="animate-spin" size={20} /><span role="status">正在载入作品…</span></>}
      </div>
    );
  }

  if (route.view === "read") {
    const series = readableById.get(route.id);
    if (series) {
      return (
        <LocalReader key={JSON.stringify([series.id,route.chapter])}
          series={series}
          chapterId={route.chapter}
          onBack={() => navigate(`/series/${encodeURIComponent(series.id)}`)}
          onChapter={(id) => navigate(`/read/${encodeURIComponent(series.id)}/${encodeURIComponent(id)}`)}
        />
      );
    }
    // 非本地扫描作品：走 Weeb Central 在线试读，页图由 /api/md/img/* 代理。
    return (
      <MangaReader key={JSON.stringify([route.id,route.chapter])}
        seriesId={route.id}
        seriesTitle={lookupEntry(route.id)?.[1] ?? ""}
        chapterId={route.chapter}
        onBack={() => navigate(`/series/${encodeURIComponent(route.id)}`)}
        onChapter={(id) => navigate(`/read/${encodeURIComponent(route.id)}/${encodeURIComponent(id)}`)}
      />
    );
  }

  return (
    <div className="flex h-full">
      <Rail
        open={railOpen}
        readable={readable}
        catalogLoading={shouldLoadReadable && !readable && !catalogError}
        catalogError={catalogError}
        onLoadCatalog={requestCatalog}
        onClose={() => setRailOpen(false)}
        onHome={() => {
          navigate("/");
          setQuery("");
        }}
        onWish={() => navigate("/request")}
        onInbox={() => navigate("/inbox")}
        onAliases={() => navigate("/aliases")}
        onManwa={() => navigate("/manwa")}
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
            <BookOpen size={16} /> 墨页</div><a className="ml-auto inline-flex min-h-11 items-center text-sm underline" href="#/account">额度与签到</a>
        </header>

        <QuotaBanner />

        <main className="min-h-0 flex-1 overflow-y-auto">
          <Suspense fallback={<div className="px-4 py-6 text-sm text-ink-400" role="status">正在加载页面…</div>}>
          {route.view === "account" ? <AccountView account={account} /> : route.view === "offline" ? <OfflineRescue onBack={() => navigate("/")} onOpenSeries={onPick} /> : route.view === "membership" ? <MembershipShop signedIn={!!account.user} /> : route.view === "share" ? <SharePreview token={route.token} onHome={() => navigate("/")} onOpenSeries={onPick} /> : route.view === "admin" ? <AdminUsers /> : route.view === "recommend" ? <Recommendations accountId={account.user?.id ?? null} /> : route.view === "rank" ? <HotRank /> : route.view === "manwa" ? (
            <ManwaView
              tag={route.tag}
              page={route.page}
              onPick={onPick}
              onPage={(next, tag) => navigate(`/manwa/${encodeURIComponent(tag)}/${next}`)}
            />
          ) : route.view === "aliases" ? (
            <AliasesView />
          ) : route.view === "inbox" ? (
            <InboxView />
          ) : route.view === "request" ? (
            <RequestView />
          ) : route.view === "series" ? (
            <SeriesView
              key={route.id}
              user={account.user}
              id={route.id}
              series={readableById.get(route.id)}
              onRead={(chapter) => navigate(`/read/${encodeURIComponent(route.id)}/${encodeURIComponent(chapter)}`)}
            />
          ) : (
            <Home
              readable={readable ?? emptyReadable}
              query={query}
              onQuery={setQuery}
              onSubmit={submitSearch}
              term={term}
              hits={hits}
              searchPending={searchPending}
              searchFailed={!!current?.failed}
              searchMorePending={searchMorePending}
              onMoreSearch={current?.partial&&(!fullSearch||current.full)?()=>{if(fullSearch){setSearchResult(r=>r?{...r,full:false}:r);setSearchRetry(n=>n+1);}else setFullSearchTerm(term);}:undefined}
              hot={hot}
              onPick={onPick}
            />
          )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function Rail({
  open,
  readable,
  catalogLoading,
  catalogError,
  onLoadCatalog,
  onClose,
  onHome,
  onWish,
  onInbox,
  onAliases,
  onManwa,
  onPick,
}: {
  open: boolean;
  readable: Readable | null;
  catalogLoading: boolean;
  catalogError: boolean;
  onLoadCatalog: () => void;
  onClose: () => void;
  onHome: () => void;
  onWish: () => void;
  onInbox: () => void;
  onAliases: () => void;
  onManwa: () => void;
  onPick: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [historyVersion, setHistoryVersion] = useState(0);
  useEffect(() => subscribeReadingHistory(() => setHistoryVersion((v) => v + 1)), []);
  const needle = filter.trim().toLowerCase();
  const history = useMemo(
    () => loadReadingHistory(readable?.series),
    [readable?.series, historyVersion],
  );
  useEffect(() => {
    void hydrateMissingHistoryMeta(history);
  }, [history]);
  const shown = needle
    ? history.filter(
        (entry) =>
          entry.title.toLowerCase().includes(needle) ||
          (entry.chapterTitle ?? "").toLowerCase().includes(needle),
      )
    : history;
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
          <button
            type="button"
            onClick={onManwa}
            className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"
          >
            <Library size={15} /> 漫蛙全站
          </button>
          <a href="#/recommend" className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"><Sparkles size={15} aria-hidden="true" />为你推荐</a>
          <a href="#/rank" className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"><Flame size={15} aria-hidden="true" />热度榜</a>
          <a href="#/account" className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink-300 transition hover:bg-white/10"><Bookmark size={15} aria-hidden="true" />我的收藏 · 账户</a>
        </div>

        <div className="mt-1 min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <div className="flex items-center justify-between px-2 pb-1 pt-3">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-400">阅读记录</span>
            {history.length > 0 && (
              <button
                type="button"
                onClick={clearReadingHistory}
                className="text-[11px] text-ink-400 transition hover:text-ink-100"
              >
                清空
              </button>
            )}
          </div>
          {history.length > 0 && (
            <div className="mb-1 px-1">
              <div className="flex items-center gap-1.5 rounded-lg bg-white/5 px-2 py-1.5 focus-within:bg-white/10">
                <Search size={13} className="shrink-0 text-ink-400" />
                <input
                  type="search"
                  name="moji-reading-history-filter"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="筛选阅读记录"
                  aria-label="筛选阅读记录"
                  className="min-w-0 flex-1 bg-transparent text-[12px] text-ink-100 outline-none placeholder:text-ink-400"
                  spellCheck={false}
                  autoComplete="off"
                  data-1p-ignore="true"
                  data-lpignore="true"
                />
                {filter ? (
                  <button
                    type="button"
                    onClick={() => setFilter("")}
                    className="shrink-0 text-ink-400 hover:text-ink-100"
                    aria-label="清空筛选"
                  >
                    <X size={12} />
                  </button>
                ) : null}
              </div>
            </div>
          )}
          {history.length === 0 ? (
            <div className="px-2 py-2 text-[12px] leading-relaxed text-ink-400">
              暂无阅读记录，打开任意漫画阅读后会自动显示在这里。
            </div>
          ) : shown.length === 0 ? (
            <div className="px-2 py-2 text-[12px] text-ink-400">没有匹配的阅读记录</div>
          ) : (
            shown.map((entry: ReadingHistoryEntry) => (
              <button
                key={entry.seriesId}
                type="button"
                onClick={() => onPick(entry.seriesId)}
                className="row flex w-full flex-col rounded-lg px-2 py-2 text-left text-[13px] text-ink-300"
              >
                <span className="w-full truncate text-ink-100">{entry.title}</span>
                <span className="w-full truncate text-[11px] text-ink-400">
                  {entry.chapterTitle ? `${entry.chapterTitle} · ` : ""}第 {entry.page + 1}
                  {entry.totalPages ? `/${entry.totalPages}` : ""} 页
                </span>
              </button>
            ))
          )}
        </div>

        <div className="border-t border-white/5 px-3 py-3 text-[11px] leading-relaxed text-ink-400">
          已索引十万部作品{readable ? " · "+readable.series.length+" 部可读扫描" : ""}
          {needle ? "（筛出 " + shown.length + " 部）" : null}
        </div>
      </aside>
    </>
  );
}

function Composer({
  value,
  onChange,
  onSubmit,
  placeholder,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: (next: string) => void;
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
        onKeyDown={(event) => {
          if (event.key === "Enter" && value.trim()) {
            event.preventDefault();
            onSubmit(value);
          }
        }}
        placeholder={placeholder}
        data-moji-search
        className="min-h-6 flex-1 bg-transparent text-[15px] leading-6 text-ink-100 outline-none placeholder:text-ink-400"
        autoComplete="off"
        spellCheck={false}
      />
      {!value.trim() && (
        <kbd className="hidden shrink-0 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-ink-400 sm:block">
          ⌘K
        </kbd>
      )}
      <button
        type="button"
        onClick={() => onSubmit(value)}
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
  onSubmit,
  term,
  hits,
  searchPending,
  searchFailed,
  searchMorePending,
  onMoreSearch,
  hot,
  onPick,
}: {
  readable: Readable;
  query: string;
  onQuery: (next: string) => void;
  onSubmit: (next: string) => void;
  term: string;
  hits: Entry[];
  searchPending: boolean;
  searchFailed: boolean;
  searchMorePending: boolean;
  onMoreSearch?:()=>void;
  hot: Entry[];
  onPick: (id: string) => void;
}) {
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  useEffect(() => subscribeReadingHistory(() => setHistoryVersion((v) => v + 1)), []);
  const readingHistory = useMemo(
    () => (term ? [] : loadReadingHistory(readable.series)),
    [readable.series, term, historyVersion],
  );
  useEffect(() => {
    if (readingHistory.length > 0) void hydrateMissingHistoryMeta(readingHistory);
  }, [readingHistory]);
  const readableMatches = useMemo(() => {
    const needle = term.toLowerCase();
    return needle ? readable.series.filter((item) =>
      item.title.toLowerCase().includes(needle) || (item.author ?? "").toLowerCase().includes(needle)) : [];
  }, [readable.series, term]);
  // Avoid processing the same rows and reading localStorage on every search-box keystroke.
  const metadataHits = useMemo(() => {
    const readableIds = new Set(readableMatches.map(item => item.id));
    return hits.filter(entry => !readableIds.has(entry[0]));
  }, [hits, readableMatches]);
  const readablePriority = readableMatches.findIndex(item => Boolean(item.cover));
  const metadataPriority = readablePriority < 0 ? metadataHits.findIndex(entry => Boolean(entry[4])) : -1;
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16">
      {!term ? (
        <div className="flex flex-col items-center pt-[12vh]">
          <h1 className="mb-1 text-center text-[28px] font-semibold tracking-tight text-ink-100">墨页</h1>
          <p className="mb-7 text-center text-sm text-ink-400">十万册漫画目录，随手可查；{readable.series.length} 部开源作品可逐页翻阅。 <a href="https://status.lilyco42.top/" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-4">服务状态</a></p>
          <div className="w-full">
            <Composer value={query} onChange={onQuery} onSubmit={onSubmit} placeholder="搜索作品标题，例如 one piece" />
          </div>
          <a
            href="#/rank"
            className="row mt-3 flex min-h-12 w-full min-w-0 items-center gap-3 rounded-xl border border-white/15 bg-ink-850 px-3.5 py-2.5 text-left transition hover:border-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-300"
          >
            <Flame size={18} className="shrink-0 text-ink-100" aria-hidden="true" />
            <span className="min-w-0 flex-1 leading-snug">
              <span className="block text-[14px] font-semibold text-ink-100">热度榜</span>
              <span className="block text-[11px] text-ink-400">日榜 · 周榜 · 年榜，按读者互动排行</span>
            </span>
            <ChevronRight size={16} className="shrink-0 text-ink-400" aria-hidden="true" />
          </a>
          <a href="#/recommend" className="row mt-2 flex min-h-12 w-full min-w-0 items-center gap-3 rounded-xl border border-white/15 bg-ink-850 px-3.5 py-2.5 text-left transition hover:border-white/25">
            <Sparkles size={18} className="shrink-0 text-ink-100" aria-hidden="true" />
            <span className="min-w-0 flex-1 leading-snug">
              <span className="block text-[14px] font-semibold text-ink-100">为你推荐</span>
              <span className="block text-[11px] text-ink-400">按你的阅读记录与题材偏好找漫画</span>
            </span>
            <ChevronRight size={16} className="shrink-0 text-ink-400" aria-hidden="true" />
          </a>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {SUGGESTIONS.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => {
                  onQuery(item);
                  onSubmit(item);
                }}
                className="rounded-full border border-white/10 px-3 py-1.5 text-[13px] text-ink-300 transition hover:bg-white/10"
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="sticky top-0 z-10 -mx-4 bg-ink-800/95 px-4 pb-3 pt-4 backdrop-blur-md">
          <Composer value={query} onChange={onQuery} onSubmit={onSubmit} placeholder="搜索作品标题" />
          <div className="mt-2 px-1 text-xs text-ink-400" role="status" aria-live="polite">
            {searchPending ? "正在搜索…" : searchFailed && !readableMatches.length ? "搜索暂时不可用，请稍后重试。" :
              readableMatches.length + metadataHits.length > 0
                ? `找到 ${readableMatches.length + metadataHits.length} 条匹配`
                : "没有匹配的作品，换个关键词试试"}
          </div>
          {onMoreSearch && <button type="button" onClick={onMoreSearch} className="row mt-1 rounded px-1 py-1 text-xs text-ink-300">继续查找更多结果</button>}
          {searchMorePending && <p className="mt-1 px-1 text-xs text-ink-400" role="status">正在查询更多来源…</p>}
        </div>
      )}

      {term ? (
        <div className="mt-2 space-y-0.5">
          {readableMatches.length > 0 && (
            <div className="mb-3 rounded-xl border border-white/10 bg-ink-850/60 p-2">
              <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-400">可读全文</div>
              {readableMatches.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onPick(item.id)}
                  className="row moji-result-row flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left"
                >
                  <div className="h-14 w-11 shrink-0 overflow-hidden rounded-md bg-ink-750">
                    <Artwork src={item.cover} alt={item.title} width={44} height={56} eager={index<5} priority={index === readablePriority} className="h-full w-full object-cover" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] text-ink-100">{item.title}</div>
                    <div className="truncate text-[11px] text-ink-300">
                      {item.chapters.length} 集 · 
                      {item.chapters.reduce((sum, chapter) => sum + chapter.pageCount, 0).toLocaleString("zh-CN")} 页 · {item.license}
                    </div>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-ink-400" />
                </button>
              ))}
            </div>
          )}
          {metadataHits.map((entry, index) => (
            <ResultRow key={entry[0]} entry={entry} onPick={onPick} eager={readableMatches.length+index<5} priority={index === metadataPriority} />
          ))}
        </div>
      ) : (
        <>
          <Section
            title="我的阅读记录"
            aside={
              readingHistory.length > 0 ? (
                <div className="flex items-center gap-2">
                  {readingHistory.length > 8 && (
                    <button
                      type="button"
                      onClick={() => setShowAllHistory((prev) => !prev)}
                      className="rounded-full px-2 py-0.5 text-[11px] text-ink-400 transition hover:bg-white/10 hover:text-ink-100"
                    >
                      {showAllHistory ? "收起" : `全部 ${readingHistory.length} 部`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={clearReadingHistory}
                    className="rounded-full px-2 py-0.5 text-[11px] text-ink-400 transition hover:bg-white/10 hover:text-ink-100"
                  >
                    清空记录
                  </button>
                </div>
              ) : null
            }
          >
            {readingHistory.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-white/10 bg-ink-850/40 px-4 py-8 text-center">
                <p className="text-[13px] text-ink-300">还没有个人阅读记录</p>
                <p className="mt-1 text-[11px] text-ink-400">
                  搜索作品或去「热度榜 / 为你推荐」打开任意漫画，读到哪一页都会自动保存在这里，方便下次一键续读。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(showAllHistory ? readingHistory : readingHistory.slice(0, 8)).map((item) => (
                  <div
                    key={item.seriesId}
                    className="row group flex items-center gap-3 rounded-xl border border-white/10 bg-ink-850/70 px-2.5 py-2 transition hover:border-white/20"
                  >
                    <button
                      type="button"
                      onClick={() => onPick(item.seriesId)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <div className="h-14 w-10 shrink-0 overflow-hidden rounded-md bg-ink-750">
                        <Artwork
                          src={item.cover ?? null}
                          alt={item.title}
                          width={40}
                          height={56}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-ink-100">{item.title}</div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-400">
                          {item.chapterTitle ? `${item.chapterTitle} · ` : ""}第 {item.page + 1}
                          {item.totalPages ? `/${item.totalPages}` : ""} 页
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeReadingHistory(item.seriesId)}
                      aria-label={`删除 ${item.title} 的阅读记录`}
                      className="shrink-0 rounded-lg p-1.5 text-ink-400 opacity-60 transition hover:bg-white/10 hover:text-ink-100 group-hover:opacity-100"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title="目录热门">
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

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-8">
      <div className="mb-3 flex items-center justify-between px-1">
        <h2 className="text-[13px] font-medium text-ink-300">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function ResultArtwork({id,cover,title,eager,priority,detail=false}:{id:string;cover:string;title:string;eager:boolean;priority:boolean;detail?:boolean}){
  const initial=cachedMangaDexThumbnail(id)??knownMirroredKitsuCover(id,cover?coverUrl(cover):null);
  const [primaryFailed,setPrimaryFailed]=useState(false);
  const [resolved,setResolved]=useState<string|null>(null);
  const [finding,setFinding]=useState(false);
  const box=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if((initial&&!primaryFailed)||!canResolveCover(id))return;
    let live=true;
    const lookup=()=>{setFinding(true);void resolveSearchCover(id).then(value=>{if(live){if(value!==initial)setResolved(value);setFinding(false);}});};
    if(!box.current||typeof IntersectionObserver==="undefined"){
      if(eager)lookup();
      return ()=>{live=false;};
    }
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting)){observer.disconnect();lookup();}
    },{rootMargin:"120px"});
    observer.observe(box.current);
    return ()=>{live=false;observer.disconnect();};
  },[id,initial,primaryFailed,eager]);
  return <div ref={box} className={(detail?"h-[168px] w-[124px] rounded-xl":"h-14 w-11 rounded-md")+" shrink-0 overflow-hidden bg-ink-750"}>
    {finding ? <span className="grid h-full w-full place-items-center text-ink-500" title="正在补查封面">
      <Loader2 className="animate-spin" size={14} aria-hidden="true" />
    </span> : resolved===RESTRICTED_COVER ? <span className="grid h-full w-full place-items-center text-ink-500" title="分级限制，不展示封面" aria-label="分级限制，不展示封面"><ImageOff size={16} aria-hidden="true" /></span> : <Artwork src={resolved??initial} alt={title} width={detail?124:44} height={detail?168:56} eager={eager} priority={priority}
      onLoadFailure={!resolved&&initial?()=>setPrimaryFailed(true):undefined} className="h-full w-full object-cover" />}
  </div>;
}

const ResultRow = memo(function ResultRow({ entry, onPick, priority = false, eager = false }: { entry: Entry; onPick: (id: string) => void; priority?: boolean; eager?: boolean }) {
  const [id, title, year, popularity, cover, source] = entry;
  return (
    <button
      type="button"
      onClick={() => onPick(id)}
      className="row moji-result-row flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left"
    >
      <ResultArtwork key={id+"|"+cover} id={id} cover={cover} title={title} eager={eager} priority={priority} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] text-ink-100">{title}</div>
        <div className="truncate text-[11px] text-ink-400">
          {[year ? `${year} 年` : null, sourceLabel(source), source === "readable" ? "可逐页阅读" : popularity ? `${popularity.toLocaleString("zh-CN")} 热度` : null]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
      <ChevronRight size={16} className="shrink-0 text-ink-400" />
    </button>
  );
});

const Artwork = memo(function Artwork({ src, alt, className, width = 180, height = 240, priority = false, eager = false, onLoadFailure }: {
  src: string | null; alt: string; className?: string; width?: number; height?: number; priority?: boolean; eager?: boolean; onLoadFailure?:()=>void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || src === failedSrc) {
    return (
      <div className={`flex items-center justify-center text-ink-600 ${className ?? ""}`} title={src ? "封面加载失败" : "来源暂无封面"}>
        <ImageOff size={16} aria-hidden="true" />
      </div>
    );
  }
  return <img src={src} alt={alt} width={width} height={height} loading={priority || eager ? "eager" : "lazy"}
    fetchPriority={priority ? "high" : undefined} decoding="async" referrerPolicy={(src.startsWith("https://uploads.mangadex.org/")||src.startsWith("https://media.kitsu.app/"))?"no-referrer":undefined} className={className} onError={() => {setFailedSrc(src);onLoadFailure?.();}} />;
});

// 漫蛙全站目录：/api/mw/catalog 无 tag 时读全量索引 public/manwa-all.txt（17.2 万部，
// 按 id 倒序＝新作在前），带 tag 时读 public/manwa.json 快照（只有它带 tags）。
// 都走边缘缓存，所以中文站任何标签都能稳定翻页浏览。
const MANWA_TAGS = ["恋爱", "冒险", "奇幻", "搞笑", "热血", "都市", "古风", "校园", "纯爱", "悬疑", "治愈", "国漫", "日漫"];

function ManwaView({
  tag,
  page,
  onPick,
  onPage,
}: {
  tag: string;
  page: number;
  onPick: (id: string) => void;
  onPage: (page: number, tag: string) => void;
}) {
  const [items, setItems] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const size = 40;
  // 输入防抖：全量索引扫描在边缘约 20–30 ms，但没必要每个按键都发一次请求。
  const [needle, setNeedle] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setNeedle(query.trim()), 260);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // 检索时固定在结果第一页：全量索引上的匹配项是「按贴合度排好的前 N 条」，
    // 翻页没有意义，分页交给纯浏览。
    const params = new URLSearchParams({ page: String(needle ? 1 : page), size: String(size) });
    if (tag) params.set("tag", tag);
    if (needle) params.set("q", needle);
    fetch("/api/mw/catalog?" + params.toString())
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { items?: Entry[]; total?: number } | null) => {
        if (!alive || !payload) return;
        setItems(payload.items ?? []);
        setTotal(payload.total ?? 0);
        rememberEntries(payload.items ?? []);
      })
      .catch(() => undefined)
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [tag, page, needle]);

  const pages = Math.max(1, Math.ceil(total / size));

  return (
    <div className="mx-auto max-w-3xl px-4 pb-16 pt-6">
      <h1 className="text-[17px] font-semibold text-ink-100">
        漫蛙全站 · {needle ? `${items.length} 条命中` : `${total.toLocaleString("zh-CN")} 部`}
        {tag ? `（${tag}）` : ""}
      </h1>
      <p className="mt-1 text-[12px] text-ink-400">
        {needle
          ? `在 17.2 万部全量索引里按标题匹配，命中按贴合度排序。`
          : tag
            ? "标签来自上游的人工分类，覆盖全量索引。切到「全部」按收录顺序倒排浏览，新作在前。"
            : "中文源，页图由墨页代理解密直出。全量索引覆盖上游 17.2 万部，按收录顺序倒排，新作在前。"}
      </p>
      <div className="relative mt-3">
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="在 17 万部里搜标题"
          className="w-full rounded-lg border border-white/12 bg-ink-850 py-2 pl-8 pr-3 text-[13px] text-ink-100 placeholder:text-ink-500 focus:border-white/30 focus:outline-none"
        />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {["", ...MANWA_TAGS].map((name) => (
          <button
            key={name || "all"}
            type="button"
            onClick={() => onPage(1, name)}
            className={`rounded-full border px-2.5 py-1 text-[12px] transition ${
              name === tag
                ? "border-ink-100 bg-ink-100 text-ink-950"
                : "border-white/12 text-ink-300 hover:bg-white/10"
            }`}
          >
            {name || "全部"}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-16 text-center text-sm text-ink-400">正在读取目录…</div>
      ) : items.length === 0 ? (
        <div className="py-16 text-center text-sm text-ink-400">
          {needle ? `没找到标题含「${needle}」的作品。` : "这个标签下暂时没有作品。"}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-5">
          {items.map((entry) => (
            <button
              key={entry[0]}
              type="button"
              onClick={() => onPick(entry[0])}
              className="group overflow-hidden rounded-xl border border-white/10 bg-ink-850 text-left transition hover:border-white/25"
            >
              <div className="aspect-[3/4] overflow-hidden bg-ink-750">
                <Artwork
                  src={coverUrl(entry[4])}
                  alt={entry[1]}
                  className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                />
              </div>
              <div className="px-2 py-1.5">
                <div className="truncate text-[12px] text-ink-100">{entry[1]}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {pages > 1 && !needle && (
        <div className="mt-6 flex items-center justify-center gap-3 text-[12px] text-ink-300">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPage(page - 1, tag)}
            className="rounded-full border border-white/12 px-3 py-1 disabled:opacity-40"
          >
            上一页
          </button>
          <span>
            {page} / {pages}
          </span>
          <button
            type="button"
            disabled={page >= pages}
            onClick={() => onPage(page + 1, tag)}
            className="rounded-full border border-white/12 px-3 py-1 disabled:opacity-40"
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}

function SeriesView({
  user,
  id,
  series,
  onRead,
}: {
  user: ReturnType<typeof useSocialAccount>["user"];
  id: string;
  series: ReadableSeries | undefined;
  onRead: (chapter: string) => void;
}) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null);
  // 非本地扫描作品：去在线源（Weeb Central）反查可读章节，命中就能在线试读。
  const [md, setMd] = useState<MdSeries | null>(null);
  const [offset,setOffset]=useState(0);
  const batch=60;
  const [mdTried, setMdTried] = useState(false);
  // 目录条目按需加载：首页不再预拉整份 catalog-lite（467 KB），只有真的打开一部
  // 没有可读正文的作品时才去取一次，同一会话内复用。
  const [entry, setEntry] = useState<Entry | null>(() => lookupEntry(id) ?? null);

  useEffect(() => {
    let alive = true;
    setEntry(lookupEntry(id) ?? null);
    if (series) return;
    detail(id).then((next) => {
      if (!alive) return;
      setRecord(next);
      if (next || series) return;
      loadFallback()
        .then((catalog) => {
          if (alive) setEntry(catalog.items.find((item) => item[0] === id) ?? null);
        })
        .catch(() => undefined);
    });
    return () => {
      alive = false;
    };
  }, [id, series]);
  const title = series?.title ?? (record?.title as string | undefined) ?? entry?.[1] ?? id;

  useEffect(() => {
    if (series) return;
    let alive = true;
    setMd(null);
    setMdTried(false);
    mdFind(id, title)
      .then((next) => {
        if (!alive) return;
        setOffset(0);
        setMd(next);
        setMdTried(true);
      })
      .catch(() => alive && setMdTried(true));
    return () => {
      alive = false;
    };
  }, [id, series, title]);
  const cover =
    series?.cover ??
    (record?.cover ? coverUrl(String(record.cover)) : entry?.[4] ? coverUrl(entry[4]) : null) ??
    md?.cover ??
    null;
  useEffect(() => {
    if (title && title !== id) {
      patchReadingHistoryMeta(id, title, cover);
    }
  }, [id, title, cover]);
  const year = (record?.year as number | undefined) ?? entry?.[2] ?? 0;
  const popularity = (record?.popularity as number | undefined) ?? entry?.[3] ?? 0;
  const source = (record?.source as string | undefined) ?? entry?.[5] ?? "kitsu";
  const chapters = series?.chapters.length ?? 0;
  // 续读提示带上读到的页码：Reader 打开该卷后会自己滚回这一页。
  const resume = series
    ? (() => {
        const saved = loadResume(series.id);
        if (!saved) return null;
        const found = series.chapters.findIndex((chapter) => chapter.id === saved.chapter);
        if (found < 0) return null;
        const chapter = series.chapters[found]!;
        // 读完最后一卷最后一页就不再提示续读
        const atEnd = found === series.chapters.length - 1 && saved.page >= chapter.pageCount - 1;
        return atEnd ? null : { chapter, page: saved.page };
      })()
    : null;
  const [shareState, setShareState] = useState<{ busy?: boolean; text?: string; error?: string }>({});
  const handleMemberShare = async () => {
    setShareState({ busy: true });
    try {
      const res = await fetch("/api/membership/share", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workId: id, title, cover: cover ?? undefined }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; copyText?: string; shareUrl?: string; error?: string } | null;
      if (!res.ok || !data?.ok || !data.copyText) {
        throw new Error(data?.error || "生成推荐链接失败");
      }
      await navigator.clipboard.writeText(data.copyText).catch(() => {});
      setShareState({ text: `已复制会员推荐文案（好友免注册可试读第 1 章）：${data.shareUrl}` });
    } catch (e) {
      setShareState({ error: e instanceof Error ? e.message : "生成失败" });
    }
  };
  const pages = series?.chapters.reduce((sum, chapter) => sum + chapter.pageCount, 0) ?? 0;

  if (!entry && !series && !record && !md) {
    return <div className="mx-auto max-w-2xl px-4 py-20 text-center text-sm text-ink-400">正在读取…</div>;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-16 pt-6">
      <div className="flex gap-5">
        <ResultArtwork key={id+"|"+cover} id={id} cover={cover??""} title={title} eager priority detail />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold leading-snug text-ink-100">{title}</h1>
          <div className="mt-1.5 text-xs text-ink-400">
            {[
              year ? `${year} 年` : null,
              series ? null : sourceLabel(source),
              // 可读作品的 popularity 是「10 万 + 页数」的占位值，不是真实热度，别显示
              series ? null : popularity ? `${popularity.toLocaleString("zh-CN")} 热度` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {series ? (
            <div className="mt-3 text-[13px] leading-relaxed text-ink-300">{series.summary}</div>
          ) : md ? (
            <div className="mt-3 text-[13px] leading-relaxed text-ink-300">
              在线试读：共 {md.total} 话（{mdLangLabel(md.chapters[0]!.lang)}），页图由墨页代理直出，可在页内直接翻页。
              {md.tags ? `　标签：${md.tags.split(/[,，]/).slice(0, 6).join("、")}` : ""}
              {md.approx && md.title ? `（按近似标题「${md.title}」命中）` : ""}
            </div>
          ) : (
            <div className="mt-3 text-[13px] leading-relaxed text-ink-400">
              {mdTried ? "这部作品暂时找不到可试读的在线章节，可先搜索其他作品。" : "正在查找可试读的在线章节…"}
            </div>
          )}
          {series && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onRead((resume?.chapter ?? series.chapters[0]!).id)}
                className="rounded-full bg-ink-100 px-4 py-1.5 text-[13px] font-medium text-ink-950 transition hover:bg-white"
              >
                {resume ? `续读 ${resume.chapter.title} · 第 ${resume.page + 1} 页` : "从第一集开始阅读"}
              </button>
              {resume && (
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
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={shareState.busy}
              onClick={() => void handleMemberShare()}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF37]/35 bg-[#D4AF37]/10 px-3.5 py-1.5 text-xs font-medium text-[#E6C875] transition hover:bg-[#D4AF37]/20 disabled:opacity-50"
            >
              <Share2 size={13} />
              {shareState.busy ? "生成中…" : "会员推荐给好友（免注册读第 1 章）"}
            </button>
          </div>
          {shareState.text && (
            <p className="mt-2 rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300" role="status">
              {shareState.text}
            </p>
          )}
          {shareState.error && (
            <p className="mt-2 text-xs text-amber-300" role="alert">
              {shareState.error}{" "}
              <a href="#/account" className="underline">前往我的账户</a>
            </p>
          )}
          {!series && md && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const saved = loadMdResume(id);
                  const target =
                    saved && md.chapters.some((row) => row.id === saved.chapter) ? saved.chapter : md.chapters[0]!.id;
                  onRead(target);
                }}
                className="rounded-full bg-ink-100 px-4 py-1.5 text-[13px] font-medium text-ink-950 transition hover:bg-white"
              >
                {(() => {
                  const saved = loadMdResume(id);
                  if (!saved) return "在线阅读第一话";
                  const found = md.chapters.findIndex((row) => row.id === saved.chapter);
                  if (found < 0) return "在线阅读第一话";
                  return `续读第 ${md.chapters[found]!.chapter ?? found + 1} 话 · 第 ${saved.page + 1} 页`;
                })()}
              </button>
            </div>
          )}
        </div>
      </div>

      {!series && md && (
        <div className="mt-6 flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2 text-[12px] text-ink-400">
          <span>{md.author || "未知作者"}</span>
          <span>·</span>
          <span>{sourceLabel(md.source ?? "weebcentral")}</span>
          <span className="ml-auto">{md.total} 话 · 在线</span>
        </div>
      )}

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

      <Suspense fallback={null}><RelatedWorks key={id} id={id}/></Suspense>
      <Suspense fallback={null}><WorkSocial id={id} user={user} /></Suspense>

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
                <span className="shrink-0 text-[11px] text-ink-400">{chapter.pageCount} 页</span>
              </button>
            ))}
          </div>
        </Section>
      )}

      {!series && md && (
        <Section title={`在线目录 · ${md.total} 话`}>
          <div className="space-y-0.5">
            {md.chapters.length > batch && <label className="flex items-center gap-3 py-2 text-sm">跳转目录
              <select className="rounded-lg bg-ink-850 p-2" value={offset} onChange={e=>setOffset(Number(e.target.value))}>
                {Array.from({length:Math.ceil(md.chapters.length/batch)},(_,i)=><option key={i} value={i*batch}>{i*batch+1} – {Math.min((i+1)*batch,md.chapters.length)}</option>)}
              </select>
            </label>}
            {md.chapters.slice(offset,offset+batch).map((chapter, index) => (
              <button
                key={chapter.id}
                type="button"
                onClick={() => onRead(chapter.id)}
                className="row flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[13px]"
              >
                <span className="w-9 shrink-0 text-ink-400">{String(offset + index + 1).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1 truncate text-ink-100">
                  {[chapter.volume ? `第 ${chapter.volume} 卷` : null, chapter.chapter ? `第 ${chapter.chapter} 话` : null, chapter.title]
                    .filter(Boolean)
                    .join(" · ") || `第 ${offset + index + 1} 话`}
                </span>
                <span className="shrink-0 rounded-full border border-white/10 px-1.5 text-[10px] text-ink-400">
                  {mdLangLabel(chapter.lang)}
                </span>
                <span className="shrink-0 text-[11px] text-ink-400">{chapter.pages ? `${chapter.pages} 页` : "在线"}</span>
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
