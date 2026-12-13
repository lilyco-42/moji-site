import { coverUrl } from "./data";
import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, Compass, GitBranch, Sparkles, Users } from "lucide-react";
import { CommunitySection } from "./Social";
import { loadReadingHistory } from "./reading-history";
import { canResolveCover, resolveSearchCover, RESTRICTED_COVER } from "./search-covers";

type Preference = { enabled: boolean; useHistory: boolean; shareAggregate: boolean; tags: string[] };
type Topic = { id: string; label: string };
type SignalKind = "collaborative" | "graph" | "browsing" | "persona" | "popular" | "curated";
type Item = {
  id: string;
  title: string;
  cover?: string;
  author?: string;
  reason: string;
  signal?: SignalKind;
  matchPct?: number;
  tags: string[];
};
type Persona = {
  archetype: string;
  topGenres: { id: string; label: string; pct: number }[];
  browsingCount: number;
  collaborativePeers: number;
  authorCount: number;
};
type Feed = {
  authenticated: boolean;
  preference: Preference;
  topics: Topic[];
  items: Item[];
  mode: "personalized" | "popular";
  persona?: Persona;
};

const defaults: Preference = { enabled: false, useHistory: false, shareAggregate: false, tags: [] };
const button = "row min-h-9 rounded-lg border border-white/10 px-3 py-1.5 text-sm text-ink-200 disabled:opacity-50";
const muted = "text-sm text-ink-400";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api/recommendations" + path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new Error(typeof data?.error === "string" ? data.error : "推荐暂不可用，请重试。");
  return data as T;
}

