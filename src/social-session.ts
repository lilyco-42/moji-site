import { useCallback, useEffect, useState } from "react";

export type User = {id:string;username:string};

export async function api<T>(url:string,method="GET",body?:unknown):Promise<T>{
  const response=await fetch(url,{signal:AbortSignal.timeout(15000),method,credentials:"same-origin",headers:body===undefined?undefined:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)});
  const result=await response.json().catch(()=>null);
  if(!response.ok || result===null) throw new Error(result?.error??"请求失败，请稍后重试");
  return result as T;
}
export function useSocialAccount(){
  const [user,setUser]=useState<User|null>(null);
  const [unavailable,setUnavailable]=useState(false);
  const [loading,setLoading]=useState(true);
  const [mail,setMail]=useState({emailEnabled:false,lilycoEnabled:false,email:null as string|null,pendingEmail:null as string|null});
  const refresh=useCallback(async()=>{
    try { setUnavailable(false); const data=await api<{user:User|null;emailEnabled?:boolean;lilycoEnabled?:boolean;email?:string|null;pendingEmail?:string|null}>("/api/account/session");setUser(data.user);setMail({emailEnabled:!!data.emailEnabled,lilycoEnabled:!!data.lilycoEnabled,email:data.email??null,pendingEmail:data.pendingEmail??null}); }
    catch { setUser(null); setUnavailable(true); }
    finally { setLoading(false); }
  },[]);
  useEffect(()=>{ void refresh(); },[refresh]);
  return {user,setUser,loading,unavailable,refresh,...mail};
}
