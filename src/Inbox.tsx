import { useEffect, useState } from "react";
import { ArrowLeft, Inbox as InboxIcon, Loader2, Mail } from "lucide-react";

type MailSummary = {
  key: string;
  from: string;
  to: string;
  subject: string;
  received_at: number;
  size: number;
  preview: string;
};

type MailDetail = MailSummary & { text: string; raw: string; truncated: boolean };

const stamp = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
};

const bytes = (size: number): string => (size < 1024 ? size + " B" : (size / 1024).toFixed(1) + " KB");

export function InboxView() {
  const [items, setItems] = useState<MailSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<MailDetail | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/inbox?limit=20")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((data: { items?: MailSummary[] }) => setItems(data.items ?? []))
      .catch(() => {
        setItems([]);
        setError("收件箱接口暂不可用。");
      });
  }, []);

  const openMail = async (key: string) => {
    setBusy(true);
    try {
      const response = await fetch("/api/inbox/" + encodeURIComponent(key));
      if (!response.ok) throw new Error(String(response.status));
      setOpen((await response.json()) as MailDetail);
    } catch {
      setError("读取这封邮件失败。");
    } finally {
      setBusy(false);
    }
  };

  if (open) {
    return (
      <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
        <button
          type="button"
          onClick={() => setOpen(null)}
          className="mb-4 flex items-center gap-1.5 text-[12px] text-ink-400 transition hover:text-ink-200"
        >
          <ArrowLeft size={14} /> 返回收件箱
        </button>
        <h1 className="text-[20px] font-semibold tracking-tight text-ink-100">{open.subject || "（无主题）"}</h1>
        <div className="mt-1.5 text-[12px] leading-relaxed text-ink-400">
          {open.from} → {open.to} · {stamp(open.received_at)} · {bytes(open.size)}
          {open.truncated && " · 原文已截断"}
        </div>
        <pre className="mt-5 whitespace-pre-wrap break-words rounded-xl border border-white/10 bg-ink-750 px-3.5 py-3 text-[13px] leading-relaxed text-ink-200">
          {open.text || "（这封邮件没有可显示的纯文本正文）"}
        </pre>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
      <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-ink-100">
        <InboxIcon size={19} /> 收件箱
      </h1>
      <p className="mt-1 text-sm text-ink-400">
        发到 inbox@lilyco42.top 的邮件由 moji-mail Worker 落到 R2，这里直接读出，用来验证 Cloudflare 邮件路由链路。
      </p>

      {error && <div className="mt-4 text-[12px] text-[#f2a4a4]">{error}</div>}

      {items === null ? (
        <div className="mt-8 flex items-center gap-2 text-[13px] text-ink-400">
          <Loader2 className="animate-spin" size={15} /> 正在读取…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-8 text-[13px] text-ink-400">还没有收到邮件。往 inbox@lilyco42.top 发一封试试。</div>
      ) : (
        <div className="mt-6 space-y-0.5">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={busy}
              onClick={() => openMail(item.key)}
              className="row flex w-full items-start gap-3 rounded-lg px-2 py-2.5 text-left"
            >
              <Mail size={15} className="mt-0.5 shrink-0 text-ink-400" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="truncate text-[13px] text-ink-100">{item.subject || "（无主题）"}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-ink-400">{stamp(item.received_at)}</span>
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-ink-400">
                  {item.from} · {bytes(item.size)}
                  {item.preview ? " · " + item.preview.replace(/\s+/g, " ").slice(0, 60) : ""}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
