import {Daily} from "./Reading";
import rules from "../shared/reading.json";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Bookmark, BookOpen, ChevronLeft, ChevronRight, Cloud, Download, Heart, Loader2, LogIn, MessageCircle, Reply, Search, Sparkles, UserRound } from "lucide-react";

const GUEST_SHOWCASE = [
  { title: "葬送的芙莉莲", tag: "奇幻 · 治愈", desc: "勇者一行冒险结束后的漫长旅途与回忆" },
  { title: "进击的巨人", tag: "热血 · 悬疑", desc: "高墙之外的真相与人类命运的终极抉择" },
  { title: "海贼王 One Piece", tag: "冒险 · 经典", desc: "伟大航路全卷收录，支持多别名秒搜" },
  { title: "剑风传奇 Berserk", tag: "暗黑 · 史诗", desc: "高清原图逐页翻阅，支持单双页切换" },
  { title: "电锯人 Chainsaw Man", tag: "动作 · 鬼才", desc: "连载实时追更，阅读进度多端云同步" },
  { title: "一人之下", tag: "国漫 · 异人", desc: "支持中/日/英混合检索与同字异序召回" },
  { title: "鬼灭之刃", tag: "热血 · 完结", desc: "全卷完整收录，支持离线缓存包导入" },
  { title: "咒术回战", tag: "奇幻 · 战斗", desc: "每日签到领阅读额度，无弹窗无广告" },
];

const GUEST_FEATURES = [
  { icon: Search, title: "十万册秒级模糊检索", desc: "支持中/日/英别名、漏字与异序匹配，找书不再靠翻目录。" },
  { icon: BookOpen, title: "纯净无广沉浸阅读", desc: "单页 / 双页 / 条漫随心切换，自动记忆上次读到的页码。" },
  { icon: Cloud, title: "多端书架与离线缓存", desc: "网页、Android、Windows、macOS、Linux 一账号同步。" },
];

import { api, type User, type useSocialAccount } from "./social-session";

const EmbeddedSponsorHub = lazy(() =>
  import("./MembershipShop").then((x) => ({ default: x.MembershipShop })),
);
type Comment = {id:string;body:string;username:string;createdAt:number;mine:boolean;replyTo?:{id:string|null;username:string|null}|null};
type WorkState = {liked:boolean;favorited:boolean;likes:number;comments:Comment[]};
type Saved = {id:string;title:string;href:string};
const button = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-white/10 px-3.5 py-1.5 text-[13px] text-ink-300 transition hover:bg-ink-700 hover:text-ink-100 disabled:opacity-50";
const primary = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-ink-100 px-4 py-1.5 text-[13px] font-medium text-ink-950 transition hover:bg-white disabled:opacity-50";
const field = "composer mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-base text-ink-100 placeholder:text-ink-400 focus:outline-none";
const muted = "px-1 text-[13px] text-ink-400";
const activeButton = " border-ink-400 bg-ink-700 text-ink-100";
const savedHref = (item: Saved) =>
  /^#\/series\/[A-Za-z0-9%._~-]+$/.test(item.href) ? item.href : "#/series/" + encodeURIComponent(item.id);

