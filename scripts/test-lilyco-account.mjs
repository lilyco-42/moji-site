import assert from "node:assert/strict";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const {outputFiles} = await build({
  stdin: {contents: 'export {createAuthRoutes} from "./functions/api/_lib/social-auth"; export {prepareLilycoIssuer} from "./functions/api/_lib/lilyco-issuer-schema";', resolveDir: process.cwd()},
  bundle: true, write: false, platform: "node", format: "esm",
});
const {createAuthRoutes, prepareLilycoIssuer} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON");
db.exec(await readFile("migrations/0001_social_auth.sql", "utf8"));
const DB = {
  prepare(query) {
    const statement = () => db.prepare(query);
    return {first: async () => statement().get() ?? null, run: async () => statement().run(), bind(...args) {
      const write = () => query.startsWith("SELECT")
        ? {results: statement().all(...args), meta: {changes: 0}}
        : {meta: {changes: statement().run(...args).changes}};
      return {first: async () => statement().get(...args) ?? null, run: async () => write(), write};
    }};
  },
  async batch(statements) {
    db.exec("BEGIN");
    try {
      const result = await Promise.all(statements.map(statement => statement.write ? statement.write() : statement.run()));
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
await prepareLilycoIssuer(DB);
db.prepare("INSERT INTO lilyco_resource_accounts VALUES (?,?)").run(42, subject);
const legacy = randomUUID();
const legacyToken = randomBytes(32).toString("hex");
db.prepare("INSERT INTO social_users VALUES(?,?,?,?,?)").run(legacy, "reader", "0".repeat(64), "0".repeat(32), 1);
db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
  .run(createHash("sha256").update(legacyToken).digest("hex"), legacy, Date.now());
const call = (path, cookie, enabled = "1") =>
  app.fetch(new Request(origin + path, {headers: cookie ? {Cookie: cookie} : {}}), {DB, LILYCO_ACCOUNT_ENABLED:enabled});
const legacyCookie = "__Host-moji_session=" + legacyToken;
assert.equal((await call("/lilyco/start", "", "0")).status, 404);
assert.equal((await (await call("/session", legacyCookie)).json()).lilycoSession, false);
const confirm = await call("/lilyco/start", legacyCookie);
assert.equal(confirm.status, 200);
assert.match(await confirm.text(), /确认关联并继续/);
assert.equal(confirm.headers.getSetCookie().length, 0);
const accept = (profile, from = origin) => app.fetch(new Request(origin + "/lilyco/start", {
  method: "POST", headers: {Cookie:legacyCookie, Origin:from, "Content-Type":"application/x-www-form-urlencoded"},
  body: new URLSearchParams({profile}),
}), {DB, LILYCO_ACCOUNT_ENABLED:"1"});
assert.equal((await accept("another")).status,403);
assert.equal((await accept(legacy, "https://cutout.lilyco42.top")).status,403);
const start = await accept(legacy);
const auth = new URL(start.headers.get("Location"));
assert.equal(auth.origin, "https://moji.lilyco42.top");
assert.equal(auth.searchParams.get("client_id"), "moji");
const challenge = auth.searchParams.get("code_challenge");
const state = auth.searchParams.get("state");
const pending = start.headers.getSetCookie()[0].split(";")[0];
const code = "x".repeat(43);
const callback = "/lilyco/callback?state=" + state + "&code=" + code;

const digest = value => createHash("sha256").update(value).digest("base64url");
const now = Math.floor(Date.now() / 1000);
const issuerSession = randomBytes(32).toString("base64url");
db.prepare("INSERT INTO lilyco_resource_sessions VALUES (?,?,?)").run(digest(issuerSession), subject, now + 60);
db.prepare("INSERT INTO lilyco_resource_codes VALUES (?,?,?,?,?)").run(digest(code), digest(issuerSession), "moji", challenge, now + 60);
try {
  assert.equal((await call(callback, pending)).headers.get("Location"), "/?account_error=lilyco#/account");
  assert.ok(db.prepare("SELECT digest FROM lilyco_resource_codes").get(), "changing the local login must fail before code exchange");
  const accepted = await call(callback, legacyCookie + "; " + pending);
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get("Location"), "/#/account");
  const cookies = accepted.headers.getSetCookie();
  const local = cookies.find(value => value.startsWith("__Host-moji_lilyco="));
  assert.ok(local && !local.includes("Domain="));
  assert.equal(db.prepare("SELECT user_id FROM lilyco_resource_community_links WHERE subject=?").get(subject).user_id, legacy);
  const session = await call("/session", local.split(";")[0]);
  const profile = await session.json();
  assert.equal(profile.lilycoSession, true);
  assert.equal(profile.user.id, legacy, "the linked session retains the legacy library owner");
  assert.ok(!session.headers.getSetCookie().some(line => line.includes("Domain=")));
} finally {
  db.close();
}
console.log("Lilyco PKCE, local identity binding and host-only Moji sessions passed");
