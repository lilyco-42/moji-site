import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {build} from "esbuild";
import {Miniflare, convertV4MiniflareOptions} from "miniflare";

const {outputFiles} = await build({
  stdin: {
    contents: 'import {Hono} from "hono"; import {createLilycoIssuer} from "./functions/api/_lib/lilyco-issuer"; import {createAuthRoutes} from "./functions/api/_lib/social-auth"; export default new Hono().basePath("/api").route("/lilyco",createLilycoIssuer()).route("/account", createAuthRoutes());',
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: "esm",
});
const origin = "https://moji.lilyco42.top";
const challengeId = "1".repeat(32);
const fakeToken = "test-subscription-token";
async function testBackend(backend, studio = false) {
  const grants = new Map();
  let emails = 0;
  async function outboundService(request) {
      const url = new URL(request.url);
      assert.equal(url.origin, "https://lilyco42.top");
      if (url.pathname === "/api/v1/account/token") {
        const {client_id, code, code_verifier} = await request.json();
        if (!grants.has(code) || client_id !== "issuer" || proof(code_verifier) !== grants.get(code)) {
          return new Response(null, {status:401});
        }
        grants.delete(code);
        return Response.json({id: "studio-subject", owner_id: 42});
      }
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
    }
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-12-01",
    bindings: {LILYCO_STUDIO_SSO: "0", LILYCO_STORE: backend, LILYCO_ACCOUNT_ENABLED: "1"},
    ...(backend === "r2" ? {r2Buckets:["WISHES"],d1Databases:["DB"]} : {d1Databases:["DB"]}),
    outboundService,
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
    if (studio) {
      // Upgrade the existing issuer in place to verify a legacy account keeps its subject.
      await runtime.setOptions(convertV4MiniflareOptions({
        modules: true, script: outputFiles[0].text, compatibilityDate:"2026-12-01",
        bindings:{LILYCO_STUDIO_SSO:"1",LILYCO_STORE:backend,LILYCO_ACCOUNT_ENABLED:"1"},
        ...(backend === "r2" ? {r2Buckets:["WISHES"],d1Databases:["DB"]} : {d1Databases:["DB"]}),
        outboundService,
      }));
      assert.equal((await post("/login",password,{Origin:origin})).status,409);
      assert.equal((await post("/email",{email:"reader@example.com"},{Origin:origin})).status,409);
      const apps = {moji: origin + "/api/account/lilyco/callback",
        music:"https://music.lilyco42.top/api/account/callback",
        music_native:"https://lain42.top/studio/api/oauth/lilyco/callback",
        cutout:"https://cutout.lilyco42.top/api/auth/lilyco/callback"};
      const flows = [];
      for (const [client_id, target] of Object.entries(apps)) {
        const start = await authorize(client_id, state, verifier, session);
        assert.equal(start.status, 303);
        const url = new URL(start.headers.get("location"));
        assert.equal(url.origin + url.pathname, "https://lilyco42.top/api/v1/account/authorize");
        assert.equal(url.searchParams.get("client_id"), "issuer");
        assert.notEqual(url.searchParams.get("state"), state);
        const code = random();
        grants.set(code, url.searchParams.get("code_challenge"));
        const path = "/studio/callback?" + new URLSearchParams({code, state: url.searchParams.get("state")});
        assert.equal((await call(path)).status,400);
        assert.match(start.headers.getSetCookie()[0], /Secure; HttpOnly; SameSite=Lax/);
        flows.push({path, client_id, target, cookie: cookie(start)});
      }
      const cookies = flows.map(f => f.cookie).join("; ");
      for (const flow of flows.reverse()) {
        const response = await call(flow.path, withCookie(cookies));
        assert.equal(response.status,303);
        assert.match(response.headers.getSetCookie()[0], /Max-Age=0/);
        const dest = new URL(response.headers.get("location"));
        assert.equal(dest.origin + dest.pathname,flow.target);
        assert.equal(dest.searchParams.get("state"),state);
        const grant = {client_id:flow.client_id,code:dest.searchParams.get("code"),code_verifier:verifier};
        assert.deepEqual(await (await post("/token",grant)).json(),identity);
        assert.equal((await post("/token",grant)).status,401);
        assert.equal((await call(flow.path,withCookie(cookies))).status,401);
      }
      console.log(backend + ": Studio SSO preserved existing subjects across four clients, parallel tabs and replays");
      return;
    }
    const unsigned = await authorize("moji", state, verifier);
    assert.equal(unsigned.status, 303);
    assert.equal(new URL(unsigned.headers.get("Location")).pathname, "/lilyco-account");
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

    if (backend === "r2") {
      const community = await runtime.getD1Database("DB");
      const schema = await readFile("migrations/0001_social_auth.sql","utf8");
      await community.batch(schema.split(";").filter(sql => sql.trim()).map(sql => community.prepare(sql)));
      const response = await authorize("cutout", state, verifier, session);
      const code = new URL(response.headers.get("Location")).searchParams.get("code");
      const exchange = () => runtime.dispatchFetch(origin + "/api/account/lilyco/cutout", {
        method: "POST", headers: {"Content-Type":"application/json", Origin:"https://cutout.lilyco42.top"},
        body: JSON.stringify({code,verifier,previous:null}),
      });
      const linked = await exchange();
      assert.equal(linked.status, 200);
      assert.equal((await linked.json()).id, "lilyco:" + identity.id);
      assert.equal((await exchange()).status, 401);
      const start = await runtime.dispatchFetch(origin + "/api/account/lilyco/start",{redirect:"manual"});
      const target = await runtime.dispatchFetch(start.headers.get("Location"), {redirect:"manual", ...withCookie(session)});
      const result = await runtime.dispatchFetch(target.headers.get("Location"), {redirect:"manual", ...withCookie(cookie(start))});
      assert.equal(result.headers.get("Location"),"/#/account");
      assert.equal((await community.prepare("SELECT count(*) AS total FROM social_users").first()).total,1);
      assert.equal((await community.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name LIKE 'lilyco_resource_%'").first()).total,0);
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

    if (backend === "r2") {
      const bucket = await runtime.getR2Bucket("WISHES");
      const records = await bucket.list({prefix:"resource-account/v1/subject/"});
      assert.equal(records.objects.length, 1);
      assert.equal(await (await bucket.get(records.objects[0].key)).text(), identity.id);
      assert.equal((await bucket.list({prefix:"resource-account/v1/temp/session/"})).objects.length, 0);
    } else {
    const db = await runtime.getD1Database("DB");
    const account = await db.prepare("SELECT * FROM lilyco_resource_accounts").first();
    assert.deepEqual(account, {upstream_id: 42, subject: identity.id});
    assert.equal((await db.prepare("SELECT count(*) AS total FROM lilyco_resource_sessions").first()).total, 0);
    }
  } finally {
    await runtime.dispose();
  }
}
await testBackend("d1");
await testBackend("r2");
console.log("Lilyco issuer passed D1 and R2 provisioning, password and email proof, identity, PKCE, replay and logout checks");

await testBackend("d1", true);
await testBackend("r2", true);
