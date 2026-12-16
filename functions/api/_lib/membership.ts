import { membershipsUrl } from "../../../shared/billing";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import rules from "../../../shared/reading.json" with { type: "json" };
import tiers from "../../../shared/membership-tiers.json" with { type: "json" };
import { getSocialUser } from "./social-auth";
import { sameMojiOrigin } from "./same-origin";
import { Exhausted, isPaidTier, ledger } from "./reading";
import { grant } from "./page-grant";

type Env = {
  DB: D1Database;
  WISHES: R2Bucket;
  BOOKS: R2Bucket;
  ASSETS: Fetcher;
  MOJI_MODERATION_ENABLED?: string;
  LILYCO_RECEIPT_SECRET?: string;
  LILYCO_STUDIO_RECEIPT_SECRET?: string;
};

type ShareRecord = {
  token: string;
  workId: string;
  title: string;
  cover?: string;
  inviterId: string;
  inviterName: string;
  createdAt: number;
  expiresAt: number;
};

type DevKeyIndexRecord = {
  userId: string;
  prefix: string;
  createdAt: number;
};

type UserDevKeyMeta = {
  hash: string;
  prefix: string;
  createdAt: number;
};

type WalletLedgerEntry = {
  id: string;
  delta: number;
  kind: "redeem" | "credit" | "adjust";
  note: string;
  createdAt: number;
};

type WalletOrderEntry = {
  orderId: string;
  tier: "go" | "plus" | "pro";
  pointsCost: number;
  createdAt: number;
};

type ServerlessWallet = {
  paidPoints: number;
  ledger: WalletLedgerEntry[];
  orders: WalletOrderEntry[];
  idempotencyKeys: Record<string, string>;
};

const emptyWallet = (): ServerlessWallet => ({
  paidPoints: 0,
  ledger: [],
  orders: [],
  idempotencyKeys: {},
});

export async function readServerlessWallet(
  bucket: R2Bucket,
  userId: string,
): Promise<ServerlessWallet> {
  const obj = await bucket.get("wallet/v1/" + encodeURIComponent(userId));
  if (!obj) return emptyWallet();
  const parsed = await obj.json<Partial<ServerlessWallet>>().catch(() => null);
  return {
    paidPoints: Number(parsed?.paidPoints) || 0,
    ledger: Array.isArray(parsed?.ledger) ? parsed.ledger : [],
    orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
    idempotencyKeys:
      parsed?.idempotencyKeys && typeof parsed.idempotencyKeys === "object"
        ? parsed.idempotencyKeys
        : {},
  };
}

export async function mutateServerlessWallet<T>(
  bucket: R2Bucket,
  userId: string,
  fn: (wallet: ServerlessWallet) => { changed: boolean; result: T },
): Promise<T> {
  const key = "wallet/v1/" + encodeURIComponent(userId);
  for (let attempt = 0; attempt < 6; attempt++) {
    const obj = await bucket.get(key);
    const current: ServerlessWallet = obj
      ? {
          ...emptyWallet(),
          ...((await obj.json<Partial<ServerlessWallet>>().catch(() => ({}))) ?? {}),
        }
      : emptyWallet();
    const { changed, result } = fn(current);
    if (!changed) return result;
    const onlyIf = obj ? { etagMatches: obj.etag } : { etagDoesNotMatch: "*" };
    if (await bucket.put(key, JSON.stringify(current), { onlyIf })) return result;
    await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
  }
  throw new Error("wallet_conflict");
}

type LocalBook = {
  id: string;
  title?: string;
  cover?: string;
  chapters: { id: string; title?: string; pages: string[] }[];
};

const SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WORK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
const SHARE_TOKEN_RE = /^sh_[a-z0-9]{20,40}$/;
const API_KEY_RE = /^moji_live_[a-f0-9]{32}$/;

function randomHex(bytes: number): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

type VerifiedReceipt = {
  order_id: string;
  sku: string;
  product: string;
  tier: "go" | "plus" | "pro";
  duration_days: number;
  expires_at: number;
};

