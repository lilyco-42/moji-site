import { Membership } from "./Reading";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Heart, Shield, UserRound } from "lucide-react";
import { CommunitySection } from "./Social";

type User = { id: string; username: string; createdAt: number; banned: boolean; bannedUntil: number | null; emailVerified: boolean };
type Detail = { username: string; createdAt: number; verifiedEmail: string | null; emailVerifiedAt: number | null; bannedAt: number | null; bannedUntil: number | null; likeCount: number;
  commentCount: number; loginDevice: {kind:string;system:string;browser:string;loggedAt:number}|null; recentComments: { id: string; body: string; createdAt: number; workId: string; title: string }[] };
type Like = { id: string; title: string; likedAt: number };
type Page<T> = { items: T[]; page: number; hasMore: boolean };
type Result<T> = { state: "loading" } | { state: "error"; error: string } | { state: "ok"; data: Page<T> };
type Action = "ban" | "unban";
const durations = {hour:"1 小时",day:"1 天",week:"7 天",month:"30 天",permanent:"永久（手动解封）"} as const;
type Duration = keyof typeof durations;
const timeFormatter=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const chinaTime=(seconds:number)=>Number.isFinite(seconds)?timeFormatter.format(seconds*1000)+"（UTC+8）":"—";
type Confirm = { user: User; action: Action };

const button = "row min-h-9 rounded-lg border border-white/10 px-3 py-1.5 text-sm text-ink-200 disabled:cursor-not-allowed disabled:opacity-50";
const input = "w-full rounded-lg border border-white/15 bg-ink-800 px-3 py-2 text-sm text-ink-100 outline-none focus:border-white/40";
const subdued = "text-sm text-ink-400";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch("/api/admin" + path, { credentials: "same-origin", cache: "no-store", ...init });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new Error("请先登录站长账号。");
    if (response.status === 403) throw new Error("只有站长可以访问用户管理。");
    throw new Error(typeof body?.error === "string" ? body.error : "操作未完成，请重试。");
  }
  if (!body) throw new Error("暂时无法读取用户数据。");
  return body as T;
}

function date(seconds: number) {
  if (!Number.isFinite(seconds)) return "—";
  return new Date(seconds * 1000).toLocaleDateString("zh-CN");
}

function Pages({ page, hasMore, previous, next }: { page: number; hasMore: boolean; previous: () => void; next: () => void }) {
  return <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-400">
    <button className={button} type="button" disabled={page <= 1} onClick={previous}><ChevronLeft size={14} className="mr-1 inline" aria-hidden />上一页</button>
    <span>第 {page} 页</span>
    <button className={button} type="button" disabled={!hasMore} onClick={next}>下一页<ChevronRight size={14} className="ml-1 inline" aria-hidden /></button>
  </div>;
}

