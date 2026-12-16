import { walletUrl } from "../../../shared/billing";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import catalog from "../../../shared/ecosystem-catalog.json" with { type: "json" };
import { getSocialUser } from "./social-auth";
import { sameMojiOrigin } from "./same-origin";
import { isPaidTier, ledger as readingLedger } from "./reading";

export type UnifiedWalletEnv = {
  DB: D1Database;
  WISHES?: R2Bucket;
  AFDIAN_USER_ID?: string;
  AFDIAN_TOKEN?: string;
  LILYCO_CENTRAL_BILLING?: string;
  AFDIAN_CREATOR_SLUG?: string;
  AFDIAN_PLAN_URL?: string;
};

export type ProductCode = "moji" | "cutout" | "proxy";

export type CatalogSku = {
  skuCode: string;
  tier: string;
  name: string;
  pointsCost: number;
  durationDays: number;
  summary: string;
};

export type UnifiedLedgerItem = {
  id: string;
  kind: "topup" | "redeem" | "adjust" | "migrate" | "refund";
  paidDelta: number;
  bonusDelta: number;
  balanceAfter: number;
  refType: string;
  refId: string;
  note: string;
  createdAt: number;
};

export type UnifiedOrderItem = {
  id: string;
  productCode: ProductCode;
  skuCode: string;
  tier: string;
  pointsSpent: number;
  durationDays: number;
  status: string;
  createdAt: number;
};

export type ProductEntitlement = {
  productCode: ProductCode;
  tier: string;
  active: boolean;
  expiresAt: number;
  updatedAt: number;
};

export type UnifiedWalletSnapshot = {
  storage: "supabase" | "r2_pending_migration";
  paidBalance: number;
  bonusBalance: number;
  balance: number;
  entitlements: Record<ProductCode, ProductEntitlement>;
  orders: UnifiedOrderItem[];
  ledger: UnifiedLedgerItem[];
};

const PRODUCTS: readonly ProductCode[] = ["moji", "cutout", "proxy"];

export function findCatalogSku(productCode: string, skuCode: string): { productCode: ProductCode; sku: CatalogSku } | null {
  if (!PRODUCTS.includes(productCode as ProductCode)) return null;
  const prod = catalog.products[productCode as ProductCode];
  const sku = prod.skus.find((item) => item.skuCode === skuCode);
  return sku ? { productCode: productCode as ProductCode, sku } : null;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code) : "";
  return (
    code === "42P01" ||
    /does not exist|no such table|undefined_table|relation .* does not exist/i.test(msg)
  );
}

function defaultEntitlements(): Record<ProductCode, ProductEntitlement> {
  return {
    moji: { productCode: "moji", tier: "free", active: false, expiresAt: 0, updatedAt: 0 },
    cutout: { productCode: "cutout", tier: "free", active: false, expiresAt: 0, updatedAt: 0 },
    proxy: { productCode: "proxy", tier: "free", active: false, expiresAt: 0, updatedAt: 0 },
  };
}

// --- R2 fallback store (used only before 0011_lilyco_unified_wallet.sql is applied in Supabase) ---

type R2UnifiedState = {
  paidBalance: number;
  bonusBalance: number;
  entitlements: Record<ProductCode, ProductEntitlement>;
  orders: UnifiedOrderItem[];
  ledger: UnifiedLedgerItem[];
  refIds: Record<string, string>;
};

function emptyR2State(): R2UnifiedState {
  return {
    paidBalance: 0,
    bonusBalance: 0,
    entitlements: defaultEntitlements(),
    orders: [],
    ledger: [],
    refIds: {},
  };
}

async function readR2Unified(bucket: R2Bucket | undefined, userId: string): Promise<R2UnifiedState> {
  if (!bucket) return emptyR2State();
  const obj = await bucket.get("unified-wallet/v1/" + encodeURIComponent(userId));
  if (!obj) return emptyR2State();
  const parsed = await obj.json<Partial<R2UnifiedState>>().catch(() => null);
  return {
    paidBalance: Number(parsed?.paidBalance) || 0,
    bonusBalance: Number(parsed?.bonusBalance) || 0,
    entitlements: { ...defaultEntitlements(), ...(parsed?.entitlements ?? {}) },
    orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
    ledger: Array.isArray(parsed?.ledger) ? parsed.ledger : [],
    refIds: parsed?.refIds && typeof parsed.refIds === "object" ? parsed.refIds : {},
  };
}