// Matches the Section spacing and type on the main page and in the chapter directory.
export function CommunitySection({ title, aside, children, className = "" }: {
  title: string; aside?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={"mt-8 " + className}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1">
        <h2 className="text-[13px] font-medium text-ink-300">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return <p role="status" className={muted + " flex items-center gap-2"}><Loader2 size={15} className="animate-spin" aria-hidden="true" />{children}</p>;
}

export function AccountView({account}:{account:ReturnType<typeof useSocialAccount>}){
  const unified=location.hostname==="moji.lilyco42.top" && (account.lilycoEnabled || !!account.problem);
  const [legacy,setLegacy]=useState(false);
  const accountError=new URLSearchParams(location.search).get("account_error");
  const [register,setRegister]=useState(false);
  const [recordDevice,setRecordDevice]=useState(false);
  const [loginDevice,setLoginDevice]=useState<{kind:string;system:string;browser:string;loggedAt:number}|null>(null);
  const [deviceError,setDeviceError]=useState("");
  const [username,setName]=useState("");
  const [password,setPassword]=useState("");
  const [email,setEmail]=useState("");
  const [code,setCode]=useState("");
  const [resetMode,setResetMode]=useState(false);
  const [resetCodeSent,setResetCodeSent]=useState(false);
  const [resetNote,setResetNote]=useState("");
  const [emailNote,setEmailNote]=useState("");
  const [emailBusy,setEmailBusy]=useState(false);
  const [busy,setBusy]=useState(false);
  const [lilycoBusy,setLilycoBusy]=useState(false);
  const [err,setErr]=useState("");
  const [saved,setSaved]=useState<Saved[]>([]);
  const [page,setPage]=useState(1);
  const [more,setMore]=useState(false);
  const [ready,setReady]=useState(false);
  const [collectionError,setCollectionError]=useState("");
  const user=account.user;

  function beginLilycoLogin(){
    setLilycoBusy(true);
  }
  useEffect(()=>{
    if(!lilycoBusy) return;
    const timer=window.setTimeout(()=>window.location.assign("/api/account/lilyco/start"),60);
    return ()=>window.clearTimeout(timer);
  },[lilycoBusy]);
  useEffect(()=>{
    const reset=()=>setLilycoBusy(false);
    window.addEventListener("pageshow",reset);
    return ()=>window.removeEventListener("pageshow",reset);
  },[]);
  useEffect(()=>{
    let live=true;setLoginDevice(null);setDeviceError("");setRecordDevice(false);
    if(user) void api<{device:{kind:string;system:string;browser:string;loggedAt:number}|null}>("/api/account/login-device")
      .then(x=>{if(live)setLoginDevice(x.device);}).catch(()=>{if(live)setDeviceError("登录设备记录暂不可用。");});
    return ()=>{live=false;};
  },[user?.id]);
  useEffect(()=>{
    let active=true;
    setReady(false);
    setCollectionError("");
    if(!user){setSaved([]);setMore(false);return;}
    api<{items:Saved[];hasMore:boolean}>("/api/social/favorites?page="+page)
      .then(x=>{if(active){setSaved(x.items);setMore(x.hasMore);}})
      .catch(e=>{if(active){setSaved([]);setCollectionError(e.message);}})
      .finally(()=>{if(active)setReady(true);});
    return ()=>{active=false;};
  },[user,page]);
  async function sendResetCode(){
    setErr("");setResetNote("");
    if(!email.trim()){setErr("请先填写账号绑定的邮箱。");return;}
    setEmailBusy(true);
    try{
      const r=await api<{ok?:boolean;message?:string}>("/api/account/password/request","POST",{email:email.trim()});
      setResetCodeSent(true);
      setResetNote(r.message||"若该邮箱已绑定账号，重置验证码已发送（15 分钟内有效）。");
    }catch(e){setErr((e as Error).message);}
    finally{setEmailBusy(false);}
  }
  async function submit(e:FormEvent){
    e.preventDefault();setBusy(true);setErr("");setResetNote("");
    try{
      if(user){await api("/api/account/logout","POST",{});account.setUser(null);setLegacy(false);setResetMode(false);setEmail("");setCode("");setEmailNote("");setPage(1);void account.refresh();}
      else if(resetMode){
        const d=await api<{user:User}>("/api/account/password/reset","POST",{email:email.trim(),code:code.trim(),newPassword:password});
        account.setUser(d.user);
        setResetMode(false);setResetCodeSent(false);setCode("");setEmail("");
        void account.refresh();
      }
      else {
        const d=await api<{user:User;emailEnabled?:boolean;verificationSent?:boolean}>("/api/account/"+(register?"register":"login"),"POST",{username,password,...(register&&(account.emailEnabled||account.problem)?{email}:{}),...(!register&&recordDevice?{recordDevice:true}:{})});
        account.setUser(d.user);
        if(register&&d.emailEnabled){setEmailNote(d.verificationSent?"验证码已发出。":"账号已创建，邮件未发出，请在下方重试。");}
        void account.refresh();
      }
      setPassword("");
    }catch(e){setErr((e as Error).message);}finally{setBusy(false);}
  }
  async function submitMail(e:FormEvent, verify:boolean){
    e.preventDefault();setEmailBusy(true);setEmailNote("");
    try{
      await api("/api/account/email/"+(verify?"verify":"request"),"POST",verify?{code}:{email});
      setEmailNote(verify?"邮箱已验证。":"验证码已发出，有效期 15 分钟。");
      if(verify)setCode("");
      await account.refresh();
    }catch(e){setEmailNote((e as Error).message);}
    finally{setEmailBusy(false);}
  }
  return (
    <div className={"rise mx-auto w-full min-w-0 px-4 pb-16 pt-8 " + (!user && !legacy && !resetMode ? "max-w-3xl" : "max-w-2xl")}>
      <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-ink-100">
        {user ? <Bookmark size={19} aria-hidden="true" /> : <UserRound size={19} aria-hidden="true" />}
        {user ? "我的收藏" : resetMode ? "重置旧墨页密码" : register ? "注册墨页账号" : "墨页 · 十万册漫画免费无广阅读"}
      </h1>
      <p className="mt-1.5 text-sm text-ink-400">
        {user ? "在这里继续阅读喜欢的作品。" : resetMode ? "通过账号已绑定的邮箱获取 8 位验证码并重设密码。" : "免费无广告 · 十万册书目秒级检索 · 多端书架云同步 · 每日签到领额度"}
      </p>
      {account.problem && <div className="mt-4 rounded-xl border border-white/20 p-3 text-sm">
        <p role="alert">{account.problem}</p>
        <button type="button" className={button+" mt-2"} onClick={()=>void account.refresh()}>重试</button>
      </div>}
      {user&&<Daily/>}
      {unified && !account.loading && (
        <div className="mt-5 max-w-md space-y-3">
          {user && account.lilycoSession ? (
            <p className={muted}>已通过 Lilyco 账号登录</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2.5">
                <a href="/api/account/lilyco/start" className={primary + " flex-1 min-w-[200px]"} aria-busy={lilycoBusy}
                  onClick={(e)=>{e.preventDefault();if(!lilycoBusy)beginLilycoLogin();}}>
                  {lilycoBusy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <LogIn size={16} aria-hidden="true" />}
                  {lilycoBusy ? "正在跳转登录…" : user ? "关联 Lilyco 账号" : "使用 Lilyco 账号登录 / 注册"}
                </a>
                {!user && (
                  <a href="https://lilyco42.top/downloads/" target="_blank" rel="noreferrer" className={button}>
                    <Download size={14} aria-hidden="true" />
                    下载客户端
                  </a>
                )}
              </div>
              <p className={muted}>
                {user ? "关联后，可用 Lilyco 账号继续访问这份收藏和评论。" :
                  "30 秒免费注册（支持免邮箱快捷建号），与 Lyco Music、AI 绘图一账号互通。"}
              </p>
            </>
          )}
          {accountError && (
            <p role="alert" className="text-sm text-[#f2a4a4]">
              {accountError==="linked" ? "账号关联冲突，请核对两个账号。原有资料未合并。" : "本次授权未完成，请重新使用 Lilyco 账号登录。"}
            </p>
          )}
          {!user && <>
            <button type="button" className={button} disabled={busy} aria-expanded={legacy}
              onClick={()=>{setLegacy(!legacy);setResetMode(false);setErr("");setPassword("");setCode("");setResetNote("");setResetCodeSent(false);}}>
              {legacy ? "收起旧账号登录" : "我有旧墨页账号"}
            </button>
            {legacy && <p className={muted}>这里只验证旧墨页密码。要保留原收藏，请先登录旧账号，再选择「关联 Lilyco 账号」。</p>}
          </>}
        </div>
      )}
      {!user && !legacy && !resetMode && !account.loading && (
        <div className="mt-8 space-y-8">
          <section aria-label="核心特性" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {GUEST_FEATURES.map((f) => {
              const Icon = f.icon;
              return (
                <div key={f.title} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-ink-100">
                    <Icon size={15} className="shrink-0 text-ink-300" aria-hidden="true" />
                    <span>{f.title}</span>
                  </div>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-ink-400">{f.desc}</p>
                </div>
              );
            })}
          </section>

          <section aria-label="站内精选书目预览">
            <div className="mb-3 flex items-center justify-between px-0.5">
              <h2 className="flex items-center gap-1.5 text-[13px] font-medium text-ink-200">
                <Sparkles size={14} aria-hidden="true" />
                <span>站内热门收录精选（登录后解锁全站十万册）</span>
              </h2>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {GUEST_SHOWCASE.map((item) => (
                <a
                  key={item.title}
                  href={unified ? "/api/account/lilyco/start" : "#"}
                  onClick={(e) => { e.preventDefault(); if (!unified) { setRegister(true); return; } if (!lilycoBusy) beginLilycoLogin(); }}
                  className="group flex flex-col justify-between rounded-xl border border-white/10 bg-white/[0.025] p-3.5 transition hover:border-white/25 hover:bg-white/[0.05]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[14px] font-medium text-ink-100 group-hover:text-white">{item.title}</span>
                    <span className="shrink-0 rounded-full border border-white/10 px-2 py-0.5 text-xs text-ink-400">{item.tag}</span>
                  </div>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-ink-400">{item.desc}</p>
                  <span className="mt-2 inline-flex items-center gap-1 text-xs text-ink-300 group-hover:text-ink-100">
                    {lilycoBusy ? <><Loader2 size={12} className="animate-spin" aria-hidden="true" />正在跳转登录…</> : <>登录后阅读 <ChevronRight size={12} aria-hidden="true" /></>}
                  </span>
                </a>
              ))}
            </div>
          </section>
        </div>
      )}
      {account.loading ? (
        <div className="mt-8"><Loading>正在检查登录…</Loading></div>
      ) : (user || !unified || legacy) && (
        <form onSubmit={submit} className={user ? "mt-6" : "mt-6 max-w-sm space-y-4"}>
          {user ? (
            <div className="flex items-center gap-3 rounded-xl border border-white/10 px-3.5 py-2">
              <UserRound size={16} className="shrink-0 text-ink-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink-300">@{user.username}</span>
              <button className={button + " shrink-0"} disabled={busy}>{busy ? "正在退出…" : "退出登录"}</button>
            </div>
          ) : resetMode ? (
            <>
              <label className="block text-[13px] text-ink-300">
                绑定邮箱
                <div className="mt-1 flex gap-2">
                  <input className={field + " mt-0 flex-1"} type="email" autoComplete="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" />
                  <button type="button" className={button + " shrink-0"} disabled={emailBusy || busy} onClick={sendResetCode}>
                    {emailBusy ? "发送中…" : resetCodeSent ? "重发验证码" : "发验证码"}
                  </button>
                </div>
              </label>
              <label className="block text-[13px] text-ink-300">
                8 位邮箱验证码
                <input className={field} value={code} onChange={e => setCode(e.target.value)} required minLength={8} maxLength={8} placeholder="输入邮件中的 8 位验证码" />
              </label>
              <label className="block text-[13px] text-ink-300">
                新密码（至少 12 位）
                <input className={field} type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" required minLength={12} maxLength={128} />
              </label>
              {resetNote && <p className="text-[12px] text-emerald-300">{resetNote}</p>}
              <div className="flex flex-wrap items-center gap-2.5">
                <button className={primary} disabled={busy}>{busy ? "提交中…" : "重置密码并登录"}</button>
                <button type="button" className={button} disabled={busy} onClick={() => { setResetMode(false); setErr(""); setResetNote(""); }}>
                  返回登录
                </button>
              </div>
            </>
          ) : (
            <>
              <label className="block text-[13px] text-ink-300">
                {unified ? "旧墨页用户名" : "用户名"}
                <input className={field} value={username} onChange={e => setName(e.target.value)} autoComplete="username" required minLength={3} maxLength={24} />
              </label>
              <label className="block text-[13px] text-ink-300">
                {unified ? "旧墨页密码" : "密码"}
                <input className={field} type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={register ? "new-password" : "current-password"} required minLength={register ? 12 : 1} maxLength={128} />
              </label>
              {register && (account.emailEnabled || account.problem) && <label className="block text-[13px] text-ink-300">邮箱<input className={field} type="email" autoComplete="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></label>}
              {register && <p className="text-[12px] text-ink-400">用户名会显示在公开评论中。密码至少 12 个字符。</p>}
              {!register && <label className="flex items-start gap-2 text-[12px] text-ink-300">
                <input className="mt-0.5" type="checkbox" checked={recordDevice} onChange={e=>setRecordDevice(e.target.checked)}/>
                <span>记住这次登录的设备类别、系统和浏览器，供你和站长排查异常登录。登录会话有效时可查看（最多 7 天），可以随时清除，不记录 IP 或设备指纹。</span>
              </label>}
              <div className="flex flex-wrap items-center gap-2.5">
                <button className={primary} disabled={busy}><LogIn size={15} aria-hidden="true" />{busy ? "提交中…" : register ? "注册并登录" : "登录"}</button>
                {!unified && <button type="button" className={button} disabled={busy} onClick={() => { setRegister(!register); setErr(""); }}>
                  {register ? "已有账号" : "创建账号"}
                </button>}
                {!register && (
                  <button type="button" className={button} disabled={busy} onClick={() => { setResetMode(true); setErr(""); setResetNote(""); }}>
                    忘记密码
                  </button>
                )}
              </div>
            </>
          )}
          {err && <p role="alert" className="mt-3 text-[12px] text-[#f2a4a4]">{err}</p>}
        </form>
      )}
      {user && (
        <Suspense fallback={null}>
          <EmbeddedSponsorHub signedIn embedded />
        </Suspense>
      )}
      {user && <CommunitySection title="登录设备记录">
        <p className={muted}>{loginDevice ? [loginDevice.kind,loginDevice.system,loginDevice.browser,new Date(loginDevice.loggedAt*1000).toLocaleString("zh-CN")].join(" · ") : "暂无主动保存的登录设备信息。"}</p>
        {deviceError && <p role="alert" className={muted}>{deviceError}</p>}
        {loginDevice && <button type="button" className={button+" mt-2"} onClick={async()=>{
          try{await api("/api/account/login-device","DELETE");setLoginDevice(null);setDeviceError("");}
          catch(e){setDeviceError((e as Error).message);}
        }}>清除登录设备记录</button>}
      </CommunitySection>}
      {user && account.emailEnabled && <CommunitySection title="邮箱绑定">
        {account.email ? <p className={muted}>已验证：{account.email}</p> : <div className="max-w-sm space-y-3">
          <form className="space-y-2" onSubmit={e=>void submitMail(e,false)}>
            <label className="block text-[13px] text-ink-300">邮箱<input className={field} type="email" autoComplete="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} placeholder={account.pendingEmail??"你的邮箱地址"}/></label>
            <button className={button} disabled={emailBusy}>{account.pendingEmail?"重新发送验证码":"发送验证码"}</button>
          </form>
          {account.pendingEmail && <form className="space-y-2" onSubmit={e=>void submitMail(e,true)}>
            <p className={muted}>验证码发往 {account.pendingEmail}</p>
            <label className="block text-[13px] text-ink-300">验证码<input className={field} autoComplete="one-time-code" required maxLength={8} value={code} onChange={e=>setCode(e.target.value)}/></label>
            <button className={primary} disabled={emailBusy}>验证并绑定</button>
          </form>}
          {emailNote && <p role="status" className={muted}>{emailNote}</p>}
        </div>}
      </CommunitySection>}
      {user && (
        <CommunitySection title="收藏作品">
          {collectionError ? <p role="alert" className="px-1 text-[12px] text-[#f2a4a4]">{collectionError}</p>
            : !ready ? <Loading>正在加载收藏…</Loading>
            : !saved.length ? <p className={muted}>还没有收藏。在作品详情点「收藏」，就能回这里继续读。</p>
            : <ul className="space-y-0.5">
                {saved.map(item => <li key={item.id}>
                  <a className="row flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] text-ink-100" href={savedHref(item)}>
                    <Bookmark size={15} className="shrink-0 text-ink-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate" title={item.title}>{item.title}</span>
                    <ChevronRight size={14} className="shrink-0 text-ink-400" aria-hidden="true" />
                  </a>
                </li>)}
              </ul>}
          {(page > 1 || more) && <div className="mt-4 flex items-center gap-2">
            <button type="button" className={button} disabled={page === 1 || !ready} onClick={() => setPage(page - 1)}><ChevronLeft size={14} aria-hidden="true" />上一页</button>
            <button type="button" className={button} disabled={!more || !ready} onClick={() => setPage(page + 1)}>下一页<ChevronRight size={14} aria-hidden="true" /></button>
          </div>}
        </CommunitySection>
      )}
    </div>
  );
}
export function WorkSocial({id,user}:{id:string;user:User|null}){
  const [state,setState]=useState<WorkState|null>(null);
  const [comment,setComment]=useState("");
  const [kind,setKind]=useState("");
  const [score,setScore]=useState(5);
  const [notice,setNotice]=useState("");
  const [replyTarget,setReplyTarget]=useState<{id:string;username:string}|null>(null);
  const editor=useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setReplyTarget(null); setComment(""); }, [id,user?.id]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const url="/api/social/works/"+encodeURIComponent(id);
  const refresh=useCallback(async()=>setState(await api<WorkState>(url)),[url]);
  useEffect(()=>{let active=true;setState(null);setError("");
    api<WorkState>(url).then(x=>{if(active)setState(x);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[url,user?.id]);
  async function write(path:string,method:string,body?:unknown):Promise<boolean>{
    if(!user){window.location.hash="/account";return false;}
    setBusy(true);setError("");
    try {
      setNotice("");
      const result=await api<{quota?:{remaining:number};rewardPending?:boolean}>(url+path,method,body);
      if(result.quota)setNotice("发布成功。今天还可以阅读 "+result.quota.remaining+" 部新作品。");
      if(result.rewardPending)setNotice("帖子已发布，但额度暂未到账，请稍后联系管理员。");
    }
    catch(e){setError((e as Error).message);setBusy(false);return false;}
    try {await refresh();}catch{setError("操作已保存，暂未刷新，请重新打开作品页。");}
    finally{setBusy(false);}
    return true;
  }
  return (
    <CommunitySection
      title="作品互动"
      aside={!user ? <a href="#/account" className="row inline-flex min-h-11 items-center rounded-lg px-2 text-[12px] text-ink-300 hover:text-ink-100">去登录<ChevronRight size={14} aria-hidden="true" /></a> : undefined}
    >
      <div className="flex flex-wrap items-center gap-2 px-1">
        <button type="button" aria-pressed={state?.liked ?? false} className={button + (state?.liked ? activeButton : "") + (!user ? " opacity-60" : "")}
          disabled={busy || !state} onClick={() => void write("/reaction/like", "PUT", { active: !state?.liked })}>
          <Heart size={16} fill={state?.liked ? "currentColor" : "none"} aria-hidden="true" />
          {!user ? "登录后点赞" : state?.liked ? "已点赞" : "点赞"}{state ? <span className="tabular-nums text-ink-400">{state.likes}</span> : null}
        </button>
        <button type="button" aria-pressed={state?.favorited ?? false} className={button + (state?.favorited ? activeButton : "") + (!user ? " opacity-60" : "")}
          disabled={busy || !state} onClick={() => void write("/reaction/favorite", "PUT", { active: !state?.favorited })}>
          <Bookmark size={16} fill={state?.favorited ? "currentColor" : "none"} aria-hidden="true" />
          {!user ? "登录后收藏" : state?.favorited ? "已收藏" : "收藏"}
        </button>
      </div>

      <CommunitySection className="!mt-6" title="读者评论"
        aside={!user ? <a href="#/account" className="row inline-flex min-h-11 items-center rounded-lg px-2 text-[12px] text-ink-300 hover:text-ink-100">登录后互动<ChevronRight size={14} aria-hidden="true" /></a> : undefined}>
        {user && (
          <form className="mb-4 space-y-2.5 px-1" onSubmit={async e => {
            e.preventDefault();
            if (await write("/comments", "POST", { body: comment, replyTo: replyTarget?.id, ...(!replyTarget&&kind?{kind,score}:{}) })) {
              setComment("");
              setReplyTarget(null);
            }
          }}>
            {replyTarget && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 px-3 text-[13px] text-ink-300">
                <span className="max-w-full break-words">回复 @{replyTarget.username}</span>
                <button type="button" className="row min-h-11 rounded-md px-2 text-ink-400 hover:text-ink-100" onClick={() => { setReplyTarget(null); editor.current?.focus(); }}>取消回复</button>
              </div>
            )}
            {notice&&<p role="status" className="text-sm text-ink-100">{notice}</p>}
            {!replyTarget&&<div className="flex flex-wrap items-center gap-2">
              <select aria-label="发帖类型" className="min-h-11 rounded-xl bg-ink-700 px-3 text-base" value={kind} onChange={e=>setKind(e.target.value)}>
                <option value="">普通评论</option>
                {(["recommend","review","rating"] as const).map(k=><option key={k} value={k}>{rules.labels[k]}</option>)}
              </select>
              {kind==="rating"&&<select className="min-h-11 rounded-xl bg-ink-700 px-3 text-base" aria-label="评分" value={score} onChange={e=>setScore(Number(e.target.value))}>
                {[5,4,3,2,1].map(n=><option key={n} value={n}>{n} 星</option>)}
              </select>}
              {kind&&<p className="text-sm text-ink-300">至少 {rules.minimum} 字，每类每天首次发布 +{rules.reward} 部。</p>}
            </div>}
            <label className="sr-only" htmlFor="moji-comment">{replyTarget ? "输入回复" : "发表评论"}</label>
            <textarea ref={editor} id="moji-comment" className={field + " resize-y"} rows={3} maxLength={kind&&!replyTarget?480:500}
              placeholder={replyTarget ? "写下你的回复…" : "聊聊这部作品…"} value={comment} onChange={e => setComment(e.target.value)} />
            <button className={primary} disabled={busy || !comment.trim()}>
              <MessageCircle size={15} aria-hidden="true" />{replyTarget ? "发送回复" : "发表评论"}
            </button>
          </form>
        )}
        {error && <p role="alert" className="px-1 text-[12px] text-[#f2a4a4]">{error}</p>}
        {!state && !error && <Loading>正在读取评论…</Loading>}
        {state && !state.comments.length && <p className={muted}>还没有评论。</p>}
        {state && state.comments.length > 0 && (
          <ul className="space-y-0.5">
            {state.comments.map(item => {
              const date = new Date(item.createdAt * 1000);
              return (
                <li className={"row rounded-lg px-2.5 py-2.5" + (item.replyTo ? " border-l border-white/15" : "")} key={item.id}>
                  {item.replyTo && <p className="mb-1 break-words text-[12px] text-ink-400">
                    <Reply size={12} className="mr-1 inline" aria-hidden="true" />
                    {item.replyTo.username ? "回复 @" + item.replyTo.username : "原评论已删除"}
                  </p>}
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-400">
                    <strong className="max-w-full break-words font-medium text-ink-100">{item.username}</strong>
                    <time dateTime={date.toISOString()}>{date.toLocaleDateString("zh-CN")}</time>
                    {user && <span className="ml-auto flex shrink-0 items-center gap-0.5">
                      <button type="button" className="min-h-11 rounded-md px-2 text-ink-400 hover:text-ink-100" aria-label={`回复 @${item.username}`}
                        disabled={busy} onClick={() => { setReplyTarget({ id: item.id, username: item.username }); editor.current?.focus(); }}>回复</button>
                      {item.mine && <button type="button" className="min-h-11 rounded-md px-2 text-ink-400 hover:text-ink-100"
                        disabled={busy} onClick={() => { if (confirm("删除这条评论？")) void write("/comments/" + encodeURIComponent(item.id), "DELETE"); }}>删除</button>}
                    </span>}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-100">{item.body}</p>
                </li>
              );
            })}
          </ul>
        )}
      </CommunitySection>
    </CommunitySection>
  );
}
