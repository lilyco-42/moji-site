import { useState } from "react";
import { CommunitySection } from "./Social";

const key = "moji-anonymous-metrics-opt-in";
const pages = new Set(["home", "rank", "support", "search", "series", "read", "account"]);
function allowed() {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl !== true && nav.doNotTrack !== "1";
}
function enabled() {
  try { return allowed() && localStorage.getItem(key) === "yes"; } catch { return false; }
}
let lastVisit: string | undefined;
export function reportAnonymousView(view: string) {
  if (!pages.has(view) || !enabled()) { lastVisit = undefined; return; }
  const visit = window.location.hash;
  if (visit === lastVisit) return;
  lastVisit = visit;
  const screen = matchMedia("(max-width: 767px)").matches ? "small-screen" : "large-screen";
  void fetch("/api/metrics/anonymous", { method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ view, screen }), keepalive: true }).catch(() => undefined);
}
export function AnonymousMetricsChoice() {
  const [opted, setOpted] = useState(enabled);
  const [storageError, setStorageError] = useState(false);
  return <CommunitySection title="匿名访问统计">
    <p className="text-sm text-ink-400">默认关闭。开启后只提交页面类别和屏幕宽窄，不提交账号、作品、网址、设备标识或 Cookie。</p>
    <label className="mt-3 flex items-center gap-2 text-sm text-ink-200">
      <input type="checkbox" checked={opted} disabled={!allowed()} onChange={event => {
        const next = event.currentTarget.checked;
        try {
          if (next) localStorage.setItem(key,"yes"); else localStorage.removeItem(key);
          setOpted(next); setStorageError(false);
        } catch { setStorageError(true); }
      }} />允许匿名访问统计
    </label>
    {!allowed() && <p className="mt-2 text-xs text-ink-400">已按浏览器隐私偏好关闭。</p>}
    {storageError && <p role="alert" className="mt-2 text-xs text-ink-400">浏览器未能保存设置。</p>}
  </CommunitySection>;
}
