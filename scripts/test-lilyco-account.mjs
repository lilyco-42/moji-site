import assert from "node:assert/strict";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const {outputFiles} = await build({
  stdin: {contents: 'export {createAuthRoutes} from "./functions/api/_lib/social-auth";', resolveDir: process.cwd()},
  bundle: true, write: false, platform: "node", format: "esm",
});
const {createAuthRoutes} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
for (const file of ["0001_social_auth", "0009_lilyco_account"]) {
  db.exec(await readFile("migrations/" + file + ".sql", "utf8"));
}
const DB = {
  prepare(query) {
    const statement = db.prepare(query);
    return {bind(...args) {
      const write = () => ({meta: {changes: statement.run(...args).changes}});
      return {first: async () => statement.get(...args) ?? null, run: async () => write(), write};
    }};
  },
  async batch(statements) {
    db.exec("BEGIN");
    try {
      const result = statements.map(statement => statement.write());
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  },
};

const origin = "https://moji.lilyco42.top";
const app = createAuthRoutes();
const subject = randomUUID();
const legacy = randomUUID();
const legacyToken = randomBytes(32).toString("hex");
db.prepare("INSERT INTO social_users VALUES(?,?,?,?,?)").run(legacy, "reader", "0".repeat(64), "0".repeat(32), 1);
db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
  .run(createHash("sha256").update(legacyToken).digest("hex"), legacy, Date.now());
const call = (path, cookie, enabled = "1") =>
  app.fetch(new Request(origin + path, {headers: cookie ? {Cookie: cookie} : {}}), {DB, LILYCO_ACCOUNT_ENABLED:enabled});
const legacyCookie = "__Host-moji_session=" + legacyToken;
assert.equal((await call("/lilyco/start", "", "0")).status, 404);
const start = await call("/lilyco/start", legacyCookie);
const auth = new URL(start.headers.get("Location"));
assert.equal(auth.origin, "https://moji.lilyco42.top");
assert.equal(auth.searchParams.get("client_id"), "moji");
const challenge = auth.searchParams.get("code_challenge");
const state = auth.searchParams.get("state");
const pending = start.headers.getSetCookie()[0].split(";")[0];
const code = "x".repeat(43);
const callback = "/lilyco/callback?state=" + state + "&code=" + code;

const realFetch = globalThis.fetch;
let exchanges = 0;
globalThis.fetch = async (url, request) => {
  exchanges++;
  assert.equal(url, "https://moji.lilyco42.top/api/lilyco/token");
  const payload = JSON.parse(request.body);
  assert.equal(payload.code, code);
  assert.equal(payload.client_id, "moji");
  assert.equal(createHash("sha256").update(payload.code_verifier).digest("base64url"), challenge);
  return Response.json({id: subject});
};
try {
  assert.equal((await call(callback, pending)).headers.get("Location"), "/?account_error=lilyco#/account");
  assert.equal(exchanges, 0, "changing the local login must fail before code exchange");
  const accepted = await call(callback, legacyCookie + "; " + pending);
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get("Location"), "/#/account");
  const cookies = accepted.headers.getSetCookie();
  const local = cookies.find(value => value.startsWith("__Host-moji_lilyco="));
  assert.ok(local && !local.includes("Domain="));
  assert.equal(db.prepare("SELECT user_id FROM moji_social_lilyco_accounts WHERE subject=?").get(subject).user_id, legacy);
  const session = await call("/session", local.split(";")[0]);
  assert.equal((await session.json()).user.id, legacy, "the linked session retains the legacy library owner");
  assert.ok(!session.headers.getSetCookie().some(line => line.includes("Domain=")));
} finally {
  globalThis.fetch = realFetch;
  db.close();
}
console.log("Lilyco PKCE, local identity binding and host-only Moji sessions passed");
