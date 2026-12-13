import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CloudDownload,
  Copy,
  Download,
  HardDrive,
  Laptop,
} from "lucide-react";
import { loadReadingHistory, type ReadingHistoryEntry } from "./reading-history";

type OfflineMirrorItem = {
  id: string;
  title: string;
  license: string;
  pages: number;
  format: string;
  quarkUrl: string;
  readerHref?: string;
};

type OfflineMirrorsConfig = {
  updatedAt?: string;
  client: {
    name: string;
    releasesUrl: string;
    repoUrl: string;
    note: string;
  };
  quark: {
    note: string;
    items: OfflineMirrorItem[];
  };
};

const DEFAULT_MIRRORS: OfflineMirrorsConfig = {
  client: {
    name: "墨页 Moji 独立客户端",
    releasesUrl: "https://github.com/lilyco-42/moji/releases",
    repoUrl: "https://github.com/lilyco-42/moji",
    note: "支持导入本地 CBZ / 离线书架 / 跨端同步，不消耗云端 Workers 配额。",
  },
  quark: {
    note: "公有领域与 CC 授权作品已打包为 CBZ 合集；下载后导入墨页客户端即可离线阅读。",
    items: [],
  },
};

export function OfflineRescue({
  compact = false,
  onBack,
  onOpenSeries,
}: {
  compact?: boolean;
  onBack?: () => void;
  onOpenSeries?: (workId: string) => void;
}) {
  const [history] = useState<ReadingHistoryEntry[]>(() => loadReadingHistory());
  const [mirrors, setMirrors] = useState<OfflineMirrorsConfig>(DEFAULT_MIRRORS);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    // Static CDN JSON excluded from Workers in _routes.json (0 Worker invocations)
    void fetch("/offline-mirrors.json", { credentials: "omit", cache: "no-cache" })
      .then((r) => (r.ok ? (r.json() as Promise<OfflineMirrorsConfig>) : null))
      .then((data) => {
        if (live && data?.client) setMirrors(data);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const exportHistory = () => {
    const text = history
      .map((item) => {
        const chapter = item.chapterTitle ? ` · ${item.chapterTitle}` : "";
        const progress = item.totalPages ? `第 ${item.page + 1}/${item.totalPages} 页` : `第 ${item.page + 1} 页`;
        return `${item.title}${chapter}（${progress}）`;
      })
      .join("\n");
    if (!text) return;
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className={compact ? "mt-5 space-y-4 px-4" : "rise mx-auto w-full min-w-0 max-w-3xl px-4 pb-16 pt-6 space-y-5"}>
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-ink-300 hover:bg-white/10"
                aria-label="返回"
              >
                <ArrowLeft size={15} />
              </button>
            )}
            <div>
              <h1 className="text-lg font-bold text-ink-100">离线缓存 · 独立客户端 · 夸克下载</h1>
              <p className="text-xs text-ink-400">
                本页纯本地与静态加载，即使云端今日免费额度用尽也能查看记录与离线下载。
              </p>
            </div>
          </div>
          <a
            href="https://status.lilyco42.top/"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-ink-200 no-underline hover:bg-white/10"
          >
            服务状态 <ArrowUpRight size={12} />
          </a>
        </div>
      )}

      {/* 1. Standalone Moji Client */}
      <section className="rounded-2xl border border-white/10 bg-ink-850/80 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Laptop size={18} className="mt-0.5 shrink-0 text-[#E6C875]" />
            <div>
              <div className="text-sm font-semibold text-ink-100">{mirrors.client.name}</div>
              <p className="mt-0.5 text-xs text-ink-400">{mirrors.client.note}</p>
            </div>
          </div>
          <a
            href={mirrors.client.releasesUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#E6C875] px-3.5 text-xs font-bold text-[#141417] no-underline transition hover:brightness-105"
          >
            <Download size={13} />
            下载客户端
            <ArrowUpRight size={12} />
          </a>
        </div>
      </section>

      {/* 2. Quark Offline CBZ Archives */}
      <section className="rounded-2xl border border-white/10 bg-ink-850/80 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink-100">
          <CloudDownload size={16} className="text-[#E6C875]" />
          夸克网盘离线 CBZ 合集
        </div>
        <p className="mt-1 text-xs text-ink-400">{mirrors.quark.note}</p>
        <div className="mt-3 space-y-2">
          {mirrors.quark.items.length > 0 ? (
            mirrors.quark.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink-100">{item.title}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-ink-400">
                    {item.format} · {item.pages} 页 · {item.license}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.quarkUrl ? (
                    <a
                      href={item.quarkUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#E6C875] px-3 font-bold text-[#141417] no-underline"
                    >
                      夸克转存 <ArrowUpRight size={12} />
                    </a>
                  ) : (
                    <span className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-ink-400">
                      可在作品页直接打包 CBZ
                    </span>
                  )}
                  {onOpenSeries && (
                    <button
                      type="button"
                      onClick={() => onOpenSeries(item.id)}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-white/15 px-2.5 text-ink-200 hover:bg-white/10"
                    >
                      <BookOpen size={12} /> 打开
                    </button>
                  )}
                </div>
              </div>
            ))
          ) : (
            <div className="rounded-xl border border-white/10 bg-black/20 px-3 py-2.5 text-xs text-ink-400">
              暂未收录夸克公开分享链，可在阅读器中直接点击「保存 CBZ」本地打包。
            </div>
          )}
        </div>
      </section>

      {/* 3. Local Cached Reading History (0 API calls) */}
      <section className="rounded-2xl border border-white/10 bg-ink-850/80 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink-100">
            <HardDrive size={16} className="text-emerald-300" />
            本地缓存的阅读记录（{history.length} 部）
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={exportHistory}
              className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-white/15 px-2.5 text-xs text-ink-200 hover:bg-white/10"
            >
              <Copy size={12} />
              {copied ? "已复制书单" : "复制书单"}
            </button>
          )}
        </div>
        {history.length > 0 ? (
          <div className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {history.slice(0, 30).map((item) => (
              <div
                key={item.seriesId}
                className="flex items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-ink-100">{item.title}</div>
                  <div className="truncate text-[11px] text-ink-400">
                    {item.chapterTitle ? `${item.chapterTitle} · ` : ""}
                    {item.totalPages ? `第 ${item.page + 1}/${item.totalPages} 页` : `第 ${item.page + 1} 页`}
                  </div>
                </div>
                {onOpenSeries && (
                  <button
                    type="button"
                    onClick={() => onOpenSeries(item.seriesId)}
                    className="shrink-0 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-ink-300 hover:bg-white/10 hover:text-ink-100"
                  >
                    继续
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-ink-400">当前浏览器暂无本地阅读缓存记录。</p>
        )}
      </section>
    </div>
  );
}
