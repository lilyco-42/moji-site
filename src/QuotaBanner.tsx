import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, X } from "lucide-react";

type QuotaData = {
  used: number;
  limit: number;
  pct: number;
  level: "ok" | "warn" | "critical" | "exhausted";
};

const DISMISS_KEY = "moji_quota_banner_dismissed";

export function QuotaBanner() {
  const [quota, setQuota] = useState<QuotaData | null>(null);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let live = true;
    void fetch("/api/status/quota", { credentials: "omit" })
      .then(async (r) => {
        if (!live) return;
        if (r.status === 429) {
          setQuota({ used: 100000, limit: 100000, pct: 100, level: "exhausted" });
          return;
        }
        if (!r.ok) return;
        const data = (await r.json().catch(() => null)) as QuotaData | null;
        if (data && typeof data.used === "number" && typeof data.limit === "number") {
          setQuota(data);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!quota) return null;
  if (dismissed && quota.level === "ok") return null;

  const isCrit = quota.level === "critical" || quota.level === "exhausted";
  const isWarn = quota.level === "warn";

  const shell = isCrit
    ? "border-rose-400/25 bg-rose-500/10 text-rose-200"
    : isWarn
      ? "border-amber-400/25 bg-amber-500/10 text-amber-200"
      : "border-white/8 bg-white/[0.03] text-ink-300";

  const dot = isCrit ? "bg-rose-400" : isWarn ? "bg-amber-400" : "bg-emerald-400";

  const label =
    quota.level === "exhausted"
      ? "今日公益免费额度已满 · 08:00 重置"
      : isCrit
        ? `今日免费额度将满 ${quota.pct}% · 08:00 重置`
        : isWarn
          ? `今日免费额度已用 ${quota.pct}% · 08:00 重置`
          : `免费无广 · 今日访问 ${quota.used.toLocaleString("zh-CN")} / ${quota.limit.toLocaleString("zh-CN")}（${quota.pct}%）`;

  return (
    <div
      role="status"
      className={`flex items-center justify-between gap-2 border-b px-3 py-1.5 text-[11px] ${shell}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
        <Activity size={12} className="shrink-0 opacity-75" aria-hidden="true" />
        <span className="truncate font-mono">{label}</span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <a
          href="#/offline"
          className="inline-flex items-center gap-0.5 font-medium underline underline-offset-4 opacity-85 hover:opacity-100"
        >
          离线/客户端
        </a>
        <a
          href="https://status.lilyco42.top/"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 font-medium underline underline-offset-4 opacity-85 hover:opacity-100"
        >
          状态页
          <ArrowUpRight size={11} />
        </a>
        {!isCrit && (
          <button
            type="button"
            aria-label="收起提醒"
            onClick={() => {
              setDismissed(true);
              try {
                sessionStorage.setItem(DISMISS_KEY, "1");
              } catch {
                // ignore
              }
            }}
            className="rounded p-0.5 opacity-60 hover:opacity-100"
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
