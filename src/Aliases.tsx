import { useEffect, useState } from "react";
import { AtSign, Check, Loader2, Plus, Trash2 } from "lucide-react";

type Alias = { name: string; address: string; label: string; created_at: number };

const stamp = (seconds: number): string => {
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
};

export function AliasesView() {
  const [items, setItems] = useState<Alias[] | null>(null);
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = () => {
    fetch("/api/aliases")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((data: { items?: Alias[] }) => setItems(data.items ?? []))
      .catch(() => {
        setItems([]);
        setError("别名接口暂不可用。");
      });
  };

  useEffect(load, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const response = await fetch("/api/alias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim().toLowerCase(), label: label.trim() }),
      });
      const data = (await response.json()) as { error?: string; item?: Alias };
      if (!response.ok) throw new Error(data.error ?? String(response.status));
      setDone(data.item ? data.item.address : "已创建");
      setName("");
      setLabel("");
      load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (alias: string) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/alias/" + encodeURIComponent(alias), { method: "DELETE" });
      if (!response.ok) throw new Error(String(response.status));
      load();
    } catch {
      setError("删除失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pb-16 pt-8">
      <h1 className="flex items-center gap-2 text-[22px] font-semibold tracking-tight text-ink-100">
        <AtSign size={19} /> 邮箱别名
      </h1>
      <p className="mt-1 text-sm leading-relaxed text-ink-400">
        lilyco42.top 的邮件路由由 Cloudflare Email Routing 承接，catch-all 已指向 moji-mail Worker：任何别名都能
        收信，落 R2 后可在 <a className="underline decoration-white/20 underline-offset-2 hover:text-ink-200" href="#/inbox">收件箱</a> 读到。
        这里登记的别名只是给人看的清单，落到任意别名都会被接收。
      </p>

      <div className="mt-6 rounded-xl border border-white/10 bg-ink-750 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-1 items-center gap-1.5 rounded-lg border border-white/10 bg-ink-800 px-2.5 py-1.5">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="wish"
              className="w-28 bg-transparent text-[13px] text-ink-100 outline-none placeholder:text-ink-500"
            />
            <span className="text-[13px] text-ink-400">@lilyco42.top</span>
          </div>
          <input
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="用途备注（可选）"
            className="flex-1 rounded-lg border border-white/10 bg-ink-800 px-2.5 py-1.5 text-[13px] text-ink-100 outline-none placeholder:text-ink-500"
          />
          <button
            type="button"
            disabled={busy || name.trim().length < 2}
            onClick={submit}
            className="flex items-center gap-1.5 rounded-lg bg-ink-100 px-3 py-1.5 text-[13px] font-medium text-ink-900 transition disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="animate-spin" size={14} /> : <Plus size={14} />} 登记
          </button>
        </div>
        {done && (
          <div className="mt-2 flex items-center gap-1.5 text-[12px] text-[#8fd3a8]">
            <Check size={13} /> 已登记 {done}，现在往这个地址发信就会进收件箱。
          </div>
        )}
        {error && <div className="mt-2 text-[12px] text-[#f2a4a4]">{error}</div>}
      </div>

      {items === null ? (
        <div className="mt-8 flex items-center gap-2 text-[13px] text-ink-400">
          <Loader2 className="animate-spin" size={15} /> 正在读取…
        </div>
      ) : items.length === 0 ? (
        <div className="mt-8 text-[13px] text-ink-400">还没有登记任何别名。</div>
      ) : (
        <div className="mt-6 space-y-0.5">
          {items.map((item) => (
            <div key={item.name} className="row flex items-center gap-3 rounded-lg px-2 py-2.5">
              <AtSign size={15} className="shrink-0 text-ink-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink-100">{item.address}</span>
                <span className="mt-0.5 block truncate text-[11px] text-ink-400">
                  {item.label || "无备注"} · {stamp(item.created_at)}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => remove(item.name)}
                className="rounded-md p-1.5 text-ink-400 transition hover:bg-white/5 hover:text-[#f2a4a4] disabled:opacity-40"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}