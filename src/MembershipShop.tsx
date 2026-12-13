import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Code2,
  Copy,
  KeyRound,
  ReceiptText,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import {
  CrossFlashBurst,
  MetallicPassCard,
  RadialSparkBurst,
  ResponsiveCheckoutModal,
  RingRippleBurst,
  ShutterWipe,
  type PassCardTier,
} from "@lyco-team/lilyco-ui";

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
  pointsPerCny?: number;
  membershipDays: number;
  tiers: TierSpec[];
  developerApi: {
    baseUrl: string;
    openapiUrl: string;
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
  user?: { id: string; username: string };
  storage: "supabase" | "r2_pending_migration";
  paidBalance: number;
  bonusBalance: number;
  balance: number;
  entitlements: Record<"moji" | "cutout" | "proxy", UnifiedEntitlement>;
  ledger: UnifiedLedgerItem[];
};

type TopupPack = { id: string; cny: number; points: number; label: string; badge: string };

type TopupIntentState = {
  intentId: string;
  remark: string;
  cny: number;
  points: number;
  checkoutUrl: string;
};

type StageMode = "idle" | "tiers" | "need_points" | "topup" | "api" | "ledger";

const CARD_TIER_MAP: Record<"go" | "plus" | "pro", PassCardTier> = {
  go: "silver",
  plus: "gold",
  pro: "black",
};

const WITCH_SHUTTER_COLORS = ["#171923", "#283c5f", "#c45c66", "#D4AF37"];

const WALLET_BACKUP_BASE =
  (import.meta.env.VITE_WALLET_BACKUP_BASE as string | undefined)?.replace(/\/+$/, "") ||
  "https://dev.lain42.top/api/wallet";

/**
 * Primary: same-origin Cloudflare Pages `/api/wallet/*`.
 * Failover: self-hosted Huawei Cloud Worker (`https://dev.lain42.top/api/wallet/*`)
 * automatically triggered on Cloudflare 429 (Error 1046) or 5xx.
 */