async function verifySignedReceipt(receipt: string, secret: string): Promise<VerifiedReceipt | null> {
  const parts = receipt.trim().split(".");
  if (parts.length !== 2) return null;
  const [encodedPayload, encodedSig] = parts;
  if (!encodedPayload || !encodedSig || encodedPayload.length > 2048 || encodedSig.length > 128) {
    return null;
  }
  const sigBytes = fromBase64Url(encodedSig);
  if (!sigBytes || sigBytes.length !== 32) return null;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    new TextEncoder().encode(encodedPayload),
  );
  if (!ok) return null;

  const payloadBytes = fromBase64Url(encodedPayload);
  if (!payloadBytes) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const orderId = typeof parsed.order_id === "string" ? parsed.order_id : "";
  const sku = typeof parsed.sku === "string" ? parsed.sku : "";
  const product = typeof parsed.product === "string" ? parsed.product : "";
  const tier = parsed.tier;
  const durationDays = Number(parsed.duration_days);
  const expiresAt = Number(parsed.expires_at);
  if (
    !/^ECO-[a-f0-9]{32}$/.test(orderId) ||
    product !== "moji" ||
    !isPaidTier(tier) ||
    !Number.isSafeInteger(durationDays) || !(durationDays > 0 && durationDays <= 365) ||
    !(expiresAt > Math.floor(Date.now() / 1000))
  ) {
    return null;
  }
  return {
    order_id: orderId,
    sku,
    product,
    tier,
    duration_days: durationDays,
    expires_at: expiresAt,
  };
}

export async function resolveSharePreview(
  env: Pick<Env, "WISHES" | "ASSETS">,
  requestUrl: string,
  token: string,
) {
  if (!SHARE_TOKEN_RE.test(token)) return null;
  const obj = await env.WISHES.get("share/v1/" + token);
  if (!obj) return null;
  const record = await obj.json<ShareRecord>().catch(() => null);
  if (!record || record.expiresAt <= Date.now()) return null;

  // Try loading Chapter 1 of local CC readable work (guest preview strictly scoped to chapters[0])
  let chapter1: { id: string; title: string; pages: string[] } | null = null;
  const catalogRes = await env.ASSETS.fetch(
    new Request(new URL("/search/reader/" + encodeURIComponent(record.workId) + ".json", requestUrl)),
  ).catch(() => null);

  if (catalogRes && catalogRes.ok) {
    const book = await catalogRes.json<LocalBook>().catch(() => null);
    const first = book?.chapters?.[0];
    if (book && first && Array.isArray(first.pages) && first.pages.length > 0) {
      const paths: string[] = [];
      for (const src of first.pages) {
        try {
          const parsed = new URL(src);
          if (parsed.origin === "https://media.lilyco42.top" && parsed.pathname.startsWith("/pages/")) {
            paths.push(parsed.pathname);
          }
        } catch {
          // skip malformed page URL
        }
      }
      if (paths.length > 0) {
        const grantedPages = (await grant(env.WISHES, "share:" + token, paths)).map(
          (pageUrl) => `${pageUrl}&share=${encodeURIComponent(token)}`,
        );
        chapter1 = {
          id: first.id,
          title: first.title || "第 1 章",
          pages: grantedPages,
        };
      }
    }
  }

  return {
    token: record.token,
    workId: record.workId,
    title: record.title,
    cover: record.cover ?? "",
    inviterName: record.inviterName,
    expiresAt: record.expiresAt,
    chapter1,
  };
}

