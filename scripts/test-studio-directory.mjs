import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash, createHmac } from "node:crypto";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
const secret = randomBytes(32).toString("hex"),
  subject = randomUUID(),
  profile = randomUUID();
const b = await build({
  stdin: {
    contents:
      'import {directoryRoutes} from "./functions/api/_lib/studio-directory";export default directoryRoutes();',
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
});
const worker = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: b.outputFiles[0].text,
    compatibilityDate: "2026-12-01",
    r2Buckets: ["WISHES"],
    d1Databases: ["DB"],
    bindings: {
      LILYCO_STORE: "r2",
      MOJI_ADMIN_USER_ID: randomUUID(),
      LILYCO_MOJI_DIRECTORY_KEY: secret,
    },
  }),
);
const send = (data = {}, key = secret) => {
  const body = JSON.stringify({
    owner: 42,
    kind: "lookup",
    time: Math.floor(Date.now() / 1000),
    nonce: randomUUID(),
    ...data,
  });
  return worker.dispatchFetch("https://moji.lilyco42.top/account", {
    method: "POST",
    headers: {
      "X-Lilyco-Signature": createHmac("sha256", key)
        .update(body)
        .digest("base64url"),
    },
    body,
  });
};
try {
  const db = await worker.getD1Database("DB"),
    r2 = await worker.getR2Bucket("WISHES");
  await db.exec(
    "CREATE TABLE social_users(id TEXT PRIMARY KEY,username TEXT);",
  );
  await db
    .prepare("INSERT INTO social_users VALUES (?,?)")
    .bind(profile, "reader")
    .run();
  assert.equal((await send({}, "invalid")).status, 404);
  assert.equal((await send({ time: 0 })).status, 400);
  assert.deepEqual(await (await send()).json(), { ok: true, linked: false });
  assert.equal((await r2.list()).objects.length, 0);
  await r2.put(
    "resource-account/v1/subject/" +
      createHash("sha256").update("owner:42").digest("base64url"),
    subject,
  );
  await r2.put(
    "resource-account/v1/community",
    JSON.stringify({ [subject]: profile }),
  );
  const info = await (await send()).json();
  assert.equal(info.username, "reader");
  assert.equal(info.tier, "free");
  assert.equal(info.subject, subject);
  const go = {
    kind: "moji.go",
    reason: "test",
    previous: "free",
    until: 0,
    nonce: randomUUID(),
  };
  const grant = await (await send(go)).json();
  assert.equal(grant.tier, "go");
  assert.equal((await send(go)).status, 409);
  const renew = {
    kind: "moji.go",
    previous: "go",
    until: grant.until,
    reason: "renew",
  };
  const results = await Promise.all([send(renew), send(renew)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const latest = await (await send()).json();
  assert.equal(latest.until, grant.until + 30 * 86400000);
  const change = {
    previous: "go",
    kind: "moji.pro",
    reason: "switch",
    until: latest.until,
  };
  assert.equal((await (await send(change)).json()).until, latest.until);
  assert.equal((await send({ ...change, kind: "moji.cancel" })).status, 409);
  assert.equal(
    (
      await (
        await send({ ...change, previous: "pro", kind: "moji.cancel" })
      ).json()
    ).tier,
    "free",
  );
  console.log(
    "Verified linked identity, signed lookup, issue, concurrent renewal, tier change, stale update, cancellation",
  );
} finally {
  await worker.dispose();
}