async function walletFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const primary = await fetch(`/api/wallet${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  }).catch(() => null);
  if (primary && primary.status !== 429 && primary.status < 500) {
    return primary;
  }
  const backup = await fetch(`${WALLET_BACKUP_BASE}${path}`, {
    credentials: "include",
    cache: "no-store",
    ...init,
  }).catch(() => null);
  if (backup && backup.status !== 404) {
    return backup;
  }
  return primary ?? new Response(JSON.stringify({ error: "钱包服务暂不可用" }), { status: 503 });
}

export function MembershipShop({
  signedIn,
  embedded = false,
}: {
  signedIn: boolean;
  embedded?: boolean;
}) {
  const [plans, setPlans] = useState<PlansResponse | null>(null);
  const [devStatus, setDevStatus] = useState<DevKeyStatus | null>(null);
  const [walletInfo, setWalletInfo] = useState<UnifiedWalletResponse | null>(null);
  const [topupPacks, setTopupPacks] = useState<TopupPack[]>([]);
  const [stage, setStage] = useState<StageMode>(embedded ? "idle" : "tiers");
  const [shutterKey, setShutterKey] = useState(0);
  const [showShutter, setShowShutter] = useState(false);
  const [burstKey, setBurstKey] = useState(0);
  const [selectedTier, setSelectedTier] = useState<(TierSpec & { id: "go" | "plus" | "pro" }) | null>(null);
  const [needInfo, setNeedInfo] = useState<{ tierName: string; cost: number; missing: number } | null>(null);

  const [redeemingTier, setRedeemingTier] = useState<string | null>(null);
  const [topupIntent, setTopupIntent] = useState<TopupIntentState | null>(null);
  const [topupBusy, setTopupBusy] = useState(false);
  const [showLegacySync, setShowLegacySync] = useState(false);
  const [legacyToken, setLegacyToken] = useState("");
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  const [newPlainKey, setNewPlainKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ ok?: string; err?: string }>({});
  const [copiedKey, setCopiedKey] = useState(false);

  const triggerStage = (next: StageMode) => {
    if (next === stage && next !== "idle") {
      setStage("idle");
      return;
    }
    setStage(next);
    if (next === "tiers" || next === "need_points" || next === "topup") {
      setShutterKey((k) => k + 1);
      setShowShutter(true);
    }
  };

  const loadAccountState = async () => {
    if (!signedIn) return;
    try {
      const [keyRes, walletRes] = await Promise.all([
        fetch("/api/membership/dev-keys", { credentials: "same-origin", cache: "no-store" }),
        walletFetch("/me"),
      ]);
      if (keyRes.ok) setDevStatus((await keyRes.json()) as DevKeyStatus);
      if (walletRes.ok) setWalletInfo((await walletRes.json()) as UnifiedWalletResponse);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void fetch("/api/membership/plans", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PlansResponse>) : null))
      .then((d) => {
        if (d?.ok) setPlans(d);
      })
      .catch(() => {});
    void walletFetch("/catalog")
      .then((r) => (r.ok ? (r.json() as Promise<{ topupPacks?: TopupPack[] }>) : null))
      .then((d) => {
        if (Array.isArray(d?.topupPacks)) setTopupPacks(d.topupPacks);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void loadAccountState();
  }, [signedIn]);

  const handleOpenTierModal = (tier: TierSpec & { id: "go" | "plus" | "pro" }) => {
    if (!signedIn) {
      window.location.hash = "#/account";
      return;
    }
    setSelectedTier(tier);
  };

  const handleSelectTier = async (tier: TierSpec) => {
    if (!signedIn) {
      window.location.hash = "#/account";
      return;
    }
    const cost = Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10));
    const currentBalance = walletInfo?.balance ?? 0;

    // Insufficient points -> Cowardly Witch motion transition into Top-Up Guide
    if (currentBalance < cost) {
      setNeedInfo({ tierName: tier.name, cost, missing: cost - currentBalance });
      setBurstKey((k) => k + 1);
      triggerStage("need_points");
      return;
    }

    setRedeemingTier(tier.id);
    setToast({});
    try {
      const res = await walletFetch("/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productCode: "moji",
          skuCode: `moji_${tier.id}`,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        balance?: number;
        required?: number;
        error?: string;
      } | null;

      if (res.status === 402 || data?.code === "insufficient_points") {
        const bal = data?.balance ?? currentBalance;
        const req = data?.required ?? cost;
        setSelectedTier(null);
        setNeedInfo({ tierName: tier.name, cost: req, missing: Math.max(1, req - bal) });
        setBurstKey((k) => k + 1);
        triggerStage("need_points");
        return;
      }
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || (res.status === 429 ? "边缘请求限流，请稍后再试" : "兑换失败"));
      }
      setSelectedTier(null);
      setBurstKey((k) => k + 1);
      setToast({ ok: `${tier.name} 已生效 · 余 ${data.balance ?? 0} 积分` });
      await loadAccountState();
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "兑换失败" });
    } finally {
      setRedeemingTier(null);
    }
  };

  const handleCreateAfdianTopup = async (packId: string) => {
    setTopupBusy(true);
    setToast({});
    const fallbackPack = packs.find((p) => p.id === packId) ?? packs[0];
    try {
      const res = await walletFetch("/topup/afdian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packId }),
      });
      if (res.status === 429) {
        const fallbackId = `L42-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
        setTopupIntent({
          intentId: fallbackId,
          remark: fallbackId,
          cny: fallbackPack.cny,
          points: fallbackPack.points,
          checkoutUrl: `https://lilyco42.top/#/shop?pack=${encodeURIComponent(packId)}`,
        });
        setToast({ ok: "Cloudflare 免费边缘额度临时限流，已切换直连收银台" });
        return;
      }
      const data = (await res.json().catch(() => null)) as (TopupIntentState & { ok?: boolean; error?: string }) | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error || "创建失败");
      setTopupIntent(data);
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "创建失败" });
    } finally {
      setTopupBusy(false);
    }
  };

  const handleCheckAfdianTopup = async () => {
    if (!topupIntent) return;
    setTopupBusy(true);
    setToast({});
    try {
      const res = await walletFetch("/topup/afdian/check", {
        method: "POST",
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
      if (!res.ok || !data?.ok) throw new Error(data?.error || "核验失败");
      if (data.status === "paid") {
        setBurstKey((k) => k + 1);
        setToast({ ok: `到账 +${data.pointsCredited ?? 0} 积分` });
        setTopupIntent(null);
        await loadAccountState();
      } else {
        setToast({ ok: data.message || "待支付确认" });
      }
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "核验失败" });
    } finally {
      setTopupBusy(false);
    }
  };

  const handleMigrateLegacy = async () => {
    if (!legacyToken.trim()) return;
    setMigratingLegacy(true);
    setToast({});
    try {
      const res = await walletFetch("/migrate-legacy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ legacyToken: legacyToken.trim() }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        duplicated?: boolean;
        migratedPaid?: number;
        migratedBonus?: number;
        balance?: number;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error || "同步失败");
      setLegacyToken("");
      setBurstKey((k) => k + 1);
      setToast({
        ok: data.duplicated
          ? `已同步过 · 余 ${data.balance ?? 0} 积分`
          : `已同步 +${(data.migratedPaid ?? 0) + (data.migratedBonus ?? 0)} 积分`,
      });
      await loadAccountState();
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "同步失败" });
    } finally {
      setMigratingLegacy(false);
    }
  };

  const handleGenerateKey = async () => {
    setBusy(true);
    setToast({});
    setNewPlainKey("");
    try {
      const res = await fetch("/api/membership/dev-keys", {
        method: "POST",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; apiKey?: string; error?: string } | null;
      if (!res.ok || !data?.ok || !data.apiKey) throw new Error(data?.error || "生成失败");
      setNewPlainKey(data.apiKey);
      await loadAccountState();
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "操作失败" });
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeKey = async () => {
    setBusy(true);
    setToast({});
    setNewPlainKey("");
    try {
      const res = await fetch("/api/membership/dev-keys", { method: "DELETE", credentials: "same-origin" });
      if (!res.ok) throw new Error("吊销失败");
      await loadAccountState();
    } catch (e) {
      setToast({ err: e instanceof Error ? e.message : "操作失败" });
    } finally {
      setBusy(false);
    }
  };

  const currentTier = (walletInfo?.entitlements.moji.tier || devStatus?.tier || "free").toUpperCase();
  const holderName = walletInfo?.user?.username || "LILYCO";
  const baseUrl = plans?.developerApi.baseUrl ?? "https://moji.lilyco42.top/api/v1/manga";
  const paidTiers = (plans?.tiers.filter((t) => t.id !== "free") ?? []) as (TierSpec & {
    id: "go" | "plus" | "pro";
  })[];

  const packs =
    topupPacks.length > 0
      ? topupPacks
      : [
          { id: "pack_100", cny: 10, points: 100, label: "¥10", badge: "轻享" },
          { id: "pack_200", cny: 20, points: 200, label: "¥20", badge: "热门" },
          { id: "pack_500", cny: 50, points: 500, label: "¥50", badge: "开发者" },
          { id: "pack_1000", cny: 100, points: 1000, label: "¥100", badge: "全站" },
        ];

  return (
    <section className={embedded ? "mt-6" : "rise mx-auto w-full min-w-0 max-w-4xl px-4 pb-16 pt-8"}>
      {/* Quiet, Low-Key Account & Sponsor Strip (< 30 chars) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-ink-850/75 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 font-mono font-semibold text-ink-100">
            {currentTier}
          </span>
          {signedIn && walletInfo && (
            <span className="inline-flex items-center gap-1.5 font-mono text-sm font-bold text-[#E6C875]">
              <Wallet size={14} />
              {walletInfo.balance}
              <span className="text-[11px] font-normal text-ink-400">积分</span>
            </span>
          )}
          {walletInfo?.storage === "supabase" && (
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="Supabase Postgres" />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => triggerStage("tiers")}
            className={`inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs font-medium transition ${
              stage === "tiers"
                ? "bg-[#E6C875] text-[#141417]"
                : "border border-white/15 bg-white/5 text-ink-200 hover:bg-white/10"
            }`}
          >
            <Sparkles size={12} />
            赞助支持
          </button>
          {signedIn && (
            <>
              <button
                type="button"
                onClick={() => triggerStage("topup")}
                className={`inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs font-medium transition ${
                  stage === "topup" || stage === "need_points"
                    ? "bg-[#E6C875] text-[#141417]"
                    : "border border-white/15 bg-white/5 text-ink-300 hover:bg-white/10"
                }`}
              >
                充值
              </button>
              <button
                type="button"
                onClick={() => triggerStage("ledger")}
                className={`inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-xs transition ${
                  stage === "ledger"
                    ? "bg-white/15 text-ink-100"
                    : "border border-white/10 text-ink-400 hover:bg-white/5 hover:text-ink-200"
                }`}
                title="账单"
              >
                <ReceiptText size={12} />
              </button>
              <button
                type="button"
                onClick={() => triggerStage("api")}
                className={`inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-xs transition ${
                  stage === "api"
                    ? "bg-white/15 text-ink-100"
                    : "border border-white/10 text-ink-400 hover:bg-white/5 hover:text-ink-200"
                }`}
                title="开发者 API"
              >
                <KeyRound size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Compact Toast */}
      {(toast.ok || toast.err) && (
        <div
          role={toast.err ? "alert" : "status"}
          className={`mt-2.5 flex items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-medium ${
            toast.err
              ? "border-rose-400/35 bg-rose-500/10 text-rose-300"
              : "border-emerald-400/35 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          <span>{toast.ok || toast.err}</span>
          <button type="button" onClick={() => setToast({})} className="opacity-60 hover:opacity-100">
            <X size={13} />
          </button>
        </div>
      )}

      {/* Interactive Cowardly Witch Motion Stage (Only unfurls on click!) */}
      {stage !== "idle" && (
        <div className="relative mt-3 overflow-hidden rounded-2xl border border-white/10 bg-[#121318] p-4 sm:p-5">
          {/* Cowardly Witch Shutter Wipe Curtain on Stage Transition */}
          {showShutter && (
            <div className="pointer-events-none absolute inset-0 z-30">
              <ShutterWipe
                key={shutterKey}
                strips={4}
                direction="vertical"
                colors={WITCH_SHUTTER_COLORS}
                staggerMs={60}
                durationMs={620}
                onComplete={() => setShowShutter(false)}
              />
            </div>
          )}

          {/* Cowardly Witch Burst Feedback */}
          {burstKey > 0 && (
            <div
              key={burstKey}
              className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2"
            >
              <RingRippleBurst color1="#E6C875" color2="#121318" size={220} durationMs={520} />
              <div className="absolute inset-0 flex items-center justify-center">
                <RadialSparkBurst color="#E6C875" size={180} durationMs={480} />
              </div>
              <div className="absolute inset-0 flex items-center justify-center">
                <CrossFlashBurst color="#faf7d9" className="h-36 w-36" />
              </div>
            </div>
          )}

          {/* STAGE 1: Go / Plus / Pro 3D Metallic Pass Cards */}
          {stage === "tiers" && (
            <div>
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink-200">
                  <Sparkles size={13} className="text-[#E6C875]" />
                  墨页赞助卡 · 点击卡面即刻兑换
                </div>
                <button
                  type="button"
                  onClick={() => setStage("idle")}
                  className="rounded-lg p-1 text-ink-400 hover:bg-white/10 hover:text-ink-100"
                  aria-label="收起"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {paidTiers.map((tier, idx) => {
                  const pts = Math.round(tier.priceCny * (plans?.pointsPerCny ?? 10));
                  const isCur = currentTier.toLowerCase() === tier.id;
                  return (
                    <div
                      key={tier.id}
                      data-lilyco-motion
                      className="flex flex-col gap-2.5"
                      style={{
                        opacity: 0,
                        animation: `lilyco-pop-in 0.45s var(--lilyco-ease-whip) ${140 + idx * 90}ms forwards`,
                      }}
                    >
                      <MetallicPassCard
                        tier={CARD_TIER_MAP[tier.id]}
                        title={`MOJI ${tier.name.toUpperCase()}`}
                        brandMonogram="L42"
                        holder={holderName}
                        cardNo={`${pts} PTS · 30D`}
                        expiresText={isCur ? "ACTIVE" : `¥${tier.priceCny}`}
                        quotaText={
                          tier.dailyWorks >= 999 ? "999 部/日" : `${tier.dailyWorks} 部/日`
                        }
                        actionLabel={
                          redeemingTier === tier.id
                            ? "处理中…"
                            : isCur
                              ? "查看 · 续费"
                              : `查看 · ${pts} 积分`
                        }
                        compact
                        onClick={() => handleOpenTierModal(tier)}
                      />
                      {/* Ultra-compact icon perks (no text walls) */}
                      <div className="flex items-center justify-around rounded-xl border border-white/10 bg-black/25 px-2 py-1.5 font-mono text-[11px] text-ink-300">
                        <span className="inline-flex items-center gap-1" title="每日可阅读">
                          <BookOpen size={11} className="text-[#E6C875]" />
                          {tier.dailyWorks >= 999 ? "∞" : tier.dailyWorks}
                        </span>
                        <span className="inline-flex items-center gap-1" title="好友免登试读链/日">
                          <Share2 size={11} className="text-[#E6C875]" />
                          {tier.dailyShares}/日
                        </span>
                        <span className="inline-flex items-center gap-1" title="开发者 API/日">
                          <Code2 size={11} className="text-[#E6C875]" />
                          {tier.dailyApiCalls > 0 ? `${tier.dailyApiCalls}` : "—"}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STAGE 2: Need Points / Top-Up Guide (Cowardly Witch Guided Flow) */}
          {(stage === "need_points" || stage === "topup") && (
            <div
              data-lilyco-motion
              style={{
                opacity: 0,
                animation: "lilyco-pop-in 0.42s var(--lilyco-ease-whip) 120ms forwards",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#E6C875]">
                  <Wallet size={14} />
                  {stage === "need_points" && needInfo
                    ? `${needInfo.tierName} 需 ${needInfo.cost} 积分 · 还差 ${needInfo.missing} 积分`
                    : "统一积分充值 · ¥1 = 10 积分"}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => triggerStage("tiers")}
                    className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-ink-300 hover:bg-white/10"
                  >
                    返回卡面
                  </button>
                  <button
                    type="button"
                    onClick={() => setStage("idle")}
                    className="rounded-lg p-1 text-ink-400 hover:bg-white/10"
                    aria-label="收起"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              {/* Compact 3-Step Visual Guide */}
              <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] text-ink-300">
                <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                  <div className="font-mono text-[#E6C875]">01</div>
                  <div className="mt-0.5">选积分档位</div>
                </div>
                <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                  <div className="font-mono text-[#E6C875]">02</div>
                  <div className="mt-0.5">爱发电支付</div>
                </div>
                <div className="rounded-xl border border-white/10 bg-black/25 px-2 py-2">
                  <div className="font-mono text-[#E6C875]">03</div>
                  <div className="mt-0.5">自动到账</div>
                </div>
              </div>

              {/* 4 Top-Up Packs */}
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {packs.map((pack) => (
                  <button
                    key={pack.id}
                    type="button"
                    disabled={topupBusy}
                    onClick={() => void handleCreateAfdianTopup(pack.id)}
                    className="flex flex-col items-start rounded-xl border border-white/10 bg-black/30 p-3 text-left transition hover:border-[#D4AF37]/50 hover:bg-[#1a1711] disabled:opacity-50"
                  >
                    <span className="text-[10px] font-semibold text-[#E6C875]">{pack.badge}</span>
                    <span className="mt-0.5 font-mono text-sm font-bold text-ink-100">{pack.points} 积分</span>
                    <span className="text-[11px] text-ink-400">¥{pack.cny}</span>
                  </button>
                ))}
              </div>

              {topupIntent && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D4AF37]/35 bg-[#1a1711] px-3.5 py-2.5 text-xs">
                  <span className="font-mono text-[#E6C875]">
                    {topupIntent.intentId} · ¥{topupIntent.cny}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <a
                      href={topupIntent.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#E6C875] px-3 font-bold text-[#141417] no-underline"
                    >
                      去支付 <ArrowUpRight size={12} />
                    </a>
                    <button
                      type="button"
                      disabled={topupBusy}
                      onClick={() => void handleCheckAfdianTopup()}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-white/20 px-3 text-ink-100 hover:bg-white/10 disabled:opacity-50"
                    >
                      <RefreshCw size={11} /> 核验
                    </button>
                  </div>
                </div>
              )}

              {/* Collapsible Legacy Sync */}
              <div className="mt-3 flex items-center justify-between text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowLegacySync((v) => !v)}
                  className="text-ink-400 underline underline-offset-4 hover:text-ink-200"
                >
                  {showLegacySync ? "收起老站积分同步" : "有 lilyco42.top 历史积分？点此同步"}
                </button>
              </div>

              {showLegacySync && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    type="text"
                    name="moji-legacy-wallet-token"
                    value={legacyToken}
                    onChange={(e) => setLegacyToken(e.target.value)}
                    placeholder="粘贴 lilyco42.top 订阅链接…"
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore="true"
                    data-lpignore="true"
                    className="min-w-[200px] flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-1.5 font-mono text-xs text-ink-100 outline-none focus:border-[#E6C875]"
                  />
                  <button
                    type="button"
                    disabled={migratingLegacy || !legacyToken.trim()}
                    onClick={() => void handleMigrateLegacy()}
                    className="inline-flex min-h-8 items-center rounded-lg bg-[#E6C875] px-3.5 text-xs font-bold text-[#141417] disabled:opacity-50"
                  >
                    {migratingLegacy ? "同步中…" : "同步"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* STAGE 3: Compact Ledger Drawer */}
          {stage === "ledger" && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink-200">积分流水</span>
                <button type="button" onClick={() => setStage("idle")} className="text-ink-400 hover:text-ink-100">
                  <X size={14} />
                </button>
              </div>
              {walletInfo && walletInfo.ledger.length > 0 ? (
                walletInfo.ledger.slice(0, 6).map((item) => {
                  const delta = item.paidDelta + item.bonusDelta;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-black/30 px-3 py-1.5 text-[11px]"
                    >
                      <span className="truncate text-ink-300">{item.note}</span>
                      <span className={`shrink-0 font-mono font-semibold ${delta >= 0 ? "text-emerald-300" : "text-amber-300"}`}>
                        {delta >= 0 ? `+${delta}` : delta}（余 {item.balanceAfter}）
                      </span>
                    </div>
                  );
                })
              ) : (
                <div className="text-ink-400">暂无记录</div>
              )}
            </div>
          )}

          {/* STAGE 4: Compact Developer API Drawer */}
          {stage === "api" && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-ink-200">
                  <KeyRound size={13} className="text-[#E6C875]" />
                  开发者 API · {devStatus?.apiUsed ?? 0}/{devStatus?.apiLimit ?? 0}
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={plans?.developerApi.openapiUrl ?? "/api/v1/manga/openapi.json"}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-[11px] text-[#E6C875] hover:underline"
                  >
                    OpenAPI
                  </a>
                  <button type="button" onClick={() => setStage("idle")} className="text-ink-400 hover:text-ink-100">
                    <X size={14} />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {devStatus?.key ? (
                  <>
                    <code className="rounded-lg bg-black/40 px-2.5 py-1 font-mono text-[11px] text-ink-200">
                      {devStatus.key.prefix}••••
                    </code>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleGenerateKey()}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-white/15 px-2.5 text-ink-200 hover:bg-white/10"
                    >
                      <RefreshCw size={11} /> 重置
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRevokeKey()}
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-rose-400/30 px-2.5 text-rose-300 hover:bg-rose-500/10"
                    >
                      <Trash2 size={11} /> 吊销
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGenerateKey()}
                    className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-[#E6C875] px-3 font-bold text-[#141417] disabled:opacity-50"
                  >
                    生成密钥
                  </button>
                )}
              </div>

              {newPlainKey && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 font-mono text-[11px] text-emerald-200">
                  <span className="truncate">{newPlainKey}</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(newPlainKey);
                      setCopiedKey(true);
                      setTimeout(() => setCopiedKey(false), 1800);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/20 px-2 py-0.5"
                  >
                    <Copy size={11} /> {copiedKey ? "已复制" : "复制"}
                  </button>
                </div>
              )}

              <pre className="overflow-x-auto rounded-lg bg-black/40 p-2.5 font-mono text-[11px] text-ink-300">
                {`curl -H "Authorization: Bearer ${newPlainKey || "moji_live_KEY"}" "${baseUrl}/search?q=one+piece"`}
              </pre>
            </div>
          )}
        </div>
      )}
      {/* Lilyco UI Responsive Checkout Modal (Desktop 2-col / Mobile bottom sheet) */}
      {selectedTier && (() => {
        const pts = Math.round(selectedTier.priceCny * (plans?.pointsPerCny ?? 10));
        const bal = walletInfo?.balance ?? 0;
        const missing = Math.max(0, pts - bal);
        const isCur = currentTier.toLowerCase() === selectedTier.id;
        const previewCard = (compact: boolean) => (
          <MetallicPassCard
            tier={CARD_TIER_MAP[selectedTier.id]}
            title={`MOJI ${selectedTier.name.toUpperCase()}`}
            brandMonogram="L42"
            holder={holderName}
            cardNo={`${pts} PTS · 30D`}
            expiresText={isCur ? "ACTIVE" : `¥${selectedTier.priceCny}`}
            quotaText={selectedTier.dailyWorks >= 999 ? "999 部/日" : `${selectedTier.dailyWorks} 部/日`}
            compact={compact}
          />
        );
        return (
          <ResponsiveCheckoutModal
            open={true}
            onClose={() => setSelectedTier(null)}
            title={`墨页 ${selectedTier.name} · ${pts} 积分`}
            subtitle={`30 天独立权益 · 当前余额 ${bal} 积分`}
            desktopPreview={
              <div className="space-y-3">
                {previewCard(false)}
                <div className="grid grid-cols-3 gap-2 text-center font-mono text-[11px] text-ink-300">
                  <div className="rounded-xl border border-white/10 bg-black/30 py-2">
                    <div className="text-[#E6C875]">{selectedTier.dailyWorks >= 999 ? "∞" : selectedTier.dailyWorks}</div>
                    <div className="mt-0.5 text-[10px] text-ink-400">部/日</div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/30 py-2">
                    <div className="text-[#E6C875]">{selectedTier.dailyShares}</div>
                    <div className="mt-0.5 text-[10px] text-ink-400">分享链/日</div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-black/30 py-2">
                    <div className="text-[#E6C875]">{selectedTier.dailyApiCalls > 0 ? selectedTier.dailyApiCalls : "—"}</div>
                    <div className="mt-0.5 text-[10px] text-ink-400">API/日</div>
                  </div>
                </div>
              </div>
            }
            mobilePreview={previewCard(true)}
          >
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5">
                <span className="text-ink-400">所需积分</span>
                <span className="font-mono text-base font-bold text-[#E6C875]">{pts} 积分</span>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5">
                <span className="text-ink-400">当前统一余额</span>
                <span className={`font-mono font-semibold ${missing > 0 ? "text-rose-300" : "text-emerald-300"}`}>
                  {bal} 积分
                </span>
              </div>
              {missing > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTier(null);
                    setNeedInfo({ tierName: selectedTier.name, cost: pts, missing });
                    setBurstKey((k) => k + 1);
                    triggerStage("need_points");
                  }}
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-[#E6C875] font-bold text-[#141417] transition hover:brightness-105"
                >
                  <Wallet size={14} />
                  还差 {missing} 积分 · 去充值
                </button>
              ) : (
                <button
                  type="button"
                  disabled={redeemingTier !== null}
                  onClick={() => void handleSelectTier(selectedTier)}
                  className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#E6C875] via-[#D4AF37] to-[#C8A24B] font-bold text-[#141417] shadow-md transition hover:brightness-105 disabled:opacity-50"
                >
                  <Sparkles size={14} />
                  {redeemingTier === selectedTier.id
                    ? "开通中…"
                    : isCur
                      ? `确认续费 ${selectedTier.name}（${pts} 积分）`
                      : `立即用 ${pts} 积分开通 ${selectedTier.name}`}
                </button>
              )}
            </div>
          </ResponsiveCheckoutModal>
        );
      })()}
    </section>
  );
}