export function membershipRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    if (c.req.method !== "GET" && !sameMojiOrigin(c.req.url, c.req.header("origin"))) {
      return c.json({ error: "仅接受站内操作" }, 403);
    }
    await next();
  });

  app.get("/wallet", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录" }, 401);
    const [wallet, quota] = await Promise.all([
      readServerlessWallet(c.env.WISHES, user.id),
      ledger(c.env.WISHES, user.id, { kind: "status" }),
    ]);
    return c.json({
      ok: true,
      paidPoints: wallet.paidPoints,
      tier: quota.tier,
      member: quota.member,
      memberUntil: quota.memberUntil,
      dailyWorks: quota.total,
      sharesUsed: quota.sharesUsed,
      sharesLimit: quota.sharesLimit,
      apiUsed: quota.apiUsed,
      apiLimit: quota.apiLimit,
      orders: wallet.orders.slice(0, 20),
      ledger: wallet.ledger.slice(0, 30),
    });
  });

  app.post(
    "/redeem",
    bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录墨页账号" }, 401);
      const body = (await c.req.json().catch(() => null)) as {
        tier?: unknown;
        idempotencyKey?: unknown;
      } | null;
      if (!isPaidTier(body?.tier)) {
        return c.json({ error: "无效的会员档位（仅支持 go / plus / pro）" }, 400);
      }
      const tier = body.tier;
      const spec = tiers[tier];
      const pointsCost = Math.round(spec.priceCny * 10);
      const idem =
        typeof body?.idempotencyKey === "string" &&
        body.idempotencyKey.trim().length > 0 &&
        body.idempotencyKey.trim().length <= 80
          ? body.idempotencyKey.trim()
          : undefined;

      type RedeemOutcome =
        | { ok: true; order: WalletOrderEntry; paidPoints: number; replayed: boolean }
        | { ok: false; required: number; available: number };

      const outcome = await mutateServerlessWallet<RedeemOutcome>(
        c.env.WISHES,
        user.id,
        (wallet) => {
          if (idem && wallet.idempotencyKeys[idem]) {
            const existingOrderId = wallet.idempotencyKeys[idem];
            const existingOrder = wallet.orders.find((o) => o.orderId === existingOrderId);
            if (existingOrder) {
              return {
                changed: false,
                result: { ok: true, order: existingOrder, paidPoints: wallet.paidPoints, replayed: true },
              };
            }
          }
          if (wallet.paidPoints < pointsCost) {
            return {
              changed: false,
              result: { ok: false, required: pointsCost, available: wallet.paidPoints },
            };
          }
          const now = Date.now();
          const orderId = "MOJI-" + randomHex(8).toUpperCase();
          const order: WalletOrderEntry = { orderId, tier, pointsCost, createdAt: now };
          wallet.paidPoints -= pointsCost;
          wallet.orders = [order, ...wallet.orders].slice(0, 50);
          wallet.ledger = [
            {
              id: orderId,
              delta: -pointsCost,
              kind: "redeem" as const,
              note: `兑换墨页 ${spec.name} 会员（${rules.membershipDays} 天）`,
              createdAt: now,
            },
            ...wallet.ledger,
          ].slice(0, 80);
          if (idem) wallet.idempotencyKeys[idem] = orderId;
          return {
            changed: true,
            result: { ok: true, order, paidPoints: wallet.paidPoints, replayed: false },
          };
        },
      );

      if (!outcome.ok) {
        return c.json(
          {
            ok: false,
            error: `实付积分不足：需要 ${outcome.required} 积分，当前余额 ${outcome.available} 积分。请先前往 lilyco42.top 充值积分。`,
            required: outcome.required,
            available: outcome.available,
          },
          402,
        );
      }

      const quota = await ledger(c.env.WISHES, user.id, {
        kind: "membership",
        active: true,
        tier,
      });
      return c.json({
        ok: true,
        order: outcome.order,
        paidPoints: outcome.paidPoints,
        replayed: outcome.replayed,
        quota,
      });
    },
  );

  app.get("/plans", (c) => {
    return c.json({
      ok: true,
      shopUrl: membershipsUrl,
      accountUrl: "https://account.lilyco42.top",
      pointsPerCny: 10,
      membershipDays: rules.membershipDays,
      tiers: Object.values(tiers),
      developerApi: {
        baseUrl: new URL(c.req.url).origin + "/api/v1/manga",
        openapiUrl: new URL(c.req.url).origin + "/api/v1/manga/openapi.json",
        authHeader: "Authorization: Bearer moji_live_<your_key>",
      },
    });
  });

  app.post(
    "/fulfill",
    bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "凭证过大" }, 413) }),
    async (c) => {
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录墨页账号再激活会员凭证" }, 401);
      const secrets = [c.env.LILYCO_STUDIO_RECEIPT_SECRET, c.env.LILYCO_RECEIPT_SECRET]
        .map(value => value?.trim() || "").filter(value => value.length >= 16);
      if (!secrets.length) {
        return c.json({ error: "站点尚未配置 LILYCO_RECEIPT_SECRET，请联系管理员" }, 503);
      }
      const body = (await c.req.json().catch(() => null)) as { receipt?: unknown; expectedUserId?: unknown } | null;
      if (body?.expectedUserId !== undefined && body.expectedUserId !== user.id) {
        return c.json({ error: "登录账号已变化，请刷新页面后确认" }, 409);
      }
      const receipt = typeof body?.receipt === "string" ? body.receipt.trim() : "";
      if (!receipt) return c.json({ error: "请提供兑换凭证" }, 400);

      let verified: VerifiedReceipt | null = null;
      for (const secret of secrets) {
        verified = await verifySignedReceipt(receipt, secret);
        if (verified) break;
      }
      if (!verified) return c.json({ error: "兑换凭证无效、已过期或签名校验失败" }, 400);

      const orderKey = "order/v1/" + verified.order_id;
      const record = { orderId: verified.order_id, userId: user.id, sku: verified.sku, tier: verified.tier };
      const existing = await c.env.WISHES.get(orderKey);
      if (existing) {
        const prev = await existing.json<{ userId?: string; pending?: boolean }>().catch(() => null);
        if (prev?.userId !== user.id) return c.json({ error: "该兑换凭证已被其他账号核销" }, 409);
        if (!prev.pending) {
          const quota = await ledger(c.env.WISHES, user.id, { kind: "status" });
          return c.json({ ok: true, alreadyFulfilled: true, tier: verified.tier, quota });
        }
      } else {
        const claimed = await c.env.WISHES.put(orderKey, JSON.stringify({ ...record, pending: true }),
          { onlyIf: { etagDoesNotMatch: "*" } });
        if (!claimed) return c.json({ error: "该兑换凭证正在处理，请稍后重试" }, 409);
      }
      // A retry by the same account can finish an interrupted claim without adding days twice.
      const quota = await ledger(c.env.WISHES, user.id, {
        kind: "receipt", order: verified.order_id, tier: verified.tier,
        days: verified.duration_days, expires: verified.expires_at * 1000,
      });
      await c.env.WISHES.put(orderKey, JSON.stringify({ ...record, fulfilledAt: Date.now() }));
      return c.json({ ok: true, alreadyFulfilled: false, tier: verified.tier, quota });
    },
  );

  app.get("/share/:token", async (c) => {
    const token = c.req.param("token");
    const preview = await resolveSharePreview(c.env, c.req.url, token);
    if (!preview) return c.json({ error: "推荐试读链接已失效或不存在" }, 404);
    return c.json({ ok: true, preview });
  });

  app.post(
    "/share",
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ error: "请求体过大" }, 413) }),
    async (c) => {
      const user = await getSocialUser(c);
      if (!user) return c.json({ error: "请先登录墨页账号" }, 401);
      const body = (await c.req.json().catch(() => null)) as {
        workId?: unknown;
        title?: unknown;
        cover?: unknown;
      } | null;
      const workId = typeof body?.workId === "string" ? body.workId.trim() : "";
      const title =
        typeof body?.title === "string" && body.title.trim()
          ? body.title.trim().slice(0, 140)
          : workId;
      const cover =
        typeof body?.cover === "string" && body.cover.trim().length <= 320
          ? body.cover.trim()
          : undefined;
      if (!workId || !WORK_ID_RE.test(workId)) {
        return c.json({ error: "作品编号无效" }, 400);
      }

      let quota;
      try {
        quota = await ledger(c.env.WISHES, user.id, { kind: "share" });
      } catch (err) {
        if (err instanceof Exhausted) {
          return c.json(
            {
              error:
                "跨平台免注册推荐链接仅限 Go / Plus / Pro 会员使用，或今日推荐名额已用完。",
            },
            403,
          );
        }
        return c.json({ error: "暂时无法生成推荐链接，请稍后重试" }, 503);
      }

      const token = "sh_" + randomHex(12);
      const now = Date.now();
      const record: ShareRecord = {
        token,
        workId,
        title,
        cover,
        inviterId: user.id,
        inviterName: user.username,
        createdAt: now,
        expiresAt: now + SHARE_TTL_MS,
      };
      await c.env.WISHES.put("share/v1/" + token, JSON.stringify(record));

      const shareUrl = `${new URL(c.req.url).origin}/#/share/${token}`;
      const copyText = `我在墨页发现了一部好看的漫画《${title}》，点击我的会员推荐链接免注册直接试读第 1 章：${shareUrl}`;
      return c.json({ ok: true, token, shareUrl, copyText, expiresAt: record.expiresAt, quota }, 201);
    },
  );

  app.get("/dev-keys", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录" }, 401);
    const [quota, metaObj] = await Promise.all([
      ledger(c.env.WISHES, user.id, { kind: "status" }),
      c.env.WISHES.get("apikey-user/v1/" + encodeURIComponent(user.id)),
    ]);
    const meta = metaObj ? await metaObj.json<UserDevKeyMeta>().catch(() => null) : null;
    return c.json({
      ok: true,
      tier: quota.tier,
      apiUsed: quota.apiUsed,
      apiLimit: quota.apiLimit,
      apiRemaining: quota.apiRemaining,
      key: meta ? { prefix: meta.prefix, createdAt: meta.createdAt } : null,
    });
  });

  app.post("/dev-keys", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录" }, 401);
    const quota = await ledger(c.env.WISHES, user.id, { kind: "status" });
    if (quota.apiLimit <= 0) {
      return c.json({ error: "开发者 API 密钥仅限 Plus / Pro 会员生成，请先升级档位。" }, 403);
    }

    const userMetaKey = "apikey-user/v1/" + encodeURIComponent(user.id);
    const oldMetaObj = await c.env.WISHES.get(userMetaKey);
    const oldMeta = oldMetaObj ? await oldMetaObj.json<UserDevKeyMeta>().catch(() => null) : null;
    if (oldMeta?.hash) {
      await c.env.WISHES.delete("apikey/v1/" + oldMeta.hash).catch(() => {});
    }

    const rawKey = "moji_live_" + randomHex(16);
    const hash = await sha256Hex(rawKey);
    const prefix = rawKey.slice(0, 16) + "…";
    const createdAt = Date.now();

    await Promise.all([
      c.env.WISHES.put(
        "apikey/v1/" + hash,
        JSON.stringify({ userId: user.id, prefix, createdAt } satisfies DevKeyIndexRecord),
      ),
      c.env.WISHES.put(
        userMetaKey,
        JSON.stringify({ hash, prefix, createdAt } satisfies UserDevKeyMeta),
      ),
    ]);

    return c.json(
      {
        ok: true,
        apiKey: rawKey,
        prefix,
        createdAt,
        tier: quota.tier,
        apiLimit: quota.apiLimit,
      },
      201,
    );
  });

  app.delete("/dev-keys", async (c) => {
    const user = await getSocialUser(c);
    if (!user) return c.json({ error: "请先登录" }, 401);
    const userMetaKey = "apikey-user/v1/" + encodeURIComponent(user.id);
    const oldMetaObj = await c.env.WISHES.get(userMetaKey);
    const oldMeta = oldMetaObj ? await oldMetaObj.json<UserDevKeyMeta>().catch(() => null) : null;
    if (oldMeta?.hash) {
      await c.env.WISHES.delete("apikey/v1/" + oldMeta.hash).catch(() => {});
    }
    await c.env.WISHES.delete(userMetaKey).catch(() => {});
    return c.json({ ok: true });
  });

  return app;
}

