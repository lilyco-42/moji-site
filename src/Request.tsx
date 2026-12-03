import { useEffect, useRef, useState } from "react";
import "altcha";
import "altcha/altcha.css";
import { Check, Loader2, Send } from "lucide-react";

type Widget = HTMLElement & {
  verify: () => Promise<{ payload: string } | null>;
  reset: (state?: string, error?: string | null) => void;
  setState: (state: string, error?: string | null) => void;
};

type Wish = { title: string; note: string; created_at: number };

export function RequestView() {
  const widget = useRef<Widget | null>(null);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wishes, setWishes] = useState<Wish[]>([]);

  useEffect(() => {
    fetch("/api/requests")
      .then((response) => (response.ok ? response.json() : { items: [] }))
      .then((data: { items?: Wish[] }) => setWishes(data.items ?? []))
      .catch(() => undefined);
  }, [done]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const payload = await widget.current?.verify();
      if (!payload?.payload) {
        setError("人机校验还没完成，请稍等一秒再提交。");
        return;
      }
      const response = await fetch("/api/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, note, altcha: payload.payload }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "提交失败，请稍后再试。");
        widget.current?.reset();
        return;
      }
      setDone(true);
      setTitle("");
      setNote("");
      widget.current?.reset();
    } catch {
      setError("网络异常，请稍后再试。");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
      <h1 className="text-[22px] font-semibold tracking-tight text-ink-100">许愿求书</h1>
      <p className="mt-1 text-sm text-ink-400">
        想读的作品没在这里？写下标题，我们会优先采集合法的开放许可版本。提交带工作量证明校验，无需账号。
      </p>

      <form className="mt-6 space-y-3" onSubmit={submit}>
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="作品标题，例如 少女终末旅行"
          maxLength={120}
          className="w-full rounded-xl border border-white/10 bg-ink-750 px-3.5 py-2.5 text-[14px] text-ink-100 outline-none placeholder:text-ink-400 focus:border-ink-600"
        />
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="补充说明（可选）：作者、卷数、你找到的开放许可来源"
          rows={3}
          maxLength={500}
          className="w-full resize-none rounded-xl border border-white/10 bg-ink-750 px-3.5 py-2.5 text-[14px] leading-relaxed text-ink-100 outline-none placeholder:text-ink-400 focus:border-ink-600"
        />

        <div className="altcha-wrap">
          <altcha-widget
            ref={(node: HTMLElement | null) => {
              widget.current = node as Widget | null;
            }}
            challenge="/api/challenge"
            auto="onload"
            language="zh-cn"
            display="invisible"
          />
        </div>

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={busy || title.trim().length < 2}
            className="flex items-center gap-2 rounded-full bg-ink-100 px-4 py-2 text-[13px] font-medium text-ink-950 transition hover:bg-white disabled:bg-ink-600 disabled:text-ink-400"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            提交许愿
          </button>
          <span className="text-[11px] text-ink-400">由 ALTCHA 开源工作量证明保护 · MIT</span>
        </div>

        {error && <div className="text-[12px] text-[#f2a4a4]">{error}</div>}
        {done && (
          <div className="flex items-center gap-2 text-[12px] text-[#7fd4a3]">
            <Check size={14} /> 已收到，谢谢！
          </div>
        )}
      </form>

      <section className="mt-10">
        <h2 className="mb-3 text-[13px] font-medium text-ink-300">最近的许愿</h2>
        <div className="space-y-0.5">
          {wishes.length === 0 && <div className="px-1 text-[12px] text-ink-400">还没有人许愿，你可以是第一个。</div>}
          {wishes.map((wish, index) => (
            <div key={`${wish.title}-${index}`} className="row rounded-lg px-2 py-2">
              <div className="truncate text-[13px] text-ink-100">{wish.title}</div>
              {wish.note && <div className="truncate text-[11px] text-ink-400">{wish.note}</div>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
