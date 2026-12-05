import { useEffect, useState } from "react";

const preference = "moji-anonymous-metrics-v1";
const routes = new Set(["home","rank","search","series","read"]);
let lastVisit: string | undefined;
let status: Promise<boolean> | undefined;

function privacySignal() {
  return (navigator as Navigator & {globalPrivacyControl?:boolean}).globalPrivacyControl === true || navigator.doNotTrack === "1";
}
function storedConsent() {
  try { return localStorage.getItem(preference)==="yes"; } catch { return false; }
}
function allowed() { return !privacySignal() && storedConsent(); }
function metricsAvailable() {
  return status ??= fetch("/api/metrics/anonymous", {credentials:"omit",referrerPolicy:"no-referrer"})
    .then(async r => r.ok && (await r.json()).available === true)
    .catch(() => false);
}
export function reportAnonymousView(view: string) {
  if (!routes.has(view) || !allowed()) { lastVisit=undefined; return; }
  const visit=location.hash;
  if(lastVisit===visit) return;
  lastVisit=visit; // Only used in memory to avoid duplicate navigation events. Never sent.
  const screen=matchMedia("(max-width: 767px)").matches?"small":matchMedia("(max-width: 1023px)").matches?"medium":"large";
  void metricsAvailable().then(active => {
    if (!active || !allowed()) return;
    return fetch("/api/metrics/anonymous",{
      method:"POST",credentials:"omit",referrerPolicy:"no-referrer",keepalive:true,
      headers:{"Content-Type":"application/json"},body:JSON.stringify({consent:true,screen}),
    }).catch(()=>undefined);
  });
}
export function AnonymousMetricsChoice() {
  const [opted,setOpted]=useState(storedConsent);
  const [active,setActive]=useState<boolean|null>(null);
  const [error,setError]=useState(false);
  useEffect(()=>{
    let live=true;
    void metricsAvailable().then(value=>{if(live)setActive(value);});
    return ()=>{live=false;};
  },[]);
  return <section className="my-8 rounded-xl border border-white/10 p-4">
    <h2 className="font-medium text-ink-100">可选访问统计</h2>
    <p className="mt-2 text-sm text-ink-400">默认关闭。开启后只统计屏幕宽度档和大致国家或地区，不记录账号、作品、原始 IP 或设备指纹。开启或关闭均不影响阅读。</p>
    <label className="mt-3 flex items-center gap-2 text-sm text-ink-200">
      <input type="checkbox" checked={opted} disabled={!opted && (privacySignal() || !active)} onChange={event=>{
        const next=event.currentTarget.checked;
        try{
          if(next)localStorage.setItem(preference,"yes");else localStorage.removeItem(preference);
          lastVisit=undefined; setOpted(next);setError(false);
        }catch{setError(true);}
      }}/>允许匿名访问统计
    </label>
    {privacySignal() ? <p className="mt-2 text-xs text-ink-400">已根据浏览器隐私偏好停止统计。</p> :
      active===false && <p className="mt-2 text-xs text-ink-400">站点暂未开启此统计功能。</p>}
    {error&&<p role="alert" className="mt-2 text-xs text-ink-400">浏览器未能保存设置。</p>}
  </section>;
}