async function mutateR2Unified<T>(
  bucket: R2Bucket | undefined,
  userId: string,
  fn: (state: R2UnifiedState) => { changed: boolean; result: T },
): Promise<T> {
  if (!bucket) throw new Error("storage_unavailable");
  const key = "unified-wallet/v1/" + encodeURIComponent(userId);
  for (let attempt = 0; attempt < 6; attempt++) {
    const obj = await bucket.get(key);
    const current: R2UnifiedState = obj
      ? {
          ...emptyR2State(),
          ...((await obj.json<Partial<R2UnifiedState>>().catch(() => ({}))) ?? {}),
        }
      : emptyR2State();
    current.entitlements = { ...defaultEntitlements(), ...(current.entitlements ?? {}) };
    const { changed, result } = fn(current);
    if (!changed) return result;
    const onlyIf = obj ? { etagMatches: obj.etag } : { etagDoesNotMatch: "*" };
    if (await bucket.put(key, JSON.stringify(current), { onlyIf })) return result;
    await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
  }
  throw new Error("wallet_conflict");
}

// --- Core unified wallet operations (Supabase Postgres primary, R2 fallback) ---

export async function getUnifiedWalletState(
  env: UnifiedWalletEnv,
  userId: string,
): Promise<UnifiedWalletSnapshot> {
  const ts = nowSec();
  try {
    const [walletRow, entRows, orderRows, ledgerRows] = await Promise.all([
      env.DB.prepare(
        "SELECT paid_balance, bonus_balance FROM lilyco_wallets WHERE user_id=?",
      )
        .bind(userId)
        .first<{ paid_balance: number | string; bonus_balance: number | string }>(),
      env.DB.prepare(
        "SELECT product_code, tier, expires_at, updated_at FROM lilyco_entitlements WHERE user_id=?",
      )
        .bind(userId)
        .all<{ product_code: ProductCode; tier: string; expires_at: number | string; updated_at: number | string }>(),
      env.DB.prepare(
        "SELECT id, product_code, sku_code, tier, points_spent, duration_days, status, created_at FROM lilyco_orders WHERE user_id=? ORDER BY created_at DESC LIMIT 30",
      )
        .bind(userId)
        .all<{
          id: string;
          product_code: ProductCode;
          sku_code: string;
          tier: string;
          points_spent: number | string;
          duration_days: number | string;
          status: string;
          created_at: number | string;
        }>(),
      env.DB.prepare(
        "SELECT id, kind, paid_delta, bonus_delta, balance_after, ref_type, ref_id, note, created_at FROM lilyco_wallet_ledger WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT 30",
      )
        .bind(userId)
        .all<{
          id: string;
          kind: UnifiedLedgerItem["kind"];
          paid_delta: number | string;
          bonus_delta: number | string;
          balance_after: number | string;
          ref_type: string;
          ref_id: string;
          note: string;
          created_at: number | string;
        }>(),
    ]);

    const paidBalance = Number(walletRow?.paid_balance ?? 0);
    const bonusBalance = Number(walletRow?.bonus_balance ?? 0);
    const entitlements = defaultEntitlements();
    for (const row of entRows.results) {
      if (PRODUCTS.includes(row.product_code)) {
        const expiresAt = Number(row.expires_at ?? 0);
        const active = expiresAt > ts && row.tier !== "free";
        entitlements[row.product_code] = {
          productCode: row.product_code,
          tier: active ? row.tier : "free",
          active,
          expiresAt,
          updatedAt: Number(row.updated_at ?? 0),
        };
      }
    }

    return {
      storage: "supabase",
      paidBalance,
      bonusBalance,
      balance: paidBalance + bonusBalance,
      entitlements,
      orders: orderRows.results.map((r) => ({
        id: r.id,
        productCode: r.product_code,
        skuCode: r.sku_code,
        tier: r.tier,
        pointsSpent: Number(r.points_spent),
        durationDays: Number(r.duration_days),
        status: r.status,
        createdAt: Number(r.created_at),
      })),
      ledger: ledgerRows.results.map((r) => ({
        id: r.id,
        kind: r.kind,
        paidDelta: Number(r.paid_delta),
        bonusDelta: Number(r.bonus_delta),
        balanceAfter: Number(r.balance_after),
        refType: r.ref_type,
        refId: r.ref_id,
        note: r.note,
        createdAt: Number(r.created_at),
      })),
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const r2 = await readR2Unified(env.WISHES, userId);
    const entitlements = defaultEntitlements();
    for (const code of PRODUCTS) {
      const e = r2.entitlements[code];
      const active = (e?.expiresAt ?? 0) > ts && e?.tier !== "free";
      entitlements[code] = {
        productCode: code,
        tier: active ? e.tier : "free",
        active,
        expiresAt: e?.expiresAt ?? 0,
        updatedAt: e?.updatedAt ?? 0,
      };
    }
    return {
      storage: "r2_pending_migration",
      paidBalance: r2.paidBalance,
      bonusBalance: r2.bonusBalance,
      balance: r2.paidBalance + r2.bonusBalance,
      entitlements,
      orders: r2.orders.slice(0, 30),
      ledger: r2.ledger.slice(0, 30),
    };
  }
}

export async function creditUnifiedWallet(
  env: UnifiedWalletEnv,
  input: {
    userId: string;
    paidDelta: number;
    bonusDelta?: number;
    kind: "topup" | "adjust" | "migrate" | "refund";
    refType: string;
    refId: string;
    note: string;
  },
): Promise<{
  storage: "supabase" | "r2_pending_migration";
  duplicated: boolean;
  paidBalance: number;
  bonusBalance: number;
  balance: number;
}> {
  const ts = nowSec();
  const paidDelta = Math.trunc(input.paidDelta);
  const bonusDelta = Math.trunc(input.bonusDelta ?? 0);
  const ledgerId = `led_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  try {
    const existing = await env.DB.prepare(
      "SELECT id FROM lilyco_wallet_ledger WHERE ref_id=?",
    )
      .bind(input.refId)
      .first<{ id: string }>();
    if (existing) {
      const current = await env.DB.prepare(
        "SELECT paid_balance, bonus_balance FROM lilyco_wallets WHERE user_id=?",
      )
        .bind(input.userId)
        .first<{ paid_balance: number | string; bonus_balance: number | string }>();
      const paidBalance = Number(current?.paid_balance ?? 0);
      const bonusBalance = Number(current?.bonus_balance ?? 0);
      return {
        storage: "supabase",
        duplicated: true,
        paidBalance,
        bonusBalance,
        balance: paidBalance + bonusBalance,
      };
    }

    await env.DB.prepare(
      "INSERT INTO lilyco_wallets(user_id, paid_balance, bonus_balance, updated_at) VALUES(?, 0, 0, ?) ON CONFLICT(user_id) DO NOTHING",
    )
      .bind(input.userId, ts)
      .run();

    const before = await env.DB.prepare(
      "SELECT paid_balance, bonus_balance FROM lilyco_wallets WHERE user_id=?",
    )
      .bind(input.userId)
      .first<{ paid_balance: number | string; bonus_balance: number | string }>();

    const nextPaid = Math.max(0, Number(before?.paid_balance ?? 0) + paidDelta);
    const nextBonus = Math.max(0, Number(before?.bonus_balance ?? 0) + bonusDelta);
    const balanceAfter = nextPaid + nextBonus;

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE lilyco_wallets SET paid_balance=?, bonus_balance=?, updated_at=? WHERE user_id=?",
      ).bind(nextPaid, nextBonus, ts, input.userId),
      env.DB.prepare(
        "INSERT INTO lilyco_wallet_ledger(id, user_id, kind, paid_delta, bonus_delta, balance_after, ref_type, ref_id, note, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        ledgerId,
        input.userId,
        input.kind,
        paidDelta,
        bonusDelta,
        balanceAfter,
        input.refType,
        input.refId,
        input.note.slice(0, 200),
        ts,
      ),
    ]);

    return {
      storage: "supabase",
      duplicated: false,
      paidBalance: nextPaid,
      bonusBalance: nextBonus,
      balance: balanceAfter,
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const res = await mutateR2Unified(env.WISHES, input.userId, (state) => {
      if (state.refIds[input.refId]) {
        return {
          changed: false,
          result: {
            duplicated: true,
            paidBalance: state.paidBalance,
            bonusBalance: state.bonusBalance,
            balance: state.paidBalance + state.bonusBalance,
          },
        };
      }
      state.paidBalance = Math.max(0, state.paidBalance + paidDelta);
      state.bonusBalance = Math.max(0, state.bonusBalance + bonusDelta);
      const balanceAfter = state.paidBalance + state.bonusBalance;
      state.refIds[input.refId] = ledgerId;
      state.ledger.unshift({
        id: ledgerId,
        kind: input.kind,
        paidDelta,
        bonusDelta,
        balanceAfter,
        refType: input.refType,
        refId: input.refId,
        note: input.note.slice(0, 200),
        createdAt: ts,
      });
      state.ledger = state.ledger.slice(0, 100);
      return {
        changed: true,
        result: {
          duplicated: false,
          paidBalance: state.paidBalance,
          bonusBalance: state.bonusBalance,
          balance: balanceAfter,
        },
      };
    });
    return { storage: "r2_pending_migration", ...res };
  }
}

export async function redeemEcosystemSku(
  env: UnifiedWalletEnv,
  input: {
    userId: string;
    productCode: ProductCode;
    sku: CatalogSku;
    idempotencyKey: string;
  },
): Promise<
  | {
      ok: true;
      storage: "supabase" | "r2_pending_migration";
      duplicated: boolean;
      orderId: string;
      productCode: ProductCode;
      skuCode: string;
      tier: string;
      expiresAt: number;
      paidBalance: number;
      bonusBalance: number;
      balance: number;
    }
  | { ok: false; code: "insufficient_points"; balance: number; required: number }
> {
  const ts = nowSec();
  const refId = `redeem:${input.userId}:${input.idempotencyKey}`;
  const orderId = `ord_${crypto.randomUUID().replace(/-/g, "").slice(0, 18)}`;
  const ledgerId = `led_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  const syncMojiReading = async (tier: string) => {
    if (input.productCode === "moji" && env.WISHES && isPaidTier(tier)) {
      await readingLedger(env.WISHES, input.userId, {
        kind: "membership",
        active: true,
        tier,
      }).catch(() => undefined);
    }
  };

  try {
    const existingLedger = await env.DB.prepare(
      "SELECT id FROM lilyco_wallet_ledger WHERE ref_id=?",
    )
      .bind(refId)
      .first<{ id: string }>();

    if (existingLedger) {
      const snap = await getUnifiedWalletState(env, input.userId);
      const ent = snap.entitlements[input.productCode];
      return {
        ok: true,
        storage: "supabase",
        duplicated: true,
        orderId: snap.orders[0]?.id ?? orderId,
        productCode: input.productCode,
        skuCode: input.sku.skuCode,
        tier: ent.tier,
        expiresAt: ent.expiresAt,
        paidBalance: snap.paidBalance,
        bonusBalance: snap.bonusBalance,
        balance: snap.balance,
      };
    }

    await env.DB.prepare(
      "INSERT INTO lilyco_wallets(user_id, paid_balance, bonus_balance, updated_at) VALUES(?, 0, 0, ?) ON CONFLICT(user_id) DO NOTHING",
    )
      .bind(input.userId, ts)
      .run();

    const walletRow = await env.DB.prepare(
      "SELECT paid_balance, bonus_balance FROM lilyco_wallets WHERE user_id=?",
    )
      .bind(input.userId)
      .first<{ paid_balance: number | string; bonus_balance: number | string }>();

    const paidBalance = Number(walletRow?.paid_balance ?? 0);
    const bonusBalance = Number(walletRow?.bonus_balance ?? 0);
    const total = paidBalance + bonusBalance;
    if (total < input.sku.pointsCost) {
      return { ok: false, code: "insufficient_points", balance: total, required: input.sku.pointsCost };
    }

    // Consume bonus points first, then paid points.
    const bonusSpent = Math.min(bonusBalance, input.sku.pointsCost);
    const paidSpent = input.sku.pointsCost - bonusSpent;
    const nextPaid = paidBalance - paidSpent;
    const nextBonus = bonusBalance - bonusSpent;
    const balanceAfter = nextPaid + nextBonus;

    const currentEnt = await env.DB.prepare(
      "SELECT tier, expires_at FROM lilyco_entitlements WHERE user_id=? AND product_code=?",
    )
      .bind(input.userId, input.productCode)
      .first<{ tier: string; expires_at: number | string }>();

    const currentExpiry = Number(currentEnt?.expires_at ?? 0);
    const baseTime = currentEnt?.tier === input.sku.tier && currentExpiry > ts ? currentExpiry : ts;
    const nextExpiry = baseTime + input.sku.durationDays * 86400;

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE lilyco_wallets SET paid_balance=?, bonus_balance=?, updated_at=? WHERE user_id=?",
      ).bind(nextPaid, nextBonus, ts, input.userId),
      env.DB.prepare(
        "INSERT INTO lilyco_wallet_ledger(id, user_id, kind, paid_delta, bonus_delta, balance_after, ref_type, ref_id, note, created_at) VALUES(?, ?, 'redeem', ?, ?, ?, 'order', ?, ?, ?)",
      ).bind(
        ledgerId,
        input.userId,
        -paidSpent,
        -bonusSpent,
        balanceAfter,
        refId,
        `兑换 ${input.sku.name}（${input.productCode} · ${input.sku.durationDays} 天）`,
        ts,
      ),
      env.DB.prepare(
        "INSERT INTO lilyco_orders(id, user_id, product_code, sku_code, tier, points_spent, duration_days, status, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'fulfilled', ?)",
      ).bind(
        orderId,
        input.userId,
        input.productCode,
        input.sku.skuCode,
        input.sku.tier,
        input.sku.pointsCost,
        input.sku.durationDays,
        ts,
      ),
      env.DB.prepare(
        "INSERT INTO lilyco_entitlements(user_id, product_code, tier, expires_at, updated_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(user_id, product_code) DO UPDATE SET tier=excluded.tier, expires_at=excluded.expires_at, updated_at=excluded.updated_at",
      ).bind(input.userId, input.productCode, input.sku.tier, nextExpiry, ts),
    ]);

    await syncMojiReading(input.sku.tier);

    return {
      ok: true,
      storage: "supabase",
      duplicated: false,
      orderId,
      productCode: input.productCode,
      skuCode: input.sku.skuCode,
      tier: input.sku.tier,
      expiresAt: nextExpiry,
      paidBalance: nextPaid,
      bonusBalance: nextBonus,
      balance: balanceAfter,
    };
  } catch (err) {
    if (!isMissingTableError(err)) throw err;
    const outcome = await mutateR2Unified<
      | {
          ok: true;
          duplicated: boolean;
          orderId: string;
          tier: string;
          expiresAt: number;
          paidBalance: number;
          bonusBalance: number;
          balance: number;
        }
      | { ok: false; code: "insufficient_points"; balance: number; required: number }
    >(env.WISHES, input.userId, (state) => {
      if (state.refIds[refId]) {
        const ent = state.entitlements[input.productCode];
        return {
          changed: false,
          result: {
            ok: true,
            duplicated: true,
            orderId: state.refIds[refId],
            tier: ent.tier,
            expiresAt: ent.expiresAt,
            paidBalance: state.paidBalance,
            bonusBalance: state.bonusBalance,
            balance: state.paidBalance + state.bonusBalance,
          },
        };
      }
      const total = state.paidBalance + state.bonusBalance;
      if (total < input.sku.pointsCost) {
        return {
          changed: false,
          result: { ok: false, code: "insufficient_points", balance: total, required: input.sku.pointsCost },
        };
      }
      const bonusSpent = Math.min(state.bonusBalance, input.sku.pointsCost);
      const paidSpent = input.sku.pointsCost - bonusSpent;
      state.bonusBalance -= bonusSpent;
      state.paidBalance -= paidSpent;
      const balanceAfter = state.paidBalance + state.bonusBalance;

      const cur = state.entitlements[input.productCode];
      const baseTime = cur?.tier === input.sku.tier && (cur?.expiresAt ?? 0) > ts ? cur.expiresAt : ts;
      const nextExpiry = baseTime + input.sku.durationDays * 86400;
      state.entitlements[input.productCode] = {
        productCode: input.productCode,
        tier: input.sku.tier,
        active: true,
        expiresAt: nextExpiry,
        updatedAt: ts,
      };
      state.refIds[refId] = orderId;
      state.orders.unshift({
        id: orderId,
        productCode: input.productCode,
        skuCode: input.sku.skuCode,
        tier: input.sku.tier,
        pointsSpent: input.sku.pointsCost,
        durationDays: input.sku.durationDays,
        status: "fulfilled",
        createdAt: ts,
      });
      state.orders = state.orders.slice(0, 100);
      state.ledger.unshift({
        id: ledgerId,
        kind: "redeem",
        paidDelta: -paidSpent,
        bonusDelta: -bonusSpent,
        balanceAfter,
        refType: "order",
        refId,
        note: `兑换 ${input.sku.name}（${input.productCode} · ${input.sku.durationDays} 天）`,
        createdAt: ts,
      });
      state.ledger = state.ledger.slice(0, 100);

      return {
        changed: true,
        result: {
          ok: true,
          duplicated: false,
          orderId,
          tier: input.sku.tier,
          expiresAt: nextExpiry,
          paidBalance: state.paidBalance,
          bonusBalance: state.bonusBalance,
          balance: balanceAfter,
        },
      };
    });

    if (!outcome.ok) return outcome;
    await syncMojiReading(input.sku.tier);
    return {
      ...outcome,
      storage: "r2_pending_migration",
      productCode: input.productCode,
      skuCode: input.sku.skuCode,
    };
  }
}