function coverSrc(raw?: string) {
  if (!raw || raw === RESTRICTED_COVER) return undefined;
  if (raw.startsWith("/api/md/img/") || raw.startsWith("/api/catalog-cover-image/") || raw.startsWith("/catalog-thumbnails/")) {
    return raw;
  }
  try {
    const url = new URL(raw, window.location.origin);
    if (url.username || url.password || (url.port && url.origin !== window.location.origin)) return undefined;
    if (
      (url.origin === window.location.origin || url.origin === "https://media.lilyco42.top") &&
      url.pathname.startsWith("/covers/")
    ) {
      return coverUrl(url.pathname);
    }
    if (url.hostname === "media.kitsu.app" || url.hostname === "media.kitsu.io") {
      return url.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function signalBadge(signal?: SignalKind): { label: string; tone: string } | null {
  switch (signal) {
    case "collaborative":
      return { label: "同好协同", tone: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" };
    case "graph":
      return { label: "图谱关联", tone: "border-sky-400/30 bg-sky-400/10 text-sky-300" };
    case "browsing":
      return { label: "浏览记录", tone: "border-amber-400/30 bg-amber-400/10 text-amber-300" };
    case "persona":
      return { label: "画像匹配", tone: "border-violet-400/30 bg-violet-400/10 text-violet-300" };
    default:
      return null;
  }
}

function RecommendationCover({ item }: { item: Item }) {
  const initial = coverSrc(item.cover);
  const [src, setSrc] = useState<string | undefined>(initial);

  useEffect(() => {
    setSrc(initial);
    if (initial || !canResolveCover(item.id)) return;
    let alive = true;
    void resolveSearchCover(item.id).then((resolved) => {
      if (!alive || !resolved || resolved === RESTRICTED_COVER) return;
      const safe = coverSrc(resolved);
      if (safe) setSrc(safe);
    });
    return () => {
      alive = false;
    };
  }, [initial, item.id]);

  return (
    <span
      aria-hidden
      className="relative grid h-20 w-[60px] shrink-0 place-items-center overflow-hidden rounded-lg bg-white/5 text-ink-400"
    >
      <BookOpen size={16} />
      {src && (
        <img
          src={src}
          alt=""
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </span>
  );
}

export function Recommendations({ accountId }: { accountId?: string | null }) {
  return <RecommendationScreen key={accountId ?? "guest"} />;
}

function RecommendationScreen() {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [draft, setDraft] = useState<Preference>(defaults);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [revision, setRevision] = useState(0);
  const [working, setWorking] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    setPhase("loading");
    setFeed(null);
    const historyIds = loadReadingHistory()
      .slice(0, 24)
      .map((entry) => entry.seriesId);
    const query = historyIds.length
      ? "?history=" + encodeURIComponent(historyIds.join(","))
      : "";
    void request<Feed>(query, { signal: abort.signal })
      .then((data) => {
        if (abort.signal.aborted) return;
        setFeed(data);
        setDraft({ ...defaults, ...data.preference });
        setPhase("ready");
      })
      .catch(() => {
        if (!abort.signal.aborted) setPhase("error");
      });
    return () => abort.abort();
  }, [revision]);

  function setTag(id: string) {
    setDraft((p) => ({
      ...p,
      tags: p.tags.includes(id) ? p.tags.filter((tag) => tag !== id) : [...p.tags, id],
    }));
  }

  async function update(reset: boolean) {
    if (working) return;
    setWorking(true);
    setNotice("");
    setFormError("");
    try {
      const clean = draft.enabled
        ? { ...draft, shareAggregate: draft.useHistory && draft.shareAggregate }
        : defaults;
      const result = await request<{ ok: boolean }>(
        "/preference",
        reset
          ? { method: "DELETE" }
          : {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(clean),
            },
      );
      if (!result.ok) throw new Error("未能确认更新，请重试。");
      setFeed(null);
      setDraft(reset ? defaults : clean);
      setNotice(reset ? "推荐偏好已清除。" : "推荐设置已保存。");
      setRevision((n) => n + 1);
    } catch (error) {
      setFormError((error as Error).message);
    } finally {
      setWorking(false);
    }
  }

  const persona = feed?.persona;

  return (
    <div className="rise mx-auto w-full min-w-0 max-w-3xl px-4 pb-16 pt-8">
      <h1 className="flex items-center gap-2 text-[22px] font-semibold text-ink-100">
        <Sparkles size={19} aria-hidden />
        为你推荐
      </h1>
      <p className="mt-1 text-sm text-ink-400">
        融合个人阅读记录、同好协同聚合、作者与题材关系图谱和人群画像，发现你想读的漫画。
      </p>
      {notice && (
        <p className="mt-3 text-sm text-ink-200" role="status">
          {notice}
        </p>
      )}
      {phase === "loading" && (
        <p className={"mt-6 " + muted} role="status">
          正在结合阅读记录与同好图谱生成推荐…
        </p>
      )}
      {phase === "error" && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <p className={muted} role="alert">
            暂时无法读取推荐。
          </p>
          <button type="button" className={button} onClick={() => setRevision((n) => n + 1)}>
            重试
          </button>
        </div>
      )}

      {feed && persona && persona.topGenres.length > 0 && (
        <div className="mt-5 rounded-2xl border border-white/10 bg-ink-850/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Compass size={16} className="text-ink-200" aria-hidden />
              <span className="text-sm font-semibold text-ink-100">
                你的阅读画像：{persona.archetype}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-400">
              {persona.browsingCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5">
                  <BookOpen size={11} />
                  {persona.browsingCount} 部阅读记录
                </span>
              )}
              {persona.collaborativePeers > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5">
                  <Users size={11} />
                  同好聚合已激活
                </span>
              )}
              {persona.authorCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-2 py-0.5">
                  <GitBranch size={11} />
                  {persona.authorCount} 位关联作者
                </span>
              )}
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {persona.topGenres.map((g) => (
              <div key={g.id} className="rounded-xl bg-white/5 px-2.5 py-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink-100">{g.label}</span>
                  <span className="font-mono text-[11px] text-ink-300">{g.pct}%</span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-ink-200/80"
                    style={{ width: `${Math.min(100, Math.max(8, g.pct))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {feed && (
        <CommunitySection title={feed.mode === "personalized" ? "根据你的画像与浏览记录" : "热门精选"}>
          {feed.items.length ? (
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {feed.items.map((item) => {
                const badge = signalBadge(item.signal);
                return (
                  <li className="min-w-0" key={item.id}>
                    <a
                      className="row flex h-full items-start gap-3 rounded-xl border border-white/10 bg-ink-850/50 p-2.5 transition hover:border-white/20"
                      href={"#/series/" + encodeURIComponent(item.id)}
                    >
                      <RecommendationCover item={item} />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium text-ink-100">
                          {item.title}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          {badge && (
                            <span
                              className={`inline-flex rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${badge.tone}`}
                            >
                              {badge.label}
                            </span>
                          )}
                          {item.matchPct && (
                            <span className="font-mono text-[10px] text-ink-300">
                              匹配 {item.matchPct}%
                            </span>
                          )}
                        </span>
                        <span className="mt-1 block text-xs text-ink-400">{item.reason}</span>
                        <span className="mt-1 block text-[11px] text-ink-400">
                          {item.tags
                            .map((tag) => feed.topics.find((topic) => topic.id === tag)?.label)
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={muted}>暂时没有推荐作品。</p>
          )}
        </CommunitySection>
      )}

      {feed && (
        <CommunitySection title="推荐偏好">
          {!feed.authenticated ? (
            <p className={muted}>
              <a href="#/account" className="text-ink-200 underline">
                登录墨页
              </a>
              后可以保存题材偏好与同好协同设置。未登录时也会基于本机阅读记录即时为你推荐。
            </p>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event: FormEvent) => {
                event.preventDefault();
                void update(false);
              }}
            >
              <fieldset disabled={working} className="space-y-3">
                <label className="flex items-start gap-2 text-sm text-ink-200">
                  <input
                    className="mt-0.5"
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setDraft((p) => (enabled ? { ...p, enabled } : defaults));
                    }}
                  />
                  启用个性化推荐
                </label>
                {draft.enabled && (
                  <>
                    <div role="group" aria-label="喜欢的题材" className="flex flex-wrap gap-2">
                      {feed.topics.map((topic) => (
                        <button
                          type="button"
                          key={topic.id}
                          className={
                            button + (draft.tags.includes(topic.id) ? " bg-white/15 font-semibold" : "")
                          }
                          aria-pressed={draft.tags.includes(topic.id)}
                          onClick={() => setTag(topic.id)}
                        >
                          {topic.label}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-start gap-2 text-sm text-ink-200">
                      <input
                        className="mt-0.5"
                        type="checkbox"
                        checked={draft.useHistory}
                        onChange={(e) => {
                          const useHistory = e.target.checked;
                          setDraft((p) => ({
                            ...p,
                            useHistory,
                            shareAggregate: useHistory && p.shareAggregate,
                          }));
                        }}
                      />
                      用我的浏览记录、点赞和收藏构建个人画像并改善推荐
                    </label>
                    {draft.useHistory && (
                      <label className="flex items-start gap-2 text-sm text-ink-200">
                        <input
                          className="mt-0.5"
                          type="checkbox"
                          checked={draft.shareAggregate}
                          onChange={(e) => {
                            const shareAggregate = e.target.checked;
                            setDraft((p) => ({ ...p, shareAggregate }));
                          }}
                        />
                        允许匿名参与同好协同聚合，提升同类读者与图谱推荐准确度（不展示个人记录）
                      </label>
                    )}
                  </>
                )}
                <p className={muted}>
                  默认关闭。可随时取消或清除推荐偏好，不会删除原来的点赞和收藏。不用于推测年龄或身份。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button className={button} type="submit">
                    {working ? "正在保存…" : "保存设置"}
                  </button>
                  <button
                    className={button}
                    type="button"
                    disabled={
                      working ||
                      (!feed.preference.enabled &&
                        !feed.preference.tags.length &&
                        !feed.preference.useHistory &&
                        !feed.preference.shareAggregate)
                    }
                    onClick={() => void update(true)}
                  >
                    清除推荐偏好
                  </button>
                </div>
              </fieldset>
              {formError && (
                <p className="text-sm text-[#f2a4a4]" role="alert">
                  {formError}
                </p>
              )}
            </form>
          )}
        </CommunitySection>
      )}
    </div>
  );
}
