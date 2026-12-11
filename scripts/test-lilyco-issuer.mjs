import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {build} from "esbuild";
import {Miniflare, convertV4MiniflareOptions} from "miniflare";

const {outputFiles} = await build({
  stdin: {
    contents: 'import {Hono} from "hono"; import {createLilycoIssuer} from "./functions/api/_lib/lilyco-issuer"; export default new Hono().basePath("/api").route("/lilyco",createLilycoIssuer());',
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: "esm",
});
const origin = "https://moji.lilyco42.top";
const challengeId = "1".repeat(32);
const fakeToken = "test-subscription-token";
let emails = 0;
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  script: outputFiles[0].text,
  compatibilityDate: "2026-12-01",
  d1Databases: ["DB"],
  async outboundService(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, "https://lilyco42.top");
    const reply = data => Response.json({ok: true, data});
    if (url.pathname === "/api/v1/auth/password/login") {
      const body = await request.json();
      return body.account === "reader" && body.password === "test-password"
        ? reply({sub_token: fakeToken}) : new Response(null, {status: 401});
    }
    if (url.pathname === "/api/v1/auth/email/code") {
      assert.deepEqual(await request.json(), {email: "reader@example.com"});
      emails++;
      return reply({challenge_id: challengeId});
    }
    if (url.pathname === "/api/v1/auth/email/verify") {
      const body = await request.json();
      return body.challenge_id === challengeId && body.code === "01234567"
        ? reply({sub_token: fakeToken}) : new Response(null, {status: 401});
    }
    assert.equal(url.pathname, "/api/v1/me/" + fakeToken);
    return reply({user: {id: 42}});
  },
}));

const call = (path, options) => runtime.dispatchFetch(origin + "/api/lilyco" + path, {redirect: "manual", ...options});
const post = (path, data, headers = {}) => call(path, {
  method: "POST",
  headers: {"Content-Type": "application/json", ...headers},
  body: JSON.stringify(data),
});
const withCookie = Cookie => ({headers: {Cookie}});
const cookie = response => response.headers.getSetCookie()[0].split(";")[0];
const random = () => randomBytes(32).toString("base64url");
const proof = code => createHash("sha256").update(code).digest("base64url");
const authorize = (client, state, verifier, session = "") => call(
  "/authorize?" + new URLSearchParams({client_id: client, state, code_challenge: proof(verifier)}), withCookie(session),
);

try {
  const health = await call("/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {ok: true});
  assert.equal((await call("/session")).status, 401);
  const password = {mode: "password", account: "reader", password: "test-password"};
  assert.equal((await post("/login", password, {Origin: "https://lain42.top"})).status, 403);
  const wrongPassword = await post("/login", {...password, password: "invalid"}, {Origin: origin});
  assert.equal(wrongPassword.status, 401, await wrongPassword.text());
  const start = await post("/login", password, {Origin: origin});
  assert.equal(start.status, 200);
  assert.deepEqual(await start.json(), {ok: true});
  assert.match(start.headers.getSetCookie()[0], /Path=\/; Secure; HttpOnly; SameSite=Lax/);
  assert.ok(!start.headers.getSetCookie()[0].includes("Domain="));
  const session = cookie(start);
  const identity = await (await call("/session", withCookie(session))).json();
  assert.match(identity.id, /^[a-f0-9-]{36}$/);
  const verifier = random();
  const state = random();
  const unsigned = await authorize("moji", state, verifier);
  assert.equal(unsigned.status, 303);
  assert.equal(new URL(unsigned.headers.get("Location")).pathname, "/lilyco-account.html");
  assert.equal((await authorize("https://example.com", state, verifier, session)).status, 400);

  const callbacks = {
    moji: origin + "/api/account/lilyco/callback",
    music: "https://music.lilyco42.top/api/account/callback",
    cutout: "https://cutout.lilyco42.top/api/auth/lilyco/callback",
  };
  for (const [client_id, expected] of Object.entries(callbacks)) {
    const response = await authorize(client_id, state, verifier, session);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    const url = new URL(response.headers.get("Location"));
    assert.equal(url.origin + url.pathname, expected);
    assert.equal(url.searchParams.get("state"), state);
    const grant = {client_id, code: url.searchParams.get("code"), code_verifier: verifier};
    const invalid = await post("/token", {...grant, code_verifier: random()});
    assert.equal(invalid.status, 401);
    const wrongClient = await post("/token", {...grant, client_id: client_id === "music" ? "moji" : "music"});
    assert.equal(wrongClient.status, 401);
    const uses = await Promise.all([post("/token", grant), post("/token", grant)]);
    assert.deepEqual(uses.map(use => use.status).sort(), [200, 401]);
    assert.deepEqual(await uses.find(use => use.ok).json(), identity);
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await post("/email", {email: "Reader@example.com"}, {Origin: origin});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {challenge_id: challengeId});
  }
  assert.equal((await post("/email", {email: "reader@example.com"}, {Origin: origin})).status, 429);
  assert.equal(emails, 4);
  const signIn = await post("/login", {mode: "email", challenge_id: challengeId, code: "01234567"}, {Origin: origin, Cookie: session});
  assert.equal(signIn.status, 200);
  const rotated = cookie(signIn);
  assert.notEqual(rotated, session);
  assert.equal((await call("/session", withCookie(session))).status, 401);
  assert.deepEqual(await (await call("/session", withCookie(rotated))).json(), identity);
  const pending = await authorize("music", state, verifier, rotated);
  const pendingCode = new URL(pending.headers.get("Location")).searchParams.get("code");
  assert.equal((await post("/logout", {}, {Origin: origin, Cookie: rotated})).status, 204);
  assert.equal((await call("/session", withCookie(rotated))).status, 401);
  assert.equal((await post("/token", {client_id: "music", code: pendingCode, code_verifier: verifier})).status, 401);

  const db = await runtime.getD1Database("DB");
  const account = await db.prepare("SELECT * FROM lilyco_resource_accounts").first();
  assert.deepEqual(account, {upstream_id: 42, subject: identity.id});
  assert.equal((await db.prepare("SELECT count(*) AS total FROM lilyco_resource_sessions").first()).total, 0);
} finally {
  await runtime.dispose();
}
console.log("Lilyco issuer passed D1 provisioning, password and email proof, identity, PKCE, replay and logout checks");
