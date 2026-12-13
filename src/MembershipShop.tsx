import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Code2,
  Copy,
  Crown,
  KeyRound,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";

type TierSpec = {
  id: "free" | "go" | "plus" | "pro";
  name: string;
  badge: string;
  priceCny: number;
  dailyWorks: number;
  dailyShares: number;
  dailyApiCalls: number;
  description: string;
};

type PlansResponse = {
  ok: boolean;
  shopUrl: string;
  accountUrl?: string;
  pointsPerCny?: number;
  membershipDays: number;
  tiers: TierSpec[];
  developerApi: {
    baseUrl: string;
    openapiUrl: string;
    authHeader: string;
  };
};

type DevKeyStatus = {
  ok: boolean;
  tier: string;
  apiUsed: number;
  apiLimit: number;
  apiRemaining: number;
  key: { prefix: string; createdAt: number } | null;
};

type UnifiedEntitlement = {
  productCode: "moji" | "cutout" | "proxy";
  tier: string;
  active: boolean;
  expiresAt: number;
};

type UnifiedLedgerItem = {
  id: string;
  kind: string;
  paidDelta: number;
  bonusDelta: number;
  balanceAfter: number;
  note: string;
  createdAt: number;
};

type UnifiedWalletResponse = {
  storage: "supabase" | "r2_pending_migration";
  paidBalance: number;
  bonusBalance: number;
  balance: number;
  entitlements: Record<"moji" | "cutout" | "proxy", UnifiedEntitlement>;
  orders: { id: string; productCode: string; skuCode: string; tier: string; pointsSpent: number; createdAt: number }[];
  ledger: UnifiedLedgerItem[];
  payments?: { afdianConfigured: boolean };
};

type TopupPack = { id: string; cny: number; points: number; label: string; badge: string };

type TopupIntentState = {
  intentId: string;
  remark: string;
  cny: number;
  points: number;
  checkoutUrl: string;
  afdianConfigured: boolean;
};

const TIER_STYLES: Record<TierSpec["id"], { shell: string; badge: string; accent: string }> = {
  free: {
    shell: "border-white/10 bg-ink-850/70",
    badge: "border-white/15 bg-white/5 text-ink-300",
    accent: "text-ink-200",
  },
  go: {
    shell: "border-slate-300/25 bg-gradient-to-br from-[#1d2028] via-[#15171e] to-[#111319]",
    badge: "border-slate-300/30 bg-slate-300/10 text-slate-200",
    accent: "text-slate-100",
  },
  plus: {
    shell: "border-[#D4AF37]/35 bg-gradient-to-br from-[#1b1812] via-[#12110e] to-[#1d1911]",
    badge: "border-[#D4AF37]/40 bg-[#D4AF37]/15 text-[#E6C875]",
    accent: "text-[#E6C875]",
  },
  pro: {
    shell:
      "border-[#E6C875]/55 bg-gradient-to-br from-[#141417] via-[#0B0B0D] to-[#1f1b12] shadow-[0_18px_40px_-18px_rgba(212,175,55,0.45)]",
    badge: "border-[#E6C875]/50 bg-[#D4AF37]/20 text-[#F3E5C3]",
    accent: "text-[#F3E5C3]",
  },
};