export async function authenticateDevApiKey(
  bucket: R2Bucket,
  authHeader: string | null,
): Promise<{ userId: string; tier: string; limit: number; remaining: number } | { error: string; status: number }> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { error: "缺少开发者密钥（Authorization: Bearer moji_live_...）", status: 401 };
  }
  const token = authHeader.slice(7).trim();
  if (!API_KEY_RE.test(token)) {
    return { error: "开发者 API 密钥格式无效", status: 401 };
  }
  const hash = await sha256Hex(token);
  const obj = await bucket.get("apikey/v1/" + hash);
  if (!obj) return { error: "开发者 API 密钥不存在或已吊销", status: 401 };
  const record = await obj.json<DevKeyIndexRecord>().catch(() => null);
  if (!record?.userId) return { error: "开发者 API 密钥无效", status: 401 };

  try {
    const quota = await ledger(bucket, record.userId, { kind: "api_call" });
    return {
      userId: record.userId,
      tier: quota.tier,
      limit: quota.apiLimit,
      remaining: quota.apiRemaining,
    };
  } catch (err) {
    if (err instanceof Exhausted) {
      return { error: "今日开发者 API 调用额度已用完，或 Plus/Pro 会员已到期", status: 429 };
    }
    return { error: "配额服务暂时不可用", status: 503 };
  }
}

