import { Hono } from "hono";
import { handle } from "hono/cloudflare-pages";
import { createChallenge, verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/sha";

type Bindings = { DB: D1Database; WISHES: R2Bucket };
type App = Hono<{ Bindings: Bindings }>;
type Context = Parameters<Parameters<App["post"]>[1]>[0];

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

const MAX_LIMIT = 48;
const POW_SECRET = "moji-altcha-pow-secret-2026";
const POW_COST = 5000;
const WINDOW_SECONDS = 600;
const MAX_REPORTS_PER_WINDOW = 5;

const clamp = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(MAX_LIMIT, Math.max(1, parsed));
};

const escape = (value: string): string => value.replace(/[%_]/g, (match) => `\\${match}`);

const row = (item: Record<string, unknown>) => [
  item.id,
  item.title,
  item.year ?? 0,
  item.popularity ?? 0,
  item.cover ?? "",
  item.source,
];

// ---------- 只读检索 ----------

app.get("/health", (context) => context.json({ ok: true }));

app.get("/trending", async (context) => {
  const limit = clamp(context.req.query("limit"), 12);
  const result = await context.env.DB.prepare(
    "SELECT id, title, year, popularity, cover, source FROM series ORDER BY popularity DESC LIMIT ?1",
  )
    .bind(limit)
    .all();
  return context.json({ items: result.results.map(row) });
});

app.get("/search", async (context) => {
  const query = (context.req.query("q") ?? "").trim();
  const limit = clamp(context.req.query("limit"), 24);
  if (query.length < 2) return context.json({ items: [], mode: "prefix" });
  const like = escape(query.toLowerCase()) + "%";
  const result = await context.env.DB.prepare(
    "SELECT id, title, year, popularity, cover, source FROM series WHERE title LIKE ?1 ORDER BY popularity DESC LIMIT ?2",
  )
    .bind(like, limit)
    .all();
  return context.json({ items: result.results.map(row), mode: "prefix" });
});

app.get("/series/:id", async (context) => {
  const item = await context.env.DB.prepare(
    "SELECT id, title, year, popularity, cover, source, chapters, categories FROM series WHERE id = ?1",
  )
    .bind(context.req.param("id"))
    .first();
  if (!item) return context.json({ error: "not found" }, 404);
  let categories: string[] = [];
  try {
    categories = JSON.parse(String(item.categories ?? "[]")) as string[];
  } catch {
    categories = [];
  }
  return context.json({ ...item, categories });
});

// ---------- 开源风控：ALTCHA 工作量证明 ----------

app.get("/challenge", async (context) => {
  const challenge = await createChallenge({
    algorithm: "SHA-256",
    cost: POW_COST,
    deriveKey,
    hmacSignatureSecret: POW_SECRET,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  return context.json(challenge, 200, { "Cache-Control": "no-store" });
});

const clientKey = (request: Request): string =>
  request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "local";

const hash = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

type Wish = { title: string; note: string; at: number };

// feed 键用倒序时间戳，使 R2 的字典序列出即为「最新在前」。
const feedKey = (now: number, suffix: string): string =>
  "wishes/feed/" + String(99999999999999 - now).padStart(14, "0") + "-" + suffix + ".json";

const readFeed = async (bucket: R2Bucket, limit: number): Promise<Wish[]> => {
  const listed = await bucket.list({ prefix: "wishes/feed/", limit });
  const wishes = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await bucket.get(object.key);
      return stored ? ((await stored.json()) as Wish) : null;
    }),
  );
  return wishes.filter((wish): wish is Wish => Boolean(wish));
};

// 许愿写 R2 而非 D1：D1 免费额度每日 10 万行写入，十万册目录导入已用尽。
const handleRequest = async (context: Context) => {
  const body = (await context.req.json().catch(() => null)) as
    | { title?: string; note?: string; altcha?: string }
    | null;
  if (!body?.title || body.title.trim().length < 2 || body.title.length > 120) {
    return context.json({ error: "标题长度需在 2–120 字之间" }, 400);
  }

  let payload: { challenge?: unknown; solution?: unknown } = {};
  try {
    payload = JSON.parse(body.altcha ?? "{}");
  } catch {
    return context.json({ error: "风控载荷无效" }, 400);
  }
  const verified = await verifySolution({
    challenge: payload.challenge as never,
    solution: payload.solution as never,
    deriveKey,
    hmacSignatureSecret: POW_SECRET,
  }).catch(() => null);
  if (!verified || verified.expired || verified.invalidSignature || verified.invalidSolution || !verified.verified) {
    return context.json({ error: "人机校验未通过，请重试" }, 403);
  }

  const bucket = context.env.WISHES;
  const client = await hash(clientKey(context.req.raw));
  const now = Date.now();
  // 限流：R2 list 是最终一致的，数不到刚写入的对象，改用独立的计数器对象。
  const counterKey = "wishes/counter/" + client + ".json";
  const windowStart = Math.floor(now / (WINDOW_SECONDS * 1000));
  const counter = await bucket.get(counterKey);
  const state = counter ? ((await counter.json()) as { w?: number; n?: number }) : {};
  const used = state.w === windowStart ? (state.n ?? 0) : 0;
  if (used >= MAX_REPORTS_PER_WINDOW) {
    return context.json({ error: "提交过于频繁，请稍后再试" }, 429);
  }

  const wish: Wish = {
    title: body.title.trim(),
    note: (body.note ?? "").slice(0, 500),
    at: Math.floor(now / 1000),
  };
  const suffix = now + "-" + Math.random().toString(36).slice(2, 8);
  const metadata = { httpMetadata: { contentType: "application/json" } };
  await Promise.all([
    bucket.put(counterKey, JSON.stringify({ w: windowStart, n: used + 1 }), metadata),
    bucket.put("wishes/client/" + client + "/" + suffix + ".json", JSON.stringify(wish), metadata),
    bucket.put(feedKey(now, client.slice(0, 8) + "-" + suffix), JSON.stringify(wish), metadata),
  ]);

  return context.json({ ok: true });
};

