import { Hono } from "hono";
import { openSocialPostgres } from "../functions/api/_lib/social-postgres";
import { unifiedWalletRoutes, type UnifiedWalletEnv } from "../functions/api/_lib/unified-wallet";

/**
 * Standalone Worker-compatible runner for Huawei Cloud / self-hosted servers
 * (e.g. https://dev.lain42.top/api/wallet/* or https://lain42.top/api/wallet/*).
 *
 * Reuses the exact same Hono + Supabase Postgres wallet code as Cloudflare Pages
 * without hitting Cloudflare's 100k/day free Workers limit (Error 1046).
 *
 * Run with Bun:
 *   DATABASE_URL="postgres://..." PORT=14830 bun run wallet-node/server.ts
 * Or with Node 22+ (tsx):
 *   DATABASE_URL="postgres://..." PORT=14830 npx tsx wallet-node/server.ts
 */

const databaseUrl = process.env.MOJI_SOCIAL_DATABASE_URL || process.env.DATABASE_URL || "";
if (!databaseUrl) {
  console.error("[wallet-node] Missing MOJI_SOCIAL_DATABASE_URL (or DATABASE_URL)");
  process.exit(1);
}

const port = Number(process.env.PORT || 14830);
const host = process.env.HOST || "127.0.0.1";

const app = new Hono<{ Bindings: UnifiedWalletEnv }>();

app.get("/health", (c) =>
  c.json({ ok: true, runtime: "wallet-node", storage: "supabase" }),
);

app.use("/api/wallet/*", async (c, next) => {
  const pg = openSocialPostgres(databaseUrl, process.env.MOJI_SOCIAL_DB_LOCAL_DEV === "1", false);
  c.env = {
    DB: pg.db,
    AFDIAN_USER_ID: process.env.AFDIAN_USER_ID,
    AFDIAN_TOKEN: process.env.AFDIAN_TOKEN,
    AFDIAN_CREATOR_SLUG: process.env.AFDIAN_CREATOR_SLUG,
    AFDIAN_PLAN_URL: process.env.AFDIAN_PLAN_URL,
  };
  try {
    await next();
  } finally {
    await pg.close().catch(() => undefined);
  }
});

app.route("/api/wallet", unifiedWalletRoutes());

// Works natively on Bun (`Bun.serve`) or Node 22+ (`@hono/node-server` if installed).
const bunGlobal = (globalThis as { Bun?: { serve: (opts: { hostname: string; port: number; fetch: typeof app.fetch }) => void } }).Bun;
if (bunGlobal?.serve) {
  bunGlobal.serve({ hostname: host, port, fetch: app.fetch });
  console.log(`[wallet-node] Bun listening on http://${host}:${port}/api/wallet`);
} else {
  const { serve } = await import("@hono/node-server");
  serve({ fetch: app.fetch, hostname: host, port }, () => {
    console.log(`[wallet-node] Node listening on http://${host}:${port}/api/wallet`);
  });
}
