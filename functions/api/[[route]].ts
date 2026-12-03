import { Hono } from "hono";
import { handle } from "hono/cloudflare-pages";

type Bindings = { DB: D1Database };

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

const MAX_LIMIT = 48;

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
  // title 上有 COLLATE NOCASE 索引，前缀 LIKE 可以走索引，读行数很少。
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

export const onRequest = handle(app);
