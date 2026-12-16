import { bridgeCookie, packFlow, readFlow } from "./studio-sso";
import * as storage from "./resource-store";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { prepareLilycoIssuer } from "./lilyco-issuer-schema";

const origin = "https://moji.lilyco42.top";
const source = "https://lilyco42.top";
const cookieName = "__Host-lilyco_resource";
const sessionAge = 604800;
const codeAge = 60;
const opaquePattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const statePattern = /^[A-Za-z0-9_-]{32,128}$/;
const callbacks: Readonly<Record<string, string>> = Object.freeze({
  moji: origin + "/api/account/lilyco/callback",
  music: "https://music.lilyco42.top/api/account/callback",
  music_native: "https://lain42.top/studio/api/oauth/lilyco/callback",
  cutout: "https://cutout.lilyco42.top/api/auth/lilyco/callback",
});

type Env = { Bindings: storage.ResourceBindings };
type JsonObject = Record<string, unknown>;
const app = new Hono<Env>();

function bytesToUrl(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random() {
  return bytesToUrl(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256(value: string) {
  return bytesToUrl(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function second() {
  return Math.floor(Date.now() / 1000);
}

function callback(client: string) {
  return Object.hasOwn(callbacks, client) ? callbacks[client] : undefined;
}

function sessionToken(header: string | undefined) {
  const values = (header || "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(cookieName + "="));
  if (values.length !== 1) return "";
  const token = values[0].slice(cookieName.length + 1);
  return opaquePattern.test(token) ? token : "";
}

function cookie(token: string, age: number) {
  return `${cookieName}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
}

function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

async function upstream(path: string, payload?: JsonObject) {
  const response = await fetch(source + path, {
    method: payload ? "POST" : "GET",
    headers: payload ? { "Content-Type": "application/json", "Cache-Control": "no-store" } : { "Cache-Control": "no-store" },
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  return { status: response.status, payload: object(await response.json().catch(() => null)) };
}

async function ownerId(subToken: string) {
  const portal = await upstream("/api/v1/me/" + encodeURIComponent(subToken));
  const user = object(object(portal.payload.data).user);
  return portal.status === 200 && portal.payload.ok === true && typeof user.id === "number" && Number.isSafeInteger(user.id) && user.id > 0
    ? user.id : null;
}

async function rateAllowed(db: storage.ResourceStore, value: string, cap: number) {
  const now = second(), window = Math.floor(now / 900);
  const key = await sha256(value + ":" + window);
  if (!("prepare" in db)) return storage.reserveAttempt(db, key, cap);
  const result = await db.prepare(
    "INSERT INTO lilyco_resource_limits(bucket,expires_at,attempts) VALUES(?,?,1) " +
    "ON CONFLICT(bucket) DO UPDATE SET attempts=lilyco_resource_limits.attempts+1 " +
    "WHERE lilyco_resource_limits.attempts<? RETURNING attempts",
  ).bind(key, (window + 1) * 900, cap).first();
  if (Math.random() < 0.05) {
    await db.prepare(
      "DELETE FROM lilyco_resource_limits WHERE bucket IN (SELECT bucket FROM lilyco_resource_limits WHERE expires_at<=? LIMIT 256)",
    ).bind(now).run();
  }
  return Boolean(result);
}

function bounded(value: unknown, max: number) {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

async function grantSession(db: storage.ResourceStore, upstreamId: number, previous: string, ttl = sessionAge) {
  const now = second(), token = random();
  if (!("prepare" in db)) {
    if (previous) await storage.revokeSession(db, await sha256(previous));
    await storage.createSession(db, await sha256("owner:" + upstreamId), await sha256(token), now + ttl);
    return token;
  }
  const statements = [
    db.prepare("INSERT INTO lilyco_resource_accounts (upstream_id,subject) VALUES (?,?) ON CONFLICT(upstream_id) DO NOTHING")
      .bind(upstreamId, crypto.randomUUID()),
    db.prepare("INSERT INTO lilyco_resource_sessions (digest,subject,expires_at) SELECT ?,subject,? FROM lilyco_resource_accounts WHERE upstream_id=?")
      .bind(await sha256(token), now + ttl, upstreamId),
    db.prepare("DELETE FROM lilyco_resource_sessions WHERE digest IN (SELECT digest FROM lilyco_resource_sessions WHERE expires_at<=? LIMIT 256)")
      .bind(now),
  ];
  if (previous) statements.push(db.prepare("DELETE FROM lilyco_resource_sessions WHERE digest=?").bind(await sha256(previous)));
  await db.batch(statements);
  return token;
}

app.use("*", bodyLimit({maxSize:4096,onError:c=>c.json({error:"请求过长"},413)}));
app.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Referrer-Policy", "no-referrer");
  const store = storage.resourceStore(c.env);
  const path = c.req.path;
  if (c.req.method === "POST" && path !== "/api/lilyco/token" && c.req.header("Origin") !== origin) {
    return c.json({error:"请在 Lilyco 账号页操作"}, 403);
  }
  if (c.env.LILYCO_STUDIO_SSO === "1" && (path === "/api/lilyco/email" || path === "/api/lilyco/login")) {
    return c.json({error:"请从应用重新进入 Lilyco 统一登录"}, 409);
  }
  if (c.req.method === "GET" && path === "/api/lilyco/session" && !sessionToken(c.req.header("Cookie"))) {
    return c.json({error:"请先登录"},401);
  }
  if ("prepare" in store) await prepareLilycoIssuer(store);
  else if (c.req.method === "POST" && Math.random() < 0.05) {
    c.executionCtx.waitUntil(storage.sweepExpired(store));
  }
  await next();
});
app.onError((error, c) => {
  const detail = error.message;
  let code = "unavailable";
  if (/daily row|quota|limit exceeded/i.test(detail)) code = "quota";
  else if (/storage|SQLITE_FULL|maximum DB size/i.test(detail)) code = "storage";
  else if (/no such table|no such index/i.test(detail)) code = "schema";
  else if (/D1_ERROR/i.test(detail)) code = "database";
  return c.json({error:"账号服务暂不可用，请稍后重试",code},503);
});

app.get("/health", async c => {
  const store = storage.resourceStore(c.env);
  if (!("prepare" in store)) await storage.checkBucket(store);
  else await store.prepare("SELECT subject FROM lilyco_resource_accounts LIMIT 1").first();
  return c.json({ok:true});
});

app.post("/email", async c => {
  const body = object(await c.req.json().catch(() => null));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!bounded(email, 254) || !email.includes("@")) return c.json({error:"请输入有效邮箱"},400);
  if (!await rateAllowed(storage.resourceStore(c.env), "mail:" + email, 4)) return c.json({error:"请求过于频繁，请稍后再试"},429);
  const result = await upstream("/api/v1/auth/email/code", {email});
  const challenge = object(result.payload.data);
  if (result.status !== 200 || result.payload.ok !== true || typeof challenge.challenge_id !== "string" || !/^[a-f0-9]{32}$/i.test(challenge.challenge_id)) {
    return c.json({error:"验证码暂时无法发送，请稍后再试"}, result.status === 429 ? 429 : 503);
  }
  return c.json({challenge_id:challenge.challenge_id});
});

app.post("/login", async c => {
  const body = object(await c.req.json().catch(() => null));
  const password = body.mode === "password";
  if ((!password && body.mode !== "email")
      || (password && (!bounded(body.account,254) || !bounded(body.password,1024)))
      || (!password && (typeof body.challenge_id !== "string" || !/^[a-f0-9]{32}$/i.test(body.challenge_id) || typeof body.code !== "string" || !/^\d{8}$/.test(body.code)))) {
    return c.json({error:"请输入账号和密码，或有效的邮箱验证码"},400);
  }
  const key = password ? String(body.account).trim().toLowerCase() : String(body.challenge_id);
  if (!await rateAllowed(storage.resourceStore(c.env), "login:" + key, 8)) return c.json({error:"请求过于频繁，请稍后再试"},429);
  const result = password
    ? await upstream("/api/v1/auth/password/login", {account:String(body.account).trim(),password:body.password})
    : await upstream("/api/v1/auth/email/verify", {challenge_id:body.challenge_id,code:body.code});
  const credential = object(result.payload.data).sub_token;
  if (result.status !== 200 || result.payload.ok !== true || typeof credential !== "string" || !credential || credential.length > 160) {
    return c.json({error:result.status >= 500 ? "账号服务暂不可用" : result.status === 429 ? "请求过于频繁，请稍后再试" : "登录失败，请核对登录信息"},result.status >= 500 ? 503 : result.status === 429 ? 429 : 401);
  }
  const id = await ownerId(credential);
  if (!id) return c.json({error:"暂时无法加载 Lilyco 账号"},503);
  const token = await grantSession(storage.resourceStore(c.env),id,sessionToken(c.req.header("Cookie")));
  c.header("Set-Cookie",cookie(token,sessionAge));
  return c.json({ok:true});
});

app.get("/session", async c => {
  const raw = sessionToken(c.req.header("Cookie"));
  if (!raw) return c.json({error:"请先登录"},401);
  const store = storage.resourceStore(c.env);
  const identity = !("prepare" in store) ? await storage.readSession(store, await sha256(raw), second()) : await store.prepare("SELECT subject AS id FROM lilyco_resource_sessions WHERE digest=? AND expires_at>?")
    .bind(await sha256(raw),second()).first();
  return identity ? c.json(identity) : c.json({error:"请先登录"},401);
});

app.post("/logout", async c => {
  const token = sessionToken(c.req.header("Cookie"));
  const store = storage.resourceStore(c.env);
  if (token && !("prepare" in store)) await storage.revokeSession(store, await sha256(token));
  else if (token && "prepare" in store) await store.prepare("DELETE FROM lilyco_resource_sessions WHERE digest=?").bind(await sha256(token)).run();
  c.header("Set-Cookie",cookie("",0));
  return c.body(null,204);
});

app.get("/authorize", async c => {
  const client = c.req.query("client_id") || "";
  const state = c.req.query("state") || "";
  const challenge = c.req.query("code_challenge") || "";
  const target = callback(client);
  if (!target || !statePattern.test(state) || !opaquePattern.test(challenge)) {
    return c.json({error:"无效的应用授权请求"},400);
  }
  if (c.env.LILYCO_STUDIO_SSO === "1") {
    const key = random(), verifier = random();
    c.header("Set-Cookie", bridgeCookie(key, packFlow({client, state, challenge}, verifier)));
    return c.redirect(source + "/api/v1/account/authorize?" + new URLSearchParams({
      client_id: "issuer", state: key, code_challenge: await sha256(verifier),
    }), 303);
  }
  return continueSignIn(c, client, target, state, challenge, sessionToken(c.req.header("Cookie")));
});

app.get("/studio/callback", async c => {
  if (c.env.LILYCO_STUDIO_SSO !== "1") return c.notFound();
  const key = c.req.query("state") || "", code = c.req.query("code") || "";
  const flow = readFlow(c.req.header("Cookie") || "", key);
  if (!flow || !opaquePattern.test(code) || !callback(flow.client)
      || !statePattern.test(flow.state) || !opaquePattern.test(flow.challenge)) {
    return c.json({error:"登录请求已过期，请从应用重新登录"},400);
  }
  c.header("Set-Cookie", bridgeCookie(key, ""));
  const result = await upstream("/api/v1/account/token", {
    client_id: "issuer", code, code_verifier: flow.verifier,
  });
  const owner = result.payload.owner_id;
  if (result.status !== 200 || typeof owner !== "number" || !Number.isSafeInteger(owner) || owner < 1) {
    return c.json({error:"主站授权未完成，请从应用重新登录"},401);
  }
  // No second long-lived browser session. Each app authorization checks Studio.
  const raw = await grantSession(storage.resourceStore(c.env), owner, "", codeAge + 30);
  return continueSignIn(c, flow.client, callback(flow.client)!, flow.state, flow.challenge, raw);
});

async function continueSignIn(c: Context<Env>, client: string, target: string, state: string, challenge: string, raw: string) {
  if (raw) {
    const now = second(), code = random(), db = storage.resourceStore(c.env);
    if (!("prepare" in db)) {
      const issued = await storage.issueGrant(db, await sha256(code), {
        session: await sha256(raw), client, proof: challenge, expires: now + codeAge,
      }, now);
      if (issued) return c.redirect(target + "?" + new URLSearchParams({code,state}),303);
    } else {
      const result = await db.batch([
        db.prepare("DELETE FROM lilyco_resource_codes WHERE digest IN (SELECT digest FROM lilyco_resource_codes WHERE expires_at<=? LIMIT 256)").bind(now),
        db.prepare("INSERT INTO lilyco_resource_codes(digest,session_digest,client,challenge,expires_at) " +
          "SELECT ?,digest,?,?,? FROM lilyco_resource_sessions WHERE digest=? AND expires_at>?")
          .bind(await sha256(code),client,challenge,now+codeAge,await sha256(raw),now),
      ]);
      if (result[1].meta.changes === 1) return c.redirect(target + "?" + new URLSearchParams({code,state}),303);
    }
  }
  if (c.env.LILYCO_STUDIO_SSO === "1") return c.json({error:"授权服务暂不可用"},503);
  return c.redirect(origin + "/lilyco-account?" + new URLSearchParams({
    client_id:client,state,code_challenge:challenge,
  }),303);
}

app.post("/token", async c => {
  const body = object(await c.req.json().catch(()=>null));
  if (typeof body.client_id !== "string" || !callback(body.client_id)
      || typeof body.code !== "string" || !opaquePattern.test(body.code)
      || typeof body.code_verifier !== "string" || !verifierPattern.test(body.code_verifier)) {
    return c.json({error:"无效的应用授权请求"},400);
  }
  const identity = await exchangeLilycoGrant(storage.resourceStore(c.env), body.client_id, body.code, body.code_verifier);
  return identity ? c.json(identity) : c.json({error:"授权码已失效"},401);
});

export async function exchangeLilycoGrant(db: storage.ResourceStore, client: string, rawCode: string, verifier: string) {
  if (!("prepare" in db)) return storage.redeemGrant(db, await sha256(rawCode), {client, proof: await sha256(verifier)}, second());
  await prepareLilycoIssuer(db);
  const now = second(), code = await sha256(rawCode), proof = await sha256(verifier);
  const [identity, deleted] = await db.batch<{ id:string }>([
    db.prepare("SELECT s.subject AS id FROM lilyco_resource_codes c JOIN lilyco_resource_sessions s " +
      "ON s.digest=c.session_digest WHERE c.digest=? AND c.client=? AND c.challenge=? AND c.expires_at>? AND s.expires_at>?")
      .bind(code,client,proof,now,now),
    db.prepare("DELETE FROM lilyco_resource_codes WHERE digest=? AND client=? AND challenge=? AND expires_at>?")
      .bind(code,client,proof,now),
  ]);
  return deleted.meta.changes === 1 ? identity.results[0] ?? null : null;
}

export const createLilycoIssuer = () => app;