export function AdminUsers() {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [listReload, setListReload] = useState(0);
  const [users, setUsers] = useState<Result<User>>({ state: "loading" });
  const [selected, setSelected] = useState<User | null>(null);
  const selectedId = selected?.id;
  const [likePage, setLikePage] = useState(1);
  const [likeReload, setLikeReload] = useState(0);
  const [detail, setDetail] = useState<{ data?: Detail; error?: string }>({});
  const [likes, setLikes] = useState<Result<Like>>({ state: "loading" });
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState<Duration>("day");
  const [writing, setWriting] = useState(false);
  const busy = useRef(false);
  const [notice, setNotice] = useState("");
  const [writeError, setWriteError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setUsers({ state: "loading" });
    const params = new URLSearchParams({ q: query, page: String(page) });
    void request<Page<User>>("/users?" + params, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setUsers({ state: "ok", data });
    }).catch(error => {
      if (!controller.signal.aborted) setUsers({ state: "error", error: error.message });
    });
    return () => controller.abort();
  }, [query, page, listReload]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    setLikes({ state: "loading" });
    void request<Page<Like>>("/users/" + encodeURIComponent(selectedId) + "/likes?page=" + likePage, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setLikes({ state: "ok", data });
    }).catch(error => {
      if (!controller.signal.aborted) setLikes({ state: "error", error: error.message });
    });
    return () => controller.abort();
  }, [selectedId, likePage, likeReload]);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    setDetail({});
    void request<Detail>("/users/" + encodeURIComponent(selectedId), { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDetail({ data }); })
      .catch(error => { if (!controller.signal.aborted) setDetail({ error: error.message }); });
    return () => controller.abort();
  }, [selectedId, likeReload]);

  function search(event: FormEvent) {
    event.preventDefault();
    setPage(1);
    setQuery(draft.trim());
    setListReload(n => n + 1);
  }

  function seeLikes(user: User) {
    setLikes({ state: "loading" });
    setDetail({});
    setLikePage(1);
    setSelected(user);
    setLikeReload(n => n + 1);
  }

  function openConfirm(user: User) {
    setNotice("");
    setWriteError("");
    setReason("");
    setDuration("day");
    setConfirm({ user, action: user.banned ? "unban" : "ban" });
  }

  async function moderate(event: FormEvent) {
    event.preventDefault();
    if (!confirm || busy.current || !reason.trim()) return;
    const { user, action } = confirm;
    busy.current = true;
    setWriting(true);
    setWriteError("");
    try {
      const result = await request<{ ok: boolean; banned: boolean; expiresAt: number | null }>("/users/" + encodeURIComponent(user.id) + "/moderation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason: reason.trim(), ...(action==="ban"?{duration}:{}) }),
      });
      if (!result.ok || typeof result.banned !== "boolean") throw new Error("未能确认更新结果，请刷新后再检查。");
      setUsers(current => current.state === "ok" ? { ...current, data: { ...current.data,
        items: current.data.items.map(row => row.id === user.id ? { ...row, banned: result.banned, bannedUntil:result.expiresAt } : row),
      } } : current);
      setSelected(current => current?.id === user.id ? { ...current, banned: result.banned, bannedUntil:result.expiresAt } : current);
      if (selectedId === user.id) setLikeReload(n => n + 1);
      setNotice("@" + user.username + (result.banned ? " 已封禁。" : " 已解封。"));
      setConfirm(null);
      setReason("");
    } catch (error) {
      setWriteError((error as Error).message);
    } finally {
      busy.current = false;
      setWriting(false);
    }
  }

  return <div className="rise mx-auto w-full min-w-0 max-w-4xl px-4 pb-16 pt-8">
    <h1 className="flex items-center gap-2 text-[22px] font-semibold text-ink-100"><Shield size={19} aria-hidden />用户管理</h1>
    <p className="mt-1 text-sm text-ink-400">仅站长可查看用户状态和作品点赞，或执行账号封禁。</p>
    {notice && <p role="status" className="mt-3 text-sm text-ink-200">{notice}</p>}
    <CommunitySection title="注册用户">
      <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={search}>
        <label className="min-w-40 flex-1 text-sm text-ink-300">搜索用户名
          <input className={input + " mt-1 block"} value={draft} maxLength={24} onChange={event => setDraft(event.target.value)} />
        </label>
        <button className={button} type="submit">搜索</button>
      </form>
      {users.state === "loading" && <p role="status" className={subdued}>正在加载用户…</p>}
      {users.state === "error" && <div className="flex flex-wrap items-center gap-2"><p role="alert" className={subdued}>{users.error}</p>
        <button className={button} type="button" onClick={() => setListReload(n => n + 1)}>重试</button></div>}
      {users.state === "ok" && <>
        {!users.data.items.length ? <p className={subdued}>没有找到用户。</p> : <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-ink-400"><tr>
              <th className="px-2 py-2">用户名</th><th className="px-2 py-2">注册日期</th>
              <th className="px-2 py-2">邮箱</th><th className="px-2 py-2">状态</th><th className="px-2 py-2">操作</th>
            </tr></thead>
            <tbody>{users.data.items.map(user => <tr key={user.id} className="border-t border-white/10 text-ink-300">
              <th scope="row" className="break-all px-2 py-2 text-ink-100"><UserRound size={13} className="mr-1 inline" aria-hidden />@{user.username}</th>
              <td className="whitespace-nowrap px-2 py-2">{chinaTime(user.createdAt)}</td>
              <td className="whitespace-nowrap px-2 py-2">{user.emailVerified ? "已验证" : "未验证"}</td>
              <td className="whitespace-nowrap px-2 py-2">{user.banned ? (user.bannedUntil ? "至 "+chinaTime(user.bannedUntil) : "永久封禁") : "正常"}</td>
              <td className="px-2 py-2"><div className="flex flex-wrap gap-1.5">
                <button className={button} type="button" onClick={() => seeLikes(user)} aria-label={"查看 @" + user.username + " 的用户详情"}>用户详情</button>
                <button className={button} type="button" disabled={writing}
                  onClick={() => openConfirm(user)} aria-label={(user.banned ? "解封" : "封禁") + " @" + user.username}>{user.banned ? "解封" : "封禁"}</button>
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>}
        <Pages page={users.data.page} hasMore={users.data.hasMore} previous={() => setPage(n => Math.max(1, n - 1))} next={() => setPage(n => n + 1)} />
      </>}
    </CommunitySection>
    {confirm && <CommunitySection title={(confirm.action === "ban" ? "确认封禁 @" : "确认解封 @") + confirm.user.username}>
      <form className="space-y-3" onSubmit={moderate}>
        <p className={subdued}>{confirm.action === "ban" ? "封禁会撤销该用户的现有登录，阻止再次登录。" : "解封后，该用户可重新登录。"}</p>
        {confirm.action==="ban" && <label className="block text-sm text-ink-300">封禁时长
          <select className={input + " mt-1 block"} value={duration} disabled={writing}
            onChange={event => setDuration(event.target.value as Duration)}>
            {Object.entries(durations).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>}
        <label className="block text-sm text-ink-300">操作原因
          <textarea key={confirm.user.id + confirm.action} autoFocus className={input + " mt-1 block"} value={reason} disabled={writing} required maxLength={200}
            onChange={event => setReason(event.target.value)} rows={2} />
        </label>
        {writeError && <p role="alert" className="text-sm text-[#f2a4a4]">{writeError}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={button} type="submit" disabled={writing || !reason.trim()}>{writing ? "提交中…" : confirm.action === "ban" ? "确认封禁" : "确认解封"}</button>
          <button className={button} type="button" disabled={writing} onClick={() => setConfirm(null)}>取消</button>
        </div>
      </form>
    </CommunitySection>}
    {selected && <>
      <CommunitySection title={"@" + selected.username + " 的站内活动"}>
        <Membership key={selected.id} id={selected.id}/>
        {detail.error ? <p role="alert" className={subdued}>{detail.error}</p> : !detail.data ? <p role="status" className={subdued}>正在加载详情…</p> : <>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {[
              ["注册时间", chinaTime(detail.data.createdAt)],
              ["已验证邮箱", detail.data.verifiedEmail ?? "尚未验证邮箱"],
              ["邮箱验证时间", detail.data.emailVerifiedAt ? chinaTime(detail.data.emailVerifiedAt) : "未验证"],
              ["账号状态", detail.data.bannedAt ? (detail.data.bannedUntil ? "至 "+chinaTime(detail.data.bannedUntil) : "永久封禁") : "正常"],
              ["已赞作品", String(detail.data.likeCount)],
              ["公开评论", String(detail.data.commentCount)],
              ["最近登录设备", detail.data.loginDevice ? [detail.data.loginDevice.kind,detail.data.loginDevice.system,detail.data.loginDevice.browser].join(" · ") : "暂无自愿记录"],
              ["设备登录时间", detail.data.loginDevice ? chinaTime(detail.data.loginDevice.loggedAt) : "—"],
            ].map(([label,value]) => <div key={label} className="rounded-lg border border-white/10 p-2"><dt className="text-ink-400">{label}</dt><dd className="mt-1 break-all text-ink-100">{value}</dd></div>)}
          </dl>
          <h3 className="mb-2 mt-4 text-sm text-ink-300">最近公开评论</h3>
          {detail.data.recentComments.length === 0 ? <p className={subdued}>暂无评论。</p> : <ul className="space-y-1">
            {detail.data.recentComments.map(c => <li className="row rounded-lg border border-white/10 p-2 text-sm" key={c.id}>
              <a className="font-medium text-ink-100 hover:underline" href={"#/series/" + encodeURIComponent(c.workId)}>{c.title}</a>
              <span className="ml-2 text-xs text-ink-400">{date(c.createdAt)}</span>
              <p className="mt-1 whitespace-pre-wrap break-words text-ink-300">{c.body}</p>
            </li>)}
          </ul>}
        </>}
      </CommunitySection>
      <CommunitySection title={"@" + selected.username + " 点赞的作品"}>
      {likes.state === "loading" && <p role="status" className={subdued}>正在加载点赞…</p>}
      {likes.state === "error" && <div className="flex flex-wrap items-center gap-2"><p role="alert" className={subdued}>{likes.error}</p>
        <button className={button} type="button" onClick={() => setLikeReload(n => n + 1)}>重试</button></div>}
      {likes.state === "ok" && <>
        {!likes.data.items.length ? <p className={subdued}>还没有点赞记录。</p> : <ul className="space-y-1">
          {likes.data.items.map(item => <li key={item.id}>
            <a className="row flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-100" href={"#/series/" + encodeURIComponent(item.id)}>
              <Heart size={14} aria-hidden /><span className="min-w-0 flex-1 break-words">{item.title}</span><time className="shrink-0 text-xs text-ink-400">{date(item.likedAt)}</time>
            </a>
          </li>)}
        </ul>}
        <Pages page={likes.data.page} hasMore={likes.data.hasMore} previous={() => setLikePage(n => Math.max(1, n - 1))} next={() => setLikePage(n => n + 1)} />
      </>}
      <button type="button" className={button + " mt-3"} onClick={() => setSelected(null)}>关闭用户详情</button>
      </CommunitySection>
    </>}
  </div>;
}