export function developerMangaApiRoutes() {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json({
      openapi: "3.1.0",
      info: {
        title: "Moji Manga Developer API (Plus / Pro)",
        version: "1.0.0",
        description:
          "墨页开放漫画元数据与检索 API，面向 Plus（500 次/天）与 Pro（5,000 次/天）会员开发者。",
      },
      servers: [{ url: origin }],
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "moji_live_<32hex>" },
        },
      },
      security: [{ bearerAuth: [] }],
      paths: {
        "/api/v1/manga/hot": {
          get: {
            summary: "获取热门漫画排行",
            responses: { "200": { description: "热门漫画列表" }, "401": { description: "密钥无效" } },
          },
        },
        "/api/v1/manga/search": {
          get: {
            summary: "按关键词检索漫画目录",
            parameters: [
              { name: "q", in: "query", required: true, schema: { type: "string" } },
              { name: "limit", in: "query", required: false, schema: { type: "integer", default: 20 } },
            ],
            responses: { "200": { description: "搜索结果" } },
          },
        },
        "/api/v1/manga/series/{id}": {
          get: {
            summary: "获取指定作品元数据与章节列表",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "作品详情" }, "404": { description: "作品不存在" } },
          },
        },
      },
    });
  });

  app.use("/*", async (c, next) => {
    if (c.req.path.endsWith("/openapi.json")) return next();
    const auth = await authenticateDevApiKey(c.env.WISHES, c.req.header("Authorization") ?? null);
    if ("error" in auth) {
      return c.json({ ok: false, error: auth.error }, auth.status as 401 | 429 | 503);
    }
    c.header("X-Moji-Tier", auth.tier);
    c.header("X-RateLimit-Limit", String(auth.limit));
    c.header("X-RateLimit-Remaining", String(auth.remaining));
    await next();
  });

  app.get("/hot", async (c) => {
    const res = await c.env.ASSETS.fetch(new Request(new URL("/search/hot.json", c.req.url)));
    if (!res.ok) return c.json({ ok: false, error: "热门榜暂不可用" }, 503);
    const items = (await res.json()) as unknown[];
    return c.json({ ok: true, count: items.length, items: items.slice(0, 50) });
  });

  app.get("/search", async (c) => {
    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const limitRaw = Number(c.req.query("limit") ?? "20");
    const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.floor(limitRaw))) : 20;
    if (!q) return c.json({ ok: false, error: "请提供查询参数 q" }, 400);
    const res = await c.env.ASSETS.fetch(new Request(new URL("/catalog-lite.json", c.req.url)));
    if (!res.ok) return c.json({ ok: false, error: "目录暂不可用" }, 503);
    const catalog = (await res.json()) as { items?: [string, string, number, number, string, string][] };
    const matched = (catalog.items ?? [])
      .filter((row) => row[1].toLowerCase().includes(q) || row[0].toLowerCase().includes(q))
      .slice(0, limit)
      .map(([id, title, year, popularity, cover, source]) => ({
        id,
        title,
        year,
        popularity,
        cover,
        source,
      }));
    return c.json({ ok: true, query: q, count: matched.length, items: matched });
  });

  app.get("/series/:id", async (c) => {
    const id = c.req.param("id");
    if (!WORK_ID_RE.test(id)) return c.json({ ok: false, error: "作品编号无效" }, 400);
    const readerRes = await c.env.ASSETS.fetch(
      new Request(new URL("/search/reader/" + encodeURIComponent(id) + ".json", c.req.url)),
    );
    if (readerRes.ok) {
      const book = (await readerRes.json()) as LocalBook;
      return c.json({
        ok: true,
        series: {
          id: book.id,
          title: book.title ?? book.id,
          cover: book.cover ?? "",
          chapters: book.chapters.map((ch) => ({
            id: ch.id,
            title: ch.title ?? ch.id,
            pageCount: ch.pages.length,
          })),
        },
      });
    }
    const catRes = await c.env.ASSETS.fetch(new Request(new URL("/catalog-lite.json", c.req.url)));
    if (catRes.ok) {
      const catalog = (await catRes.json()) as { items?: [string, string, number, number, string, string][] };
      const found = (catalog.items ?? []).find((row) => row[0] === id);
      if (found) {
        return c.json({
          ok: true,
          series: {
            id: found[0],
            title: found[1],
            year: found[2],
            popularity: found[3],
            cover: found[4],
            source: found[5],
          },
        });
      }
    }
    return c.json({ ok: false, error: "未找到作品" }, 404);
  });

  return app;
}