app.post("/request", async (context) => {
  try {
    return await handleRequest(context);
  } catch (error) {
    const message = error instanceof Error ? error.name + ": " + error.message : String(error);
    console.error("request failed", message);
    return context.json({ error: "提交失败", detail: message }, 500);
  }
});

app.get("/requests", async (context) => {
  const wishes = await readFeed(context.env.WISHES, 20);
  return context.json({
    items: wishes.map((wish) => ({ title: wish.title, note: wish.note, created_at: wish.at })),
  });
});
// ---------- 收件箱：读取 moji-mail Worker 落进 R2 的邮件 ----------

type StoredMail = {
  from: string;
  to: string;
  subject: string;
  received_at: number;
  size: number;
  truncated: boolean;
  text: string;
};

app.get("/inbox", async (context) => {
  const limit = Math.min(30, Math.max(1, Number.parseInt(context.req.query("limit") ?? "12", 10) || 12));
  const listed = await context.env.WISHES.list({ prefix: "mail/inbox/", limit });
  const mails = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await context.env.WISHES.get(object.key);
      if (!stored) return null;
      const record = (await stored.json()) as StoredMail;
      return {
        key: object.key.slice("mail/inbox/".length),
        from: record.from,
        to: record.to,
        subject: record.subject,
        received_at: record.received_at,
        size: record.size,
        preview: (record.text ?? "").slice(0, 400),
      };
    }),
  );
  return context.json({ items: mails.filter(Boolean) });
});

app.get("/inbox/:name", async (context) => {
  const name = context.req.param("name");
  // 只接受 R2 键的文件名部分，避免路径穿越
  if (!/^[0-9]{14}-[0-9a-f]{8}\.json$/.test(name)) {
    return context.json({ error: "not found" }, 404);
  }
  const stored = await context.env.WISHES.get("mail/inbox/" + name);
  if (!stored) return context.json({ error: "not found" }, 404);
  return context.json(await stored.json());
});

// ---------- 邮箱别名自助管理：catch-all 已指向 moji-mail Worker，任意别名都能收信 ----------

const ALIAS_NAME = /^[a-z0-9][a-z0-9._-]{1,29}$/;

type Alias = { name: string; address: string; label: string; created_at: number };

const aliasKey = (name: string): string => "mail/aliases/" + name + ".json";

const readAliases = async (bucket: R2Bucket): Promise<Alias[]> => {
  const listed = await bucket.list({ prefix: "mail/aliases/", limit: 100 });
  const items = await Promise.all(
    listed.objects.map(async (object) => {
      const stored = await bucket.get(object.key);
      return stored ? ((await stored.json()) as Alias) : null;
    }),
  );
  return items
    .filter((item): item is Alias => Boolean(item))
    .sort((left, right) => left.address.localeCompare(right.address));
};

app.get("/aliases", async (context) => {
  const alias = await readAliases(context.env.WISHES);
  return context.json({ items: alias, domain: "lilyco42.top", catch_all: true });
});

app.post("/alias", async (context) => {
  const body = (await context.req.json().catch(() => null)) as { name?: string; label?: string } | null;
  const name = (body?.name ?? "").trim().toLowerCase();
  if (!ALIAS_NAME.test(name)) {
    return context.json({ error: "别名只能是 2–30 位小写字母、数字、点、下划线或连字符" }, 400);
  }
  const bucket = context.env.WISHES;
  const key = aliasKey(name);
  const existing = await bucket.head(key);
  if (existing) return context.json({ error: "这个别名已经存在" }, 409);
  const record: Alias = {
    name,
    address: name + "@lilyco42.top",
    label: (body?.label ?? "").trim().slice(0, 60),
    created_at: Math.floor(Date.now() / 1000),
  };
  await bucket.put(key, JSON.stringify(record), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return context.json({ ok: true, item: record });
});

app.delete("/alias/:name", async (context) => {
  const name = context.req.param("name").toLowerCase();
  if (!ALIAS_NAME.test(name)) return context.json({ error: "not found" }, 404);
  const bucket = context.env.WISHES;
  const existing = await bucket.head(aliasKey(name));
  if (!existing) return context.json({ error: "not found" }, 404);
  await bucket.delete(aliasKey(name));
  return context.json({ ok: true });
});

export const onRequest = handle(app);