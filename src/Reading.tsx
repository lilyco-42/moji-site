import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { Reader } from "./Reader";
import rules from "../shared/reading.json";
type Task = keyof typeof rules.labels;
type Quota = {
  day: string;
  member: boolean;
  memberUntil: number;
  used: number;
  total: number;
  remaining: number;
  tasks: Task[];
};
const button =
  "min-h-11 rounded-full border border-white/20 px-4 text-sm text-ink-100 disabled:opacity-60";
async function request<T>(url: string, options: RequestInit = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    ...options,
    headers: { "X-Moji-Reader": "1", "Content-Type": "application/json" },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error || rules.ui.retry);
  return body as T;
}
function useQuota(endpoint: string) {
  const [quota, setQuota] = useState<Quota | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  async function update(url: string, data?: { active?: boolean }) {
    const version = ++serial.current;
    setBusy(true);
    setError("");
    try {
      const result = await request<Quota>(
        url,
        data ? { method: "POST", body: JSON.stringify(data) } : {},
      );
      if (version === serial.current) setQuota(result);
    } catch (e) {
      if (version === serial.current)
        setError(e instanceof Error ? e.message : rules.ui.retry);
    } finally {
      if (version === serial.current) setBusy(false);
    }
  }
  useEffect(() => {
    void update(endpoint);
    return () => {
      serial.current++;
    };
  }, [endpoint]);
  return { quota, busy, error, update };
}

export function Daily() {
  const path = "/api/reading/status";
  const { quota, busy, error, update } = useQuota(path);
  return (
    <section
      className="my-5 rounded-2xl border border-white/15 bg-ink-850 p-4 text-sm text-ink-300"
      aria-label={rules.ui.title}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-ink-100">
          {rules.ui.title}
          {quota?.member ? " · 会员" : ""}
        </h2>
        <span role="status">
          {quota
            ? "剩余 " + quota.remaining + " / " + quota.total + " 部"
            : busy
              ? "查询中…"
              : ""}
        </span>
      </div>
      {quota && (
        <>
          <progress
            aria-label="已用阅读额度"
            className="my-3 w-full accent-white"
            max={quota.total}
            value={Math.min(quota.used, quota.total)}
          />
          <p>{rules.ui.reset}</p>
          <p className="mt-2">
            普通账号每天 {rules.free} 部，会员 {rules.member} 部。
            {quota.member
              ? "有效期至 " +
                new Date(quota.memberUntil).toLocaleDateString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                })
              : ""}
          </p>
          <div className="my-3 flex flex-wrap gap-2">
            <button
              className={button}
              disabled={busy || quota.tasks.includes("checkin")}
              onClick={() => void update("/api/reading/checkin", {})}
            >
              {quota.tasks.includes("checkin")
                ? "已签到"
                : "签到 +" + rules.reward}
            </button>
            {(["recommend", "review", "rating"] as const).map((task) => (
              <span
                key={task}
                className="inline-flex min-h-11 items-center px-1"
              >
                {rules.labels[task]}{" "}
                {quota.tasks.includes(task) ? "已完成" : "+" + rules.reward}
              </span>
            ))}
          </div>
          <p>
            在作品详情页发布至少 {rules.minimum}{" "}
            字的推荐、读后感或评分帖。每项每天奖励一次。
          </p>
        </>
      )}
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            className={button}
            disabled={busy}
            onClick={() => void update(path)}
          >
            重试
          </button>
        </div>
      )}
    </section>
  );
}
export function Membership({ id }: { id: string }) {
  const path = "/api/admin/users/" + encodeURIComponent(id) + "/membership";
  const { quota, busy, error, update } = useQuota(path);
  const label = quota?.member
    ? "取消会员"
    : "开通 " + rules.membershipDays + " 天会员";
  return (
    <div className="my-3 flex flex-wrap items-center gap-3 text-sm">
      {quota && (
        <>
          <span role="status">
            {quota.member
              ? "会员到期 " +
                new Date(quota.memberUntil).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                })
              : "普通账号"}
          </span>
          <button
            className={button}
            disabled={busy}
            onClick={() => {
              if (confirm(label + "？"))
                void update(path, { active: !quota.member });
            }}
          >
            {label}
          </button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
export function LocalReader(props: ComponentProps<typeof Reader>) {
  const { series, chapterId } = props;
  const chapter =
    series.chapters.find((c) => c.id === chapterId) ?? series.chapters[0];
  const [access, setAccess] = useState<{key:string; pages:string[];quark?:string} | null>(null);
  const key=JSON.stringify([series.id,chapter?.id]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!chapter) return;
    let live = true;
    setError("");
    const params = new URLSearchParams({
      work: series.id,
      chapter: chapter.id,
    });
    request<{ pages: string[]; quark?:string }>("/api/reading/local?" + params, {
      method: "POST",
    })
      .then((data) => {
        if (live) setAccess({key,pages:data.pages,quark:data.quark});
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [series.id, chapter, retry]);
  if (!chapter || error)
    return (
      <div className="mx-auto max-w-lg space-y-4 px-4 py-20 text-center">
        <p role="alert">{error || "暂无章节"}</p>
        <button className={button} onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>{" "}
        <a className="inline-block min-h-11 p-3 underline" href="#/account">
          查看额度与签到
        </a>{" "}
        <button className={button} onClick={props.onBack}>
          返回作品
        </button>
      </div>
    );
  if (access?.key !== key)
    return (
      <p role="status" className="py-20 text-center">
        正在打开章节…
      </p>
    );
  const chapters = series.chapters.map((c) =>
    c === chapter ? { ...c, pages:access.pages, quark:access.quark } : c,
  );
  return <Reader {...props} series={{ ...series, chapters }} />;
}
