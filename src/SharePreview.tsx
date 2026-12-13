import { useEffect, useState } from "react";
import { ArrowLeft, BookOpen, Crown, Lock, Sparkles } from "lucide-react";

type SharePreviewData = {
  token: string;
  workId: string;
  title: string;
  cover: string;
  inviterName: string;
  expiresAt: number;
  chapter1: {
    id: string;
    title: string;
    pages: string[];
  } | null;
};

export function SharePreview({
  token,
  onHome,
  onOpenSeries,
}: {
  token: string;
  onHome: () => void;
  onOpenSeries: (workId: string) => void;
}) {
  const [data, setData] = useState<SharePreviewData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    void fetch("/api/membership/share/" + encodeURIComponent(token), { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          preview?: SharePreviewData;
          error?: string;
        } | null;
        if (!res.ok || !json?.ok || !json.preview) {
          throw new Error(json?.error || "推荐试读链接已失效或不存在");
        }
        if (alive) setData(json.preview);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : "加载失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20 text-center text-sm text-ink-400" role="status">
        正在打开好友推荐的免注册试读章节…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="mx-auto max-w-md space-y-4 px-4 py-20 text-center">
        <p className="text-sm text-rose-300" role="alert">
          {error || "推荐链接已失效"}
        </p>
        <button
          type="button"
          onClick={onHome}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-white/20 px-4 text-sm text-ink-100"
        >
          <ArrowLeft size={15} />
          返回墨页首页
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-3 pb-20 pt-4 sm:px-4">
      {/* Top Inviter Banner */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D4AF37]/35 bg-gradient-to-r from-[#191610] via-[#12110e] to-[#1a1711] p-4">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#E6C875]">
            <Crown size={13} />
            由墨页会员 @{data.inviterName} 推荐 · 免注册试读第 1 章
          </div>
          <h1 className="mt-1 truncate text-lg font-bold text-ink-100">{data.title}</h1>
          {data.chapter1 && (
            <p className="mt-0.5 text-xs text-ink-400">
              {data.chapter1.title} · 共 {data.chapter1.pages.length} 页
            </p>
          )}
        </div>
        <a
          href="#/account"
          className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#E6C875] px-4 text-xs font-bold text-[#141417] no-underline transition hover:brightness-105"
        >
          <Sparkles size={14} />
          免费注册追更全本
        </a>
      </div>

      {/* Chapter 1 Pages */}
      {data.chapter1 && data.chapter1.pages.length > 0 ? (
        <div className="space-y-1.5">
          {data.chapter1.pages.map((src, idx) => (
            <img
              key={src}
              src={src}
              alt={`${data.title} 第 ${idx + 1} 页`}
              loading={idx < 3 ? "eager" : "lazy"}
              decoding="async"
              className="mx-auto block w-full rounded-lg bg-ink-850"
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-white/10 bg-ink-850/70 p-8 text-center">
          <BookOpen size={28} className="mx-auto text-[#E6C875]" />
          <h2 className="mt-3 text-base font-semibold text-ink-100">{data.title}</h2>
          <p className="mt-2 text-xs text-ink-400">
            这部作品为在线外部连载源，登录墨页账号后即可立即免费试读第 1 章并解锁每日 10 部阅读额度。
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <a
              href="#/account"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#E6C875] px-4 text-xs font-bold text-[#141417] no-underline"
            >
              立即登录 / 注册阅读
            </a>
            <button
              type="button"
              onClick={() => onOpenSeries(data.workId)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-white/15 px-4 text-xs text-ink-200"
            >
              查看作品详情
            </button>
          </div>
        </div>
      )}

      {/* End of Chapter 1 Conversion Card */}
      <div className="mt-8 rounded-2xl border border-[#D4AF37]/35 bg-ink-850 p-6 text-center">
        <Lock size={22} className="mx-auto text-[#E6C875]" />
        <h3 className="mt-2 text-base font-bold text-ink-100">第 1 章免注册试读结束</h3>
        <p className="mt-1 text-xs text-ink-400">
          免费注册或用 Lilyco 统一账号登录墨页，即可继续阅读第 2 章及全站十万册漫画（普通账号每日免费 10 部）。
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <a
            href="#/account"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E6C875] via-[#D4AF37] to-[#C8A24B] px-5 text-xs font-bold text-[#141417] no-underline"
          >
            登录 / 注册继续阅读
          </a>
          <a
            href="#/membership"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-white/15 px-4 text-xs font-semibold text-ink-200 no-underline hover:bg-white/10"
          >
            了解 Go / Plus / Pro 会员
          </a>
        </div>
      </div>
    </div>
  );
}