export function MembershipShop({ signedIn }: { signedIn: boolean }) {
  const [plans, setPlans] = useState<PlansResponse | null>(null);
  const [devStatus, setDevStatus] = useState<DevKeyStatus | null>(null);
  const [walletInfo, setWalletInfo] = useState<UnifiedWalletResponse | null>(null);
  const [topupPacks, setTopupPacks] = useState<TopupPack[]>([]);
  const [topupIntent, setTopupIntent] = useState<TopupIntentState | null>(null);
  const [topupBusy, setTopupBusy] = useState(false);
  const [legacyToken, setLegacyToken] = useState("");
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [redeemingTier, setRedeemingTier] = useState<string | null>(null);
  const [newPlainKey, setNewPlainKey] = useState("");
  const [fulfillStatus, setFulfillStatus] = useState<{ busy?: boolean; notice?: string; error?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);

  const loadDevKeys = async () => {
    if (!signedIn) return;
    try {
      const [keyRes, walletRes] = await Promise.all([
        fetch("/api/membership/dev-keys", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/wallet/me", { credentials: "same-origin", cache: "no-store" }),
      ]);
      if (keyRes.ok) {
        setDevStatus((await keyRes.json()) as DevKeyStatus);
      }
      if (walletRes.ok) {
        setWalletInfo((await walletRes.json()) as UnifiedWalletResponse);
      }
    } catch {
      // ignore
    }
  };

  const handleServerlessRedeem = async (tier: TierSpec) => {
    if (!signedIn) {
      window.location.hash = "#/account";
      return;
    }
    const cost = Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10));
    if (!confirm(`使用 ${cost} 统一积分立即开通墨页 ${tier.name} 会员（${plans?.membershipDays ?? 30} 天，权益仅限墨页，与代理套餐独立）？`)) {
      return;
    }
    setRedeemingTier(tier.id);
    setFulfillStatus({});
    try {
      const res = await fetch("/api/wallet/redeem", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productCode: "moji",
          skuCode: `moji_${tier.id}`,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        orderId?: string;
        balance?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "积分兑换失败");
      }
      setFulfillStatus({
        notice: `开通成功（订单 ${data.orderId ?? ""}）！已生效墨页 ${tier.name} 档位，统一钱包剩余 ${data.balance ?? 0} 积分。`,
      });
      await loadDevKeys();
    } catch (e) {
      setFulfillStatus({ error: e instanceof Error ? e.message : "兑换失败" });
    } finally {
      setRedeemingTier(null);
    }
  };

  const handleCreateAfdianTopup = async (packId: string) => {
    if (!signedIn) {
      window.location.hash = "#/account";
      return;
    }
    setTopupBusy(true);
    setFulfillStatus({});
    try {
      const res = await fetch("/api/wallet/topup/afdian", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packId }),
      });
      const data = (await res.json().catch(() => null)) as (TopupIntentState & { ok?: boolean; error?: string }) | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error || "创建充值订单失败");
      setTopupIntent(data);
    } catch (e) {
      setFulfillStatus({ error: e instanceof Error ? e.message : "创建充值订单失败" });
    } finally {
      setTopupBusy(false);
    }
  };

  const handleMigrateLegacy = async () => {
    if (!legacyToken.trim()) return;
    setMigratingLegacy(true);
    setFulfillStatus({});
    try {
      const res = await fetch("/api/wallet/migrate-legacy", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ legacyToken: legacyToken.trim() }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        duplicated?: boolean;
        migratedPaid?: number;
        migratedBonus?: number;
        balance?: number;
        storage?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error || "迁移失败");
      setLegacyToken("");
      setFulfillStatus({
        notice: data.duplicated
          ? `该 lilyco42.top 历史钱包已迁移过，当前统一余额：${data.balance ?? 0} 积分。`
          : `迁移成功！已从 lilyco42.top 同步 +${(data.migratedPaid ?? 0) + (data.migratedBonus ?? 0)} 积分，当前统一余额：${data.balance ?? 0} 积分。`,
      });
      await loadDevKeys();
    } catch (e) {
      setFulfillStatus({ error: e instanceof Error ? e.message : "迁移失败" });
    } finally {
      setMigratingLegacy(false);
    }
  };

  const handleCheckAfdianTopup = async () => {
    if (!topupIntent) return;
    setTopupBusy(true);
    setFulfillStatus({});
    try {
      const res = await fetch("/api/wallet/topup/afdian/check", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intentId: topupIntent.intentId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        status?: string;
        pointsCredited?: number;
        balance?: number;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error || "查询失败");
      if (data.status === "paid") {
        setFulfillStatus({
          notice: `爱发电充值已到账 +${data.pointsCredited ?? 0} 积分！当前统一余额：${data.balance ?? 0} 积分。`,
        });
        setTopupIntent(null);
        await loadDevKeys();
      } else {
        setFulfillStatus({ notice: data.message || "尚未查询到已支付订单，请完成支付后稍候重试。" });
      }
    } catch (e) {
      setFulfillStatus({ error: e instanceof Error ? e.message : "核验失败" });
    } finally {
      setTopupBusy(false);
    }
  };

  useEffect(() => {
    void fetch("/api/membership/plans", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PlansResponse>) : null))
      .then((d) => {
        if (d?.ok) setPlans(d);
      })
      .catch(() => {});
    void fetch("/api/wallet/catalog", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ topupPacks?: TopupPack[] }>) : null))
      .then((d) => {
        if (Array.isArray(d?.topupPacks)) setTopupPacks(d.topupPacks);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadDevKeys();
  }, [signedIn]);

  const fulfillReceipt = async (raw: string) => {
    const receipt = raw.trim();
    if (!receipt) return;
    setFulfillStatus({ busy: true });
    try {
      const res = await fetch("/api/membership/fulfill", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receipt }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        tier?: string;
        alreadyFulfilled?: boolean;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "凭证核销失败");
      }
      setFulfillStatus({
        notice: data.alreadyFulfilled
          ? `该订单凭证已核销，当前档位：${(data.tier ?? "").toUpperCase()}。`
          : `会员凭证核销成功！已为你开通 ${(data.tier ?? "").toUpperCase()} 档位（30 天）。`,
      });
      await loadDevKeys();
    } catch (e) {
      setFulfillStatus({ error: e instanceof Error ? e.message : "核销失败" });
    }
  };

  // Auto-fulfill when redirected back from lilyco42.top/#/shop with ?receipt=...
  useEffect(() => {
    if (!signedIn) return;
    const hash = window.location.hash || "";
    const qIdx = hash.indexOf("?");
    if (qIdx < 0) return;
    const params = new URLSearchParams(hash.slice(qIdx + 1));
    const receipt = params.get("receipt");
    if (!receipt) return;
    window.history.replaceState(null, "", "#/membership");
    void fulfillReceipt(receipt);
  }, [signedIn]);

  const handleGenerateKey = async () => {
    setBusy(true);
    setError("");
    setNewPlainKey("");
    try {
      const res = await fetch("/api/membership/dev-keys", {
        method: "POST",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        apiKey?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.apiKey) {
        throw new Error(data?.error || "生成 API 密钥失败");
      }
      setNewPlainKey(data.apiKey);
      await loadDevKeys();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeKey = async () => {
    if (!confirm("确定吊销当前开发者 API 密钥？吊销后现有脚本将立即失效。")) return;
    setBusy(true);
    setError("");
    setNewPlainKey("");
    try {
      const res = await fetch("/api/membership/dev-keys", {
        method: "DELETE",
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error("吊销失败");
      await loadDevKeys();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const baseUrl = plans?.developerApi.baseUrl ?? "https://moji.lilyco42.top/api/v1/manga";
  const sampleCurl = `curl -H "Authorization: Bearer ${newPlainKey || "moji_live_YOUR_API_KEY"}" \\\n  "${baseUrl}/search?q=one+piece&limit=10"`;

  return (
    <div className="rise mx-auto w-full min-w-0 max-w-4xl px-4 pb-16 pt-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#D4AF37]/35 bg-[#D4AF37]/15 px-3 py-0.5 text-[11px] font-semibold tracking-wider text-[#E6C875]">
            <Crown size={13} />
            L42 · 墨页会员与开放 API
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-ink-100">
            Go · Plus · Pro 会员体系
          </h1>
          <p className="mt-1 text-sm text-ink-400">
            <strong className="text-ink-200">统一积分钱包 · 产品权益独立</strong>：只看漫画无需购买代理套餐，用 Lilyco 统一积分即可按需开通墨页阅读额度、好友免登试读链与开发者 API。
          </p>
        </div>
        <button
          type="button"
          onClick={() => document.getElementById("unified-topup")?.scrollIntoView({ behavior: "smooth" })}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E6C875] via-[#D4AF37] to-[#C8A24B] px-4 text-sm font-bold text-[#141417] shadow-md transition hover:brightness-105"
        >
          充值统一积分
          <ArrowUpRight size={15} />
        </button>
      </div>

      {fulfillStatus.notice && (
        <div
          role="status"
          className="mt-4 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-4 py-3 text-xs font-medium text-emerald-300"
        >
          {fulfillStatus.notice}
        </div>
      )}
      {fulfillStatus.error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-rose-400/35 bg-rose-500/10 px-4 py-3 text-xs font-medium text-rose-300"
        >
          {fulfillStatus.error}
        </div>
      )}

      {signedIn && walletInfo && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D4AF37]/30 bg-[#1a1711] px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-ink-300">
              Lilyco 统一积分余额：
              <strong className="ml-1 font-mono text-base text-[#E6C875]">
                {walletInfo.balance}
              </strong>
              <span className="ml-1 text-ink-400">
                （实付 {walletInfo.paidBalance} / 赠送 {walletInfo.bonusBalance} · ¥1 = 10 积分）
              </span>
            </span>
            <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 font-mono text-[11px] text-ink-200">
              墨页：{walletInfo.entitlements.moji.tier.toUpperCase()}
            </span>
            <span className="rounded-full border border-white/10 bg-black/30 px-2.5 py-0.5 font-mono text-[10px] text-ink-400">
              {walletInfo.storage === "supabase" ? "Supabase Postgres" : "R2 兜底（待建表）"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadDevKeys()}
            className="inline-flex items-center gap-1 font-semibold text-[#E6C875] hover:underline"
          >
            <RefreshCw size={12} />
            刷新余额
          </button>
        </div>
      )}

      {/* Go / Plus / Pro Metallic Tier Cards */}
      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        {(plans?.tiers.filter((t) => t.id !== "free") ?? []).map((tier) => {
          const st = TIER_STYLES[tier.id];
          const isCurrent = devStatus?.tier === tier.id;
          return (
            <div
              key={tier.id}
              className={`relative flex flex-col justify-between overflow-hidden rounded-2xl border p-5 ${st.shell}`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold tracking-wider ${st.badge}`}
                  >
                    <Sparkles size={11} />
                    {tier.badge}
                  </span>
                  {isCurrent && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <ShieldCheck size={11} />
                      当前档位
                    </span>
                  )}
                </div>

                <div className="mt-3 flex items-baseline justify-between">
                  <h2 className={`text-xl font-bold ${st.accent}`}>{tier.name}</h2>
                  <div className="text-right font-mono">
                    <div>
                      <span className="text-2xl font-extrabold text-ink-100">
                        {Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10))}
                      </span>
                      <span className="text-xs text-[#E6C875]"> 积分</span>
                    </div>
                    <div className="text-[11px] text-ink-400">
                      约 ¥{tier.priceCny} / {plans?.membershipDays ?? 30}天
                    </div>
                  </div>
                </div>

                <p className="mt-2 text-xs leading-relaxed text-ink-300">{tier.description}</p>

                <ul className="mt-4 space-y-2 text-xs text-ink-200">
                  <li className="flex items-center gap-2">
                    <Check size={14} className="shrink-0 text-[#E6C875]" />
                    每日可阅读{" "}
                    <strong className="text-ink-100">
                      {tier.dailyWorks >= 999 ? "无限（999 部）" : `${tier.dailyWorks} 部`}
                    </strong>
                    漫画
                  </li>
                  <li className="flex items-center gap-2">
                    <Share2 size={14} className="shrink-0 text-[#E6C875]" />
                    跨平台免注册推荐链{" "}
                    <strong className="text-ink-100">{tier.dailyShares} 条/天</strong>
                    （好友免登读第 1 章）
                  </li>
                  <li className="flex items-center gap-2">
                    <Code2 size={14} className="shrink-0 text-[#E6C875]" />
                    开发者漫画 API：
                    <strong className="text-ink-100">
                      {tier.dailyApiCalls > 0 ? `${tier.dailyApiCalls.toLocaleString()} 次/天` : "不含"}
                    </strong>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                disabled={redeemingTier !== null}
                onClick={() => void handleServerlessRedeem(tier)}
                className="mt-5 flex min-h-10 w-full items-center justify-center gap-1 rounded-xl border border-[#D4AF37]/45 bg-[#E6C875] text-xs font-bold text-[#141417] transition hover:brightness-105 disabled:opacity-50"
              >
                {redeemingTier === tier.id
                  ? "兑换开通中…"
                  : isCurrent
                    ? `用 ${Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10))} 积分续费 ${tier.name}`
                    : `用 ${Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10))} 积分立即开通 ${tier.name}`}
              </button>
            </div>
          );
        })}
      </div>

      {/* Serverless Unified Points Top-Up (Afdian + Ledger) */}
      {signedIn && (
        <section id="unified-topup" className="mt-6 rounded-2xl border border-white/10 bg-ink-850/70 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-ink-100">
                统一积分钱包充值（Serverless · Supabase 账本）
              </div>
              <p className="mt-1 text-xs text-ink-400">
                充入的积分全站通用，可按需兑换墨页漫画、Cutout 或代理套餐，各产品权益互不捆绑。
              </p>
            </div>
            <span className="rounded-full border border-[#D4AF37]/30 bg-[#D4AF37]/10 px-2.5 py-0.5 font-mono text-[11px] text-[#E6C875]">
              ¥1 = 10 积分
            </span>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {(topupPacks.length > 0
              ? topupPacks
              : [
                  { id: "pack_100", cny: 10, points: 100, label: "¥10 · 100 积分", badge: "轻享" },
                  { id: "pack_200", cny: 20, points: 200, label: "¥20 · 200 积分", badge: "热门" },
                  { id: "pack_500", cny: 50, points: 500, label: "¥50 · 500 积分", badge: "开发者" },
                  { id: "pack_1000", cny: 100, points: 1000, label: "¥100 · 1,000 积分", badge: "全站通用" },
                ]
            ).map((pack) => (
              <button
                key={pack.id}
                type="button"
                disabled={topupBusy}
                onClick={() => void handleCreateAfdianTopup(pack.id)}
                className="flex flex-col items-start rounded-xl border border-white/10 bg-black/25 p-3 text-left transition hover:border-[#D4AF37]/50 hover:bg-[#1a1711] disabled:opacity-50"
              >
                <span className="text-[10px] font-semibold text-[#E6C875]">{pack.badge}</span>
                <span className="mt-1 font-mono text-sm font-bold text-ink-100">{pack.points} 积分</span>
                <span className="text-[11px] text-ink-400">¥{pack.cny} · 爱发电支付</span>
              </button>
            ))}
          </div>

          {topupIntent && (
            <div className="mt-4 rounded-xl border border-[#D4AF37]/35 bg-[#1a1711] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#E6C875]">
                  充值订单已生成：{topupIntent.intentId}（¥{topupIntent.cny} → {topupIntent.points} 积分）
                </div>
                <span className="font-mono text-[11px] text-ink-400">
                  支付备注码：{topupIntent.remark}
                </span>
              </div>
              <p className="mt-1.5 text-ink-300">
                点击下方按钮前往爱发电支付（请保持备注码不变），付款完成后点击「核验入账」或等待自动回调即可秒级到账。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href={topupIntent.checkoutUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#E6C875] px-4 font-bold text-[#141417] no-underline"
                >
                  前往爱发电支付 ¥{topupIntent.cny}
                  <ArrowUpRight size={13} />
                </a>
                <button
                  type="button"
                  disabled={topupBusy}
                  onClick={() => void handleCheckAfdianTopup()}
                  className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/20 bg-white/5 px-4 font-semibold text-ink-100 hover:bg-white/10 disabled:opacity-50"
                >
                  <RefreshCw size={12} />
                  {topupBusy ? "核验中…" : "我已完成支付，核验入账"}
                </button>
              </div>
            </div>
          )}

          <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-3.5 text-xs">
            <div className="font-semibold text-ink-200">
              从老站 lilyco42.top 一键迁移历史积分（一次性幂等同步）
            </div>
            <p className="mt-1 text-ink-400">
              粘贴你在 lilyco42.top 的订阅链接（<code className="text-ink-300">https://lilyco42.top/sub/...</code> 或 <code className="text-ink-300">sub_...</code>），服务端实时核验余额并一次性迁入统一钱包（不会保存你的订阅链接）。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <input
                type="text"
                name="moji-legacy-wallet-token"
                value={legacyToken}
                onChange={(e) => setLegacyToken(e.target.value)}
                placeholder="粘贴 lilyco42.top 订阅链接或 sub_ 令牌…"
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore="true"
                data-lpignore="true"
                className="min-w-[220px] flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-2 font-mono text-xs text-ink-100 outline-none focus:border-[#E6C875]"
              />
              <button
                type="button"
                disabled={migratingLegacy || !legacyToken.trim()}
                onClick={() => void handleMigrateLegacy()}
                className="inline-flex min-h-9 items-center rounded-lg bg-[#E6C875] px-4 text-xs font-bold text-[#141417] disabled:opacity-50"
              >
                {migratingLegacy ? "核验迁移中…" : "一键同步积分"}
              </button>
            </div>
          </div>

          {walletInfo && walletInfo.ledger.length > 0 && (
            <div className="mt-4 border-t border-white/10 pt-3">
              <div className="text-xs font-semibold text-ink-300">最近积分流水</div>
              <div className="mt-2 space-y-1.5">
                {walletInfo.ledger.slice(0, 5).map((item) => {
                  const delta = item.paidDelta + item.bonusDelta;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-3 py-1.5 text-[11px]"
                    >
                      <span className="truncate text-ink-300">{item.note}</span>
                      <span
                        className={`shrink-0 font-mono font-semibold ${delta >= 0 ? "text-emerald-300" : "text-amber-300"}`}
                      >
                        {delta >= 0 ? `+${delta}` : delta} 积分（余 {item.balanceAfter}）
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Member Share Preview Explanation */}
      <section className="mt-8 rounded-2xl border border-white/10 bg-ink-850/70 p-5">
        <div className="flex items-center gap-2 text-base font-semibold text-ink-100">
          <Share2 size={17} className="text-[#E6C875]" />
          会员跨平台推荐特权（好友免注册试读第 1 章）
        </div>
        <p className="mt-2 text-xs leading-relaxed text-ink-300">
          Go / Plus / Pro 会员在任意漫画详情页点击{" "}
          <strong className="text-ink-100">「推荐给好友（免注册读第 1 章）」</strong>
          ，即可生成专属 7 天有效推荐链接，分享到微信、QQ、B 站、小红书或 X。好友点开链接无需注册登录即可直接试读该作品第 1 章完整内容，读完后一键注册即可继续追更。
        </p>
      </section>

      {/* Developer Manga API Section (Plus / Pro) */}
      <section className="mt-6 rounded-2xl border border-white/10 bg-ink-850/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-base font-semibold text-ink-100">
            <KeyRound size={17} className="text-[#E6C875]" />
            开发者开放 API（Plus / Pro 专属）
          </div>
          <a
            href={plans?.developerApi.openapiUrl ?? "/api/v1/manga/openapi.json"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono text-xs text-[#E6C875] hover:underline"
          >
            OpenAPI 3.1 契约 <ArrowUpRight size={13} />
          </a>
        </div>
        <p className="mt-1.5 text-xs text-ink-400">
          通过标准 REST API 检索墨页十万册漫画目录、热门排行与章节元数据，适合 Bot、个人阅读器与 AI Agent 集成。
        </p>

        {!signedIn ? (
          <p className="mt-4 text-sm text-ink-300">
            请先{" "}
            <a href="#/account" className="text-[#E6C875] underline">
              登录墨页账号
            </a>{" "}
            管理你的开发者 API 密钥。
          </p>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/25 px-3.5 py-3 text-xs">
              <div>
                <div className="text-ink-400">当前档位与今日 API 额度</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-ink-100">
                  {(devStatus?.tier ?? "free").toUpperCase()} · 已用 {devStatus?.apiUsed ?? 0} /{" "}
                  {devStatus?.apiLimit ?? 0} 次
                </div>
                {devStatus?.key && (
                  <div className="mt-1 font-mono text-[11px] text-ink-400">
                    当前密钥：{devStatus.key.prefix}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleGenerateKey()}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#E6C875] px-3 text-xs font-bold text-[#141417] transition hover:brightness-105 disabled:opacity-50"
                >
                  <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
                  {devStatus?.key ? "重置密钥" : "生成 API 密钥"}
                </button>
                {devStatus?.key && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRevokeKey()}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <Trash2 size={13} />
                    吊销
                  </button>
                )}
              </div>
            </div>

            {newPlainKey && (
              <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-3 text-xs">
                <div className="font-semibold text-emerald-300">
                  新密钥已生成（仅展示这一次，请立即保存）：
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-black/40 px-3 py-2 font-mono text-ink-100">
                  <span className="truncate">{newPlainKey}</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(newPlainKey);
                      setCopiedKey(true);
                      setTimeout(() => setCopiedKey(false), 1800);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 text-emerald-300"
                  >
                    {copiedKey ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey ? "已复制" : "复制"}
                  </button>
                </div>
              </div>
            )}

            {error && (
              <p className="text-xs text-rose-300" role="alert">
                {error}
              </p>
            )}
          </div>
        )}

        {/* Quickstart cURL */}
        <div className="relative mt-4">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(sampleCurl);
              setCopiedCurl(true);
              setTimeout(() => setCopiedCurl(false), 1800);
            }}
            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-md border border-white/15 bg-ink-850 px-2 py-1 text-[11px] text-ink-200"
          >
            {copiedCurl ? <Check size={12} /> : <Copy size={12} />}
            {copiedCurl ? "已复制" : "复制"}
          </button>
          <pre className="m-0 overflow-x-auto rounded-xl border border-white/10 bg-black/50 p-3.5 font-mono text-[11px] leading-relaxed text-ink-200">
            {sampleCurl}
          </pre>
        </div>
      </section>
    </div>
  );
}
