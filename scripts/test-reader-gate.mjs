import assert from "node:assert/strict";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { transition, post } from "../functions/api/_lib/reading.ts";
import rules from "../shared/reading.json" with { type: "json" };
const now = Date.parse("2026-01-01T15:59:59Z");
const old = transition(null, { kind: "read", work: "a" }, now);
assert.equal(
  transition(old.state, { kind: "status" }, now + 1000).quota.used,
  0,
);
assert.equal(post("rating", "这是一段完整的描述且包含我的评价", 6), null);
assert.equal(post("review", "太短"), null);
const dir = mkdtempSync(join(tmpdir(), "moji-reader-"));
execFileSync("node_modules/.bin/wrangler", [
  "pages",
  "functions",
  "build",
  "--outdir",
  dir,
  "--compatibility-date",
  "2026-12-01",
  "--compatibility-flag",
  "nodejs_compat",
]);
const owner = crypto.randomUUID(),
  reader = crypto.randomUUID(),
  origin = "https://moji.lilyco42.top";
const tokens = [reader, owner].map(() => randomBytes(32).toString("hex"));
const sample = Array.from({ length: 35 }, (_, i) => ({
  id: "work" + i,
  chapters: ["a", "b"].map((id) => ({
    id,
    pages: ["https://media.lilyco42.top/pages/book" + i + "/" + id + ".avif"],
  })),
}));
const secret = randomBytes(32).toString("hex");
const studioSecret = randomBytes(32).toString("hex");
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: readFileSync(join(dir, "index.js"), "utf8"),
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["WISHES", "BOOKS"],
    bindings: { LILYCO_RECEIPT_SECRET: secret, LILYCO_STUDIO_RECEIPT_SECRET: studioSecret, MOJI_MODERATION_ENABLED: "1", MOJI_ADMIN_USER_ID: owner },
    serviceBindings: {
      ASSETS: (req) => {
        const item = sample.find((book) =>
          req.url.endsWith("/" + book.id + ".json"),
        );
        return new Response(JSON.stringify(item ?? {}), {
          status: item || req.url.endsWith("reader-index.json") ? 200 : 404,
        });
      },
    },
  }),
);
try {
  const db = await runtime.getD1Database("DB"),
    books = await runtime.getR2Bucket("BOOKS");
  for (const name of [
    "0001_social_auth",
    "0002_social",
    "0003_social_email",
    "0004_social_replies",
    "0005_social_moderation",
    "0006_social_timed_bans",
  ]) {
    for (const sql of readFileSync("migrations/" + name + ".sql", "utf8")
      .replace(/--[^\n]*/g, "")
      .split(";")
      .filter((s) => s.trim()))
      await db.prepare(sql).run();
  }
  for (const [n, id] of [reader, owner].entries()) {
    await db
      .prepare("INSERT INTO social_users VALUES (?,?,?,?,?)")
      .bind(id, "test" + n, "0".repeat(64), "0".repeat(32), 1)
      .run();
    await db
      .prepare("INSERT INTO social_sessions VALUES (?,?,?)")
      .bind(
        createHash("sha256").update(tokens[n]).digest("hex"),
        id,
        Math.floor(Date.now() / 1000) + 3600,
      )
      .run();
  }
  await db
    .prepare("INSERT INTO moji_social_user_emails VALUES (?,?,?)")
    .bind(owner, "admin@example.test", 1)
    .run();
  await db
    .prepare("INSERT INTO moji_social_works VALUES (?,?,?)")
    .bind("work0", "title", "#")
    .run();
  await books.put("pages/book0/a.avif", "sample");
  const call = (path, n = 0, body) =>
    runtime.dispatchFetch(origin + path, {
      method: body ? "POST" : "GET",
      headers: {
        Origin: origin,
        "X-Moji-Reader": "1",
        "Content-Type": "application/json",
        ...(n === null ? {} : { Cookie: "__Host-moji_session=" + tokens[n] }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  const read = (work, chapter = "a") =>
    call("/api/reading/local?work=work" + work + "&chapter=" + chapter, 0, {});
  for (const path of [
    "/readable.json",
    "/search/hot.json",
    "/api/trending",
    "/api/md/chapter/1",
    "/api/social/works/work0",
    "/api/reading/status",
    "/pages/book0/a.avif",
    "/covers/a.avif",
  ])
    assert.equal((await call(path, null)).status, 401, path);
  assert.equal((await call("/api/account/session", null)).status, 200);
  assert.equal((await call("/readable.json")).status, 401);
  assert.equal((await call("/search/reader-index.json")).status, 200);
  assert.equal((await read(-1)).status, 404);
  const links=await runtime.getR2Bucket("WISHES");
  await links.put("offline/v1/work0.json",JSON.stringify({url:"https://pan.quark.cn/s/demo",chapters:["a"]}));
  await links.put("offline/v1/work1.json",JSON.stringify({url:"https://pan.quark.cn.example.com/s/fake",chapters:["a"]}));
  const first = await (await read(0)).json();
  assert.equal(first.quark,"https://pan.quark.cn/s/demo");
  assert.equal((await (await read(0,"b")).json()).quark,undefined);
  assert.equal(first.quota?.used, 1, JSON.stringify(first));
  assert.equal((await call(first.pages[0])).status, 200);
  assert.equal((await call(first.pages[0], 1)).status, 403);
  assert.equal((await call(first.pages[0], null)).status, 401);
  assert.equal(
    (await call(first.pages[0].replace("book0", "book1"))).status,
    403,
  );
  assert.equal((await (await read(0, "b")).json()).quota.used, 1);
  for (let i = 1; i < rules.free - 1; i++)
    assert.equal((await read(i)).status, 200);
  assert.equal((await (await read(1)).json()).quark,undefined);
  const final = await Promise.all([read(rules.free - 1), read(rules.free)]);
  assert.deepEqual(final.map((r) => r.status).sort(), [200, 429]);
  assert.equal((await read(0)).status, 200);
  assert.equal((await read(22)).status, 429);
  const check = await Promise.all([
    call("/api/reading/checkin", 0, {}),
    call("/api/reading/checkin", 0, {}),
  ]);
  for (const r of check)
    assert.equal((await r.json()).total, rules.free + rules.reward);
  for (const [i, kind] of [
    "recommend",
    "review",
    "rating",
    "rating",
  ].entries()) {
    const reply = await call("/api/social/works/work0/comments", 0, {
      body: "推荐这本漫画的原因在于它的叙事节奏十分自然" + i,
      kind,
      score: 4,
    });
    const data = await reply.json();
    assert.equal(reply.status, 201, JSON.stringify(data));
    assert.equal(
      data.quota.total,
      rules.free + rules.reward * Math.min(i + 2, 4),
    );
  }
  const member = "/api/admin/users/" + reader + "/membership";
  assert.equal((await call(member, 0, { active: true })).status, 403);
  const grant = await (await call(member, 1, { active: true })).json();
  assert.equal(grant.base, rules.member);
  assert.equal(
    (await (await call(member, 1, { active: true })).json()).memberUntil,
    grant.memberUntil,
  );
  assert.equal(
    (await (await call(member, 1, { active: false })).json()).base,
    rules.free,
  );
  const fulfill = "/api/membership/fulfill";
  const sign = (order, key = studioSecret) => {
    const encoded = Buffer.from(JSON.stringify({
      order_id: order, product: "moji", sku: "moji_plus", tier: "plus", duration_days: 30,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    })).toString("base64url");
    return encoded + "." + createHmac("sha256", key).update(encoded).digest("base64url");
  };
  const orderId = "ECO-" + randomBytes(16).toString("hex");
  const receipt = sign(orderId);
  assert.equal((await call(fulfill, 0, {receipt, expectedUserId: owner})).status, 409);
  assert.equal((await call(fulfill, 0, {receipt: receipt + "a"})).status, 400);
  const firstGrant = await (await call(fulfill, 0, {receipt, expectedUserId: reader})).json();
  assert.equal(firstGrant.quota.tier, "plus");
  assert.equal((await call(fulfill, 1, {receipt})).status, 409);
  const wishes = await runtime.getR2Bucket("WISHES");
  // Simulate a completed reader write followed by an interrupted order update.
  await wishes.put("order/v1/" + orderId, JSON.stringify({userId: reader, pending: true}));
  for (const alreadyFulfilled of [false, true]) {
    const replay = await (await call(fulfill, 0, {receipt})).json();
    assert.equal(replay.alreadyFulfilled, alreadyFulfilled);
    assert.equal(replay.quota.memberUntil, firstGrant.quota.memberUntil);
  }
  const renewal = await (await call(fulfill, 0, {receipt: sign("ECO-" + randomBytes(16).toString("hex"), secret)})).json();
  assert.equal(renewal.quota.memberUntil, firstGrant.quota.memberUntil + 30 * 86400000);
  console.log("Signed membership receipt, retry, account binding and renewal passed");
  console.log(
    "Reader gate, grant binding, concurrency, daily rollover, rewards and admin membership passed",
  );
} finally {
  await runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
