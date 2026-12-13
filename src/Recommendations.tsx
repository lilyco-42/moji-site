import {coverUrl} from "./data";
import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, Sparkles } from "lucide-react";
import { CommunitySection } from "./Social";

type Preference = { enabled: boolean; useHistory: boolean; shareAggregate: boolean; tags: string[] };
type Topic = { id: string; label: string };
type Item = { id: string; title: string; cover?: string; reason: string; tags: string[] };
type Feed = { authenticated: boolean; preference: Preference; topics: Topic[]; items: Item[]; mode: "personalized" | "popular" };
const defaults: Preference = { enabled: false, useHistory: false, shareAggregate: false, tags: [] };
const button = "row min-h-9 rounded-lg border border-white/10 px-3 py-1.5 text-sm text-ink-200 disabled:opacity-50";
const muted = "text-sm text-ink-400";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api/recommendations" + path, { credentials: "same-origin", cache: "no-store", ...init });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(typeof data?.error === "string" ? data.error : "推荐暂不可用，请重试。");
  return data as T;
}
function coverSrc(raw?: string) {
  if (!raw) return undefined;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.username || url.password || url.port && url.origin !== window.location.origin) return undefined;
    return (url.origin === window.location.origin || url.origin === "https://media.lilyco42.top") && url.pathname.startsWith("/covers/")
      ? coverUrl(url.pathname) : undefined;
  } catch { return undefined; }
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
    void request<Feed>("", { signal: abort.signal }).then(data => {
      if (abort.signal.aborted) return;
      setFeed(data);
      setDraft({ ...defaults, ...data.preference });
      setPhase("ready");
    }).catch(() => {
      if (!abort.signal.aborted) setPhase("error");
    });
    return () => abort.abort();
  }, [revision]);

  function setTag(id: string) {
    setDraft(p => ({ ...p, tags: p.tags.includes(id) ? p.tags.filter(tag => tag !== id) : [...p.tags, id] }));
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
      const result = await request<{ ok: boolean }>("/preference", reset ? { method: "DELETE" } : {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(clean),
      });
      if (!result.ok) throw new Error("未能确认更新，请重试。");
      setFeed(null);
      setDraft(reset ? defaults : clean);
      setNotice(reset ? "推荐偏好已清除。" : "推荐设置已保存。");
      setRevision(n => n + 1);
    } catch (error) {
      setFormError((error as Error).message);
    } finally { setWorking(false); }
  }

  return <div className="rise mx-auto w-full min-w-0 max-w-3xl px-4 pb-16 pt-8">
    <h1 className="flex items-center gap-2 text-[22px] font-semibold text-ink-100"><Sparkles size={19} aria-hidden />为你推荐</h1>
    <p className="mt-1 text-sm text-ink-400">发现想读的漫画。是否使用个人偏好，由你决定。</p>
    {notice && <p className="mt-3 text-sm text-ink-200" role="status">{notice}</p>}
    {phase === "loading" && <p className={"mt-6 " + muted} role="status">正在加载推荐…</p>}
    {phase === "error" && <div className="mt-5 flex flex-wrap items-center gap-2"><p className={muted} role="alert">暂时无法读取推荐。</p><button type="button" className={button} onClick={() => setRevision(n => n + 1)}>重试</button></div>}
    {feed && <CommunitySection title={feed.mode === "personalized" ? "根据你的偏好" : "热门精选"}>
      {feed.items.length ? <ul className="grid gap-2 sm:grid-cols-2">
        {feed.items.map(item => {
          const cover = coverSrc(item.cover);
          return <li className="min-w-0" key={item.id}><a className="row flex h-full items-start gap-3 rounded-xl border border-white/10 p-2.5" href={"#/series/" + encodeURIComponent(item.id)}>
            <span aria-hidden className="relative grid h-16 w-12 shrink-0 place-items-center overflow-hidden rounded bg-white/5 text-ink-400">
              <BookOpen size={16} />
              {cover && <img src={cover} alt="" decoding="async" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.hidden = true; }} className="absolute inset-0 h-full w-full object-cover"/>}
            </span>
            <span className="min-w-0"><span className="block break-words text-sm font-medium text-ink-100">{item.title}</span>
              <span className="mt-1 block text-xs text-ink-400">{item.reason}</span>
              <span className="mt-1 block text-xs text-ink-400">{item.tags.map(tag => feed.topics.find(topic => topic.id === tag)?.label).filter(Boolean).join(" · ")}</span>
            </span>
          </a></li>;
        })}
      </ul> : <p className={muted}>暂时没有推荐作品。</p>}
    </CommunitySection>}

    {feed && <CommunitySection title="推荐偏好">
      {!feed.authenticated ? <p className={muted}><a href="#/account" className="text-ink-200 underline">登录墨页</a>后可以自愿保存题材偏好。不登录也可以浏览精选。</p>
        : <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void update(false); }}>
          <fieldset disabled={working} className="space-y-3">
            <label className="flex items-start gap-2 text-sm text-ink-200">
              <input className="mt-0.5" type="checkbox" checked={draft.enabled} onChange={e => {
                const enabled = e.target.checked;
                setDraft(p => enabled ? { ...p, enabled } : defaults);
              }} />启用个性化推荐
            </label>
            {draft.enabled && <>
              <div role="group" aria-label="喜欢的题材" className="flex flex-wrap gap-2">
                {feed.topics.map(topic => <button type="button" key={topic.id}
                  className={button + (draft.tags.includes(topic.id) ? " bg-white/15 font-semibold" : "")}
                  aria-pressed={draft.tags.includes(topic.id)} onClick={() => setTag(topic.id)}>{topic.label}</button>)}
              </div>
              <label className="flex items-start gap-2 text-sm text-ink-200">
                <input className="mt-0.5" type="checkbox" checked={draft.useHistory} onChange={e => {
                  const useHistory = e.target.checked;
                  setDraft(p => ({ ...p, useHistory, shareAggregate: useHistory && p.shareAggregate }));
                }} />用我自己的点赞和收藏改善推荐
              </label>
              {draft.useHistory && <label className="flex items-start gap-2 text-sm text-ink-200">
                <input className="mt-0.5" type="checkbox" checked={draft.shareAggregate} onChange={e => {
                  const shareAggregate = e.target.checked;
                  setDraft(p => ({ ...p, shareAggregate }));
                }} />允许把我的点赞和收藏匿名汇总，帮助给同好推荐（不展示个人记录）
              </label>}
            </>}
            <p className={muted}>默认关闭。可随时取消或清除推荐偏好，不会删除原来的点赞和收藏。不用于推测年龄或身份。</p>
            <div className="flex flex-wrap gap-2">
              <button className={button} type="submit">{working ? "正在保存…" : "保存设置"}</button>
              <button className={button} type="button" disabled={working || !feed.preference.enabled && !feed.preference.tags.length && !feed.preference.useHistory && !feed.preference.shareAggregate} onClick={() => void update(true)}>清除推荐偏好</button>
            </div>
          </fieldset>
          {formError && <p className="text-sm text-[#f2a4a4]" role="alert">{formError}</p>}
        </form>}
    </CommunitySection>}
  </div>;
}