// --- Pure JS RFC 1321 MD5 for Afdian OpenAPI signing in Cloudflare Workers ---

function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const padLen = ((56 - ((bytes.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(bytes.length + 1 + padLen + 8);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, bitLen >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  for (let offset = 0; offset < buf.length; offset += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(offset + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      const sum = (A + F + K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + ((sum << s[i]) | (sum >>> (32 - s[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true);
  odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true);
  odv.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

type AfdianOrder = {
  out_trade_no: string;
  remark?: string;
  total_amount?: string;
  status?: number;
  custom_order_id?: string;
};

async function queryAfdianOrder(
  env: UnifiedWalletEnv,
  outTradeNo?: string,
): Promise<AfdianOrder[]> {
  const userId = env.AFDIAN_USER_ID?.trim();
  const token = env.AFDIAN_TOKEN?.trim();
  if (!userId || !token) return [];
  const ts = nowSec();
  const paramsObj: Record<string, unknown> = outTradeNo ? { out_trade_no: outTradeNo } : { page: 1 };
  const params = JSON.stringify(paramsObj);
  const sign = md5Hex(`${token}params${params}ts${ts}user_id${userId}`);
  const res = await fetch("https://afdian.com/api/open/query-order", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: userId, params, ts, sign }),
  });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => null)) as { ec?: number; data?: { list?: AfdianOrder[] } } | null;
  return data?.ec === 200 && Array.isArray(data.data?.list) ? data.data.list : [];
}

const ALLOWED_WALLET_ORIGINS = new Set([
  "https://moji.lilyco42.top",
  "https://lilyco42.top",
  "https://cutout.lilyco42.top",
  "https://lain42.top",
  "https://dev.lain42.top",
  "https://moji-1cx.pages.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://127.0.0.1:8788",
]);

function isAllowedWalletOrigin(requestUrl: string, origin: string | undefined): boolean {
  if (!origin) return sameMojiOrigin(requestUrl, origin);
  if (ALLOWED_WALLET_ORIGINS.has(origin)) return true;
  return sameMojiOrigin(requestUrl, origin);
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function extractLegacyToken(raw: string): string {
  const trimmed = raw.trim();
  const match = /\/sub\/([A-Za-z0-9_-]{8,128})/.exec(trimmed);
  if (match) return match[1];
  return /^[A-Za-z0-9_-]{8,128}$/.test(trimmed) ? trimmed : "";
}

// --- Hono Router mounted at /api/wallet ---

export function unifiedWalletRoutes() {
  const router = new Hono<{ Bindings: UnifiedWalletEnv }>();

  router.onError((err, c) => {
    const code =
      typeof err === "object" && err && "code" in err
        ? String((err as { code?: unknown }).code)
        : "wallet_error";
    const msg = err instanceof Error ? err.message : String(err ?? "unknown");
    return c.json({ error: `钱包操作失败（${code}）`, detail: msg.slice(0, 200) }, 500);
  });

  router.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (origin && ALLOWED_WALLET_ORIGINS.has(origin)) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
      c.header("Vary", "Origin");
    }
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204);
    }
    c.header("Cache-Control", "no-store");
    await next();
  });

  // Public catalog of independent products + unified top-up packs
  router.get("/catalog", (c) => {
    const central = c.env.LILYCO_CENTRAL_BILLING !== "0";
    return c.json({
      currency: catalog.currency,
      pointsPerCny: catalog.pointsPerCny,
      topupPacks: central ? [] : catalog.topupPacks,
      products: catalog.products,
      payments: central ? { walletUrl, afdianConfigured: false, afdianCheckoutBase: null } : {
        afdianConfigured: Boolean(c.env.AFDIAN_USER_ID && c.env.AFDIAN_TOKEN),
        afdianCheckoutBase: c.env.AFDIAN_PLAN_URL || (c.env.AFDIAN_CREATOR_SLUG ? `https://afdian.com/a/${c.env.AFDIAN_CREATOR_SLUG}` : null),
      },
    });
  });

  // Authenticated unified wallet overview (balance + all product entitlements + orders + ledger)
  router.get("/me", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录统一账号" }, 401);
    const snapshot = await getUnifiedWalletState(c.env, user.id);
    return c.json({
      user: { id: user.id, username: user.username },
      ...snapshot,
      payments: c.env.LILYCO_CENTRAL_BILLING !== "0" ? { walletUrl, afdianConfigured: false, afdianCheckoutBase: null } : {
        afdianConfigured: Boolean(c.env.AFDIAN_USER_ID && c.env.AFDIAN_TOKEN),
      },
    });
  });

  // Cross-site product entitlement check (moji / cutout / proxy)
  router.get("/entitlement/:product", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录统一账号" }, 401);
    const product = c.req.param("product");
    if (!PRODUCTS.includes(product as ProductCode)) {
      return c.json({ error: "未知产品代码" }, 400);
    }
    const snapshot = await getUnifiedWalletState(c.env, user.id);
    return c.json({
      userId: user.id,
      storage: snapshot.storage,
      entitlement: snapshot.entitlements[product as ProductCode],
    });
  });

  // Redeem any independent product SKU using unified points
  router.post(
    "/redeem",
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      if (!isAllowedWalletOrigin(c.req.url, c.req.header("origin"))) {
        return c.json({ error: "拒绝跨站请求" }, 403);
      }
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录统一账号" }, 401);
      const body = (await c.req.json().catch(() => null)) as {
        productCode?: string;
        skuCode?: string;
        idempotencyKey?: string;
      } | null;

      const productCode = String(body?.productCode ?? "moji").trim().toLowerCase();
      const skuCode = String(body?.skuCode ?? "").trim().toLowerCase();
      const found = findCatalogSku(productCode, skuCode);
      if (!found) return c.json({ error: "商品 SKU 不存在" }, 400);

      const idempotencyKey =
        typeof body?.idempotencyKey === "string" && body.idempotencyKey.trim().length >= 8
          ? body.idempotencyKey.trim().slice(0, 80)
          : `${productCode}-${skuCode}-${crypto.randomUUID().slice(0, 12)}`;

      const result = await redeemEcosystemSku(c.env, {
        userId: user.id,
        productCode: found.productCode,
        sku: found.sku,
        idempotencyKey,
      });

      if (!result.ok) {
        return c.json(
          {
            error: `统一积分不足：当前 ${result.balance} 积分，需要 ${result.required} 积分`,
            code: result.code,
            balance: result.balance,
            required: result.required,
          },
          402,
        );
      }

      return c.json(result);
    },
  );

  // One-time idempotent migration of legacy lilyco42.top VPS wallet balance into unified Supabase wallet
  router.post(
    "/migrate-legacy",
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      if (!isAllowedWalletOrigin(c.req.url, c.req.header("origin"))) {
        return c.json({ error: "拒绝跨站请求" }, 403);
      }
      if (c.env.LILYCO_CENTRAL_BILLING !== "0") {
        return c.json({ error: "请使用 Lilyco 钱包，墨页旧积分可继续使用", walletUrl }, 409);
      }
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录统一账号" }, 401);

      const body = (await c.req.json().catch(() => null)) as { legacyToken?: string } | null;
      const token = extractLegacyToken(String(body?.legacyToken ?? ""));
      if (!token) {
        return c.json({ error: "请粘贴有效的 lilyco42.top 订阅链接或 sub_ 令牌" }, 400);
      }

      const upstream = await fetch("https://lilyco42.top/wallet-api/balance", {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      }).catch(() => null);

      if (!upstream || !upstream.ok) {
        return c.json({ error: "无法核验 lilyco42.top 历史钱包，请检查订阅链接是否正确" }, 400);
      }

      const parsed = (await upstream.json().catch(() => null)) as {
        ok?: boolean;
        data?: { balance?: number; paid_balance?: number; bonus_balance?: number };
      } | null;

      if (!parsed?.ok || !parsed.data) {
        return c.json({ error: "历史钱包返回数据异常" }, 502);
      }

      const paidBalance = Math.max(0, Math.trunc(Number(parsed.data.paid_balance ?? 0)));
      const bonusBalance = Math.max(0, Math.trunc(Number(parsed.data.bonus_balance ?? 0)));
      if (paidBalance + bonusBalance <= 0) {
        return c.json({ error: "该 lilyco42.top 账户当前可迁移积分为 0" }, 400);
      }

      const tokenHash = await sha256Hex(token);
      const refId = `legacy-vps:${tokenHash.slice(0, 24)}`;

      const result = await creditUnifiedWallet(c.env, {
        userId: user.id,
        paidDelta: paidBalance,
        bonusDelta: bonusBalance,
        kind: "migrate",
        refType: "legacy_vps",
        refId,
        note: `从 lilyco42.top 历史钱包一次性迁移（实付 ${paidBalance} / 赠送 ${bonusBalance}）`,
      });

      return c.json({
        ok: true,
        migratedPaid: result.duplicated ? 0 : paidBalance,
        migratedBonus: result.duplicated ? 0 : bonusBalance,
        ...result,
      });
    },
  );

  // Create a serverless Afdian top-up intent
  router.post(
    "/topup/afdian",
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      if (!isAllowedWalletOrigin(c.req.url, c.req.header("origin"))) {
        return c.json({ error: "拒绝跨站请求" }, 403);
      }
      if (c.env.LILYCO_CENTRAL_BILLING !== "0") {
        return c.json({ error: "请使用 Lilyco 钱包，墨页旧积分可继续使用", walletUrl }, 409);
      }
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录统一账号" }, 401);

      const body = (await c.req.json().catch(() => null)) as { packId?: string } | null;
      const pack = catalog.topupPacks.find((p) => p.id === body?.packId) ?? catalog.topupPacks[0];
      const intentId = `L42-${user.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8)}-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`.toUpperCase();
      const ts = nowSec();
      const base =
        c.env.AFDIAN_PLAN_URL?.trim() ||
        (c.env.AFDIAN_CREATOR_SLUG?.trim() ? `https://afdian.com/a/${c.env.AFDIAN_CREATOR_SLUG.trim()}` : walletUrl);
      const sep = base.includes("?") ? "&" : "?";
      const checkoutUrl = `${base}${sep}custom_order_id=${encodeURIComponent(intentId)}&remark=${encodeURIComponent(intentId)}`;

      try {
        await c.env.DB.prepare(
          "INSERT INTO lilyco_payment_intents(id, user_id, provider, amount_fen, points_credit, status, checkout_url, created_at) VALUES(?, ?, 'afdian', ?, ?, 'pending', ?, ?)",
        )
          .bind(intentId, user.id, pack.cny * 100, pack.points, checkoutUrl, ts)
          .run();
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
      }

      return c.json({
        ok: true,
        intentId,
        remark: intentId,
        cny: pack.cny,
        points: pack.points,
        checkoutUrl,
        afdianConfigured: Boolean(c.env.AFDIAN_USER_ID && c.env.AFDIAN_TOKEN),
      });
    },
  );

  // Actively check & settle an Afdian top-up order via Afdian OpenAPI
  router.post(
    "/topup/afdian/check",
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      if (!isAllowedWalletOrigin(c.req.url, c.req.header("origin"))) {
        return c.json({ error: "拒绝跨站请求" }, 403);
      }
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录统一账号" }, 401);
      if (!c.env.AFDIAN_USER_ID || !c.env.AFDIAN_TOKEN) {
        return c.json({ error: "站点尚未配置 AFDIAN_USER_ID / AFDIAN_TOKEN 密钥" }, 503);
      }

      const body = (await c.req.json().catch(() => null)) as { intentId?: string; outTradeNo?: string } | null;
      const intentId = typeof body?.intentId === "string" ? body.intentId.trim() : "";
      const outTradeNo = typeof body?.outTradeNo === "string" ? body.outTradeNo.trim() : "";
      if (!intentId && !outTradeNo) return c.json({ error: "缺少订单号或备注码" }, 400);

      const orders = await queryAfdianOrder(c.env, outTradeNo || undefined);
      const matched = orders.find(
        (o) =>
          o.status === 2 &&
          ((outTradeNo && o.out_trade_no === outTradeNo) ||
            (intentId && (o.remark?.includes(intentId) || o.custom_order_id === intentId))),
      );

      if (!matched) {
        return c.json({ ok: true, status: "pending", message: "尚未查询到已支付的爱发电订单，请稍后重试" });
      }

      const amountCny = Number(matched.total_amount ?? 0);
      const pointsCredit = Math.max(0, Math.round(amountCny * catalog.pointsPerCny));
      if (pointsCredit <= 0) {
        return c.json({ error: "订单金额无效" }, 400);
      }

      const credited = await creditUnifiedWallet(c.env, {
        userId: user.id,
        paidDelta: pointsCredit,
        kind: "topup",
        refType: "afdian",
        refId: `afdian:${matched.out_trade_no}`,
        note: `爱发电充值 ¥${amountCny.toFixed(2)}（单号 ${matched.out_trade_no}）`,
      });

      if (intentId) {
        await c.env.DB.prepare(
          "UPDATE lilyco_payment_intents SET status='paid', external_order_no=?, paid_at=? WHERE id=? AND user_id=?",
        )
          .bind(matched.out_trade_no, nowSec(), intentId, user.id)
          .run()
          .catch(() => undefined);
      }

      return c.json({
        ok: true,
        status: "paid",
        outTradeNo: matched.out_trade_no,
        pointsCredited: pointsCredit,
        ...credited,
      });
    },
  );

  // Serverless Afdian webhook callback (zero-trust: verifies order against Afdian OpenAPI before crediting)
  router.post(
    "/webhooks/afdian",
    bodyLimit({ maxSize: 16384, onError: (c) => c.json({ ec: 413, em: "too large" }, 413) }),
    async (c) => {
      const payload = (await c.req.json().catch(() => null)) as {
        data?: { type?: string; order?: AfdianOrder };
      } | null;
      const incoming = payload?.data?.order;
      if (!incoming?.out_trade_no) return c.json({ ec: 200, em: "" });

      // Always verify with Afdian OpenAPI when configured (never trust unverified webhook body).
      const verifiedList = await queryAfdianOrder(c.env, incoming.out_trade_no);
      const verified = verifiedList.find((o) => o.out_trade_no === incoming.out_trade_no && o.status === 2);
      if (!verified) return c.json({ ec: 200, em: "" });

      const remark = (verified.custom_order_id || verified.remark || "").trim();
      if (!remark) return c.json({ ec: 200, em: "" });

      try {
        const intent = await c.env.DB.prepare(
          "SELECT id, user_id FROM lilyco_payment_intents WHERE id=?",
        )
          .bind(remark)
          .first<{ id: string; user_id: string }>();

        if (intent) {
          const amountCny = Number(verified.total_amount ?? 0);
          const pointsCredit = Math.max(0, Math.round(amountCny * catalog.pointsPerCny));
          if (pointsCredit > 0) {
            await creditUnifiedWallet(c.env, {
              userId: intent.user_id,
              paidDelta: pointsCredit,
              kind: "topup",
              refType: "afdian",
              refId: `afdian:${verified.out_trade_no}`,
              note: `爱发电自动回调入账 ¥${amountCny.toFixed(2)}`,
            });
            await c.env.DB.prepare(
              "UPDATE lilyco_payment_intents SET status='paid', external_order_no=?, paid_at=? WHERE id=?",
            )
              .bind(verified.out_trade_no, nowSec(), intent.id)
              .run();
          }
        }
      } catch (err) {
        if (!isMissingTableError(err)) throw err;
      }

      return c.json({ ec: 200, em: "" });
    },
  );

  return router;
}
