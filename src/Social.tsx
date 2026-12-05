import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Bookmark, Heart, MessageCircle } from "lucide-react";

type User = {id:string;username:string};
type Comment = {id:string;body:string;username:string;createdAt:number;mine:boolean};
type WorkState = {liked:boolean;favorited:boolean;likes:number;comments:Comment[]};
type Saved = {id:string;title:string;href:string};
const button = "flex min-h-9 items-center gap-2 rounded-xl border border-white/15 px-3 py-1.5 text-sm text-ink-100 hover:bg-white/10 disabled:opacity-50";
const field = "w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-ink-100 focus:border-white/40 focus:outline-none";
async function api<T>(url:string,method="GET",body?:unknown):Promise<T>{
  const response=await fetch(url,{method,credentials:"same-origin",headers:body===undefined?undefined:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json().catch(()=>null);
  if(!response.ok || result===null) throw new Error(result?.error??"请求失败，请稍后重试");
  return result as T;
}
export function useSocialAccount(){
  const [user,setUser]=useState<User|null>(null);
  const [loading,setLoading]=useState(true);
  const refresh=useCallback(async()=>{
    try { const data=await api<{user:User|null}>("/api/account/session");setUser(data.user); }
    catch { setUser(null); }
    finally { setLoading(false); }
  },[]);
  useEffect(()=>{ void refresh(); },[refresh]);
  return {user,setUser,loading};
}
export function AccountView({account}:{account:ReturnType<typeof useSocialAccount>}){
  const [register,setRegister]=useState(false);
  const [username,setName]=useState("");
  const [password,setPassword]=useState("");
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState("");
  const [saved,setSaved]=useState<Saved[]>([]);
  const [page,setPage]=useState(1);
  const [more,setMore]=useState(false);
  const [ready,setReady]=useState(false);
  const [collectionError,setCollectionError]=useState("");
  const user=account.user;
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
  async function submit(e:FormEvent){
    e.preventDefault();setBusy(true);setErr("");
    try{
      if(user){await api("/api/account/logout","POST",{});account.setUser(null);setPage(1);}
      else {const d=await api<{user:User}>("/api/account/"+(register?"register":"login"),"POST",{username,password});account.setUser(d.user);}
      setPassword("");
    }catch(e){setErr((e as Error).message);}finally{setBusy(false);}
  }
  return <section className="mx-auto max-w-xl px-4 py-8">
    <p className="mb-2 text-xs tracking-wider text-ink-400">MOJI / BOOKSHELF</p>
    <h1 className="mb-5 text-2xl font-semibold text-ink-100">{user?"我的收藏":register?"注册墨页账号":"登录墨页"}</h1>
    {account.loading?<p className="text-sm text-ink-400">正在检查登录…</p>:<form className="space-y-3 rounded-2xl border border-white/10 p-4" onSubmit={submit}>
      {user?<div className="flex items-center justify-between gap-3"><span className="truncate text-sm text-ink-300">@{user.username}</span><button className={button} disabled={busy}>退出登录</button></div>:
        <>
          <label className="block text-sm text-ink-300">用户名<input className={field} value={username} onChange={e=>setName(e.target.value)} autoComplete="username" required minLength={3} maxLength={24}/></label>
          <label className="block text-sm text-ink-300">密码<input className={field} type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete={register?"new-password":"current-password"} required minLength={12} maxLength={128}/></label>
          {register&&<p className="text-xs text-ink-400">用户名会显示在公开评论中。密码至少 12 个字符。</p>}
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy}>{busy?"提交中…":register?"注册并登录":"登录"}</button>
            <button type="button" className={button} onClick={()=>{setRegister(!register);setErr("");}}>{register?"已有账号":"创建账号"}</button>
          </div>
        </>}
      {err&&<p role="alert" className="text-sm text-red-300">{err}</p>}
    </form>}
    {user&&<div className="mt-5">
      {collectionError?<p role="alert" className="text-sm text-red-300">{collectionError}</p>:!ready?<p className="text-sm text-ink-400">正在加载收藏…</p>:!saved.length?<p className="text-sm text-ink-400">还没有收藏。在作品详情点「收藏」，就能回这里继续读。</p>:
        <ul className="divide-y divide-white/10 rounded-xl border border-white/10">{saved.map(item=><li key={item.id}><a className="block px-4 py-3 text-sm text-ink-100 hover:bg-white/10" href={item.href}>{item.title}</a></li>)}</ul>}
      {(page>1||more)&&<div className="mt-4 flex gap-2">
        <button className={button} disabled={page===1||!ready} onClick={()=>setPage(page-1)}>上一页</button>
        <button className={button} disabled={!more||!ready} onClick={()=>setPage(page+1)}>下一页</button>
      </div>}
    </div>}
  </section>;
}
export function WorkSocial({id,user}:{id:string;user:User|null}){
  const [state,setState]=useState<WorkState|null>(null);
  const [comment,setComment]=useState("");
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
    try {await api(url+path,method,body);}
    catch(e){setError((e as Error).message);setBusy(false);return false;}
    try {await refresh();}catch{setError("操作已保存，暂未刷新，请重新打开作品页。");}
    finally{setBusy(false);}
    return true;
  }
  return <section className="mt-8 space-y-4 rounded-2xl border border-white/10 p-4" aria-label="作品互动">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" aria-pressed={state?.liked??false} className={button} disabled={busy||!state} onClick={()=>void write("/reaction/like","PUT",{active:!state?.liked})}><Heart size={17} fill={state?.liked?"currentColor":"none"}/>{state?.liked?"已点赞":"点赞"} {state?.likes??""}</button>
      <button type="button" aria-pressed={state?.favorited??false} className={button} disabled={busy||!state} onClick={()=>void write("/reaction/favorite","PUT",{active:!state?.favorited})}><Bookmark size={17} fill={state?.favorited?"currentColor":"none"}/>{state?.favorited?"已收藏":"收藏"}</button>
      {!user&&<a href="#/account" className="px-1 text-sm text-ink-400 underline">登录后互动</a>}
    </div>
    <h2 className="flex items-center gap-2 text-base font-semibold text-ink-100"><MessageCircle size={17}/>评论</h2>
    {user&&<form className="space-y-2" onSubmit={async e=>{e.preventDefault();if(await write("/comments","POST",{body:comment}))setComment("");}}>
      <label className="sr-only" htmlFor="moji-comment">发表评论</label>
      <textarea id="moji-comment" className={field} rows={3} maxLength={500} placeholder="聊聊这部作品…" value={comment} onChange={e=>setComment(e.target.value)}/>
      <button className={button} disabled={busy||!comment.trim()}>发表评论</button>
    </form>}
    {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
    {state&&!state.comments.length&&<p className="text-sm text-ink-400">还没有评论。</p>}
    <ul className="divide-y divide-white/10">{state?.comments.map(item=><li className="py-3" key={item.id}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-400"><strong className="text-ink-200">{item.username}</strong><time>{new Date(item.createdAt*1000).toLocaleDateString("zh-CN")}</time>
      {item.mine&&<button type="button" className="ml-auto min-h-8 underline" disabled={busy} onClick={()=>{if(confirm("删除这条评论？"))void write("/comments/"+encodeURIComponent(item.id),"DELETE");}}>删除</button>}</div>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-100">{item.body}</p>
    </li>)}</ul>
  </section>;
}
