import { html } from "hono/html";
import {exchangeLilycoGrant} from "./lilyco-issuer";
import {resourceStore} from "./resource-store";
import {
  acceptLilycoLogin, beginLilycoLogin, findOrLinkLilycoAccount, lilycoAccountEnabled, pendingHeader,
  type LilycoAccountBindings,
} from "./lilyco-account";
import { coarseLoginDevice, readLoginDevice } from "./login-device";
import { sameMojiOrigin } from "./same-origin";
import { reserveSignup } from "./registration-guard";
import { Hono, type Context } from "hono";

import { bodyLimit } from "hono/body-limit";
import { consumePasswordResetCode, emailAddress, emailEnabled, emailState, sendEmailCode, sendPasswordResetCode, verifyEmailCode, type EmailBindings } from "./social-email";

import { moderationEnabled, type ModerationBindings } from "./social-admin-moderation";

type AuthEnv = { Bindings: EmailBindings & ModerationBindings & LilycoAccountBindings };
type SessionContext = {
  env: { DB?: D1Database } & ModerationBindings;
  req: { header(name: string): string | undefined };
};
type PublicUser = { id: string; username: string };
type UserRow = PublicUser & { password_hash: string; salt: string };

const COOKIE = "__Host-moji_session";
const SSO_COOKIE = "lilyco_session";
const LILYCO_SITE_COOKIE = "__Host-moji_lilyco";
const SESSION_AGE = 7 * 24 * 60 * 60;
const BODY_LIMIT = 2048;
const HASH_ITERATIONS = 100_000;
const WINDOW_SECONDS = 15 * 60;
const encoder = new TextEncoder();

function seconds() {
  return Math.floor(Date.now() / 1000);
}

function hex(data: ArrayBuffer | Uint8Array) {
  return Array.from(data instanceof Uint8Array ? data : new Uint8Array(data), (n) => n.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string) {
  const data = new Uint8Array(value.length / 2);
  for (let i = 0; i < data.length; i++) data[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return data;
}

async function sha256(text: string) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

async function passwordHash(password: string, salt: string) {
  // Workers caps a PBKDF2 operation at 100,000 iterations. Use unique random salts.
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromHex(salt), iterations: HASH_ITERATIONS }, key, 256,
  ));
}

function equalDigest(given: string, stored: string) {
  if (given.length !== stored.length) return false;
  let different = 0;
  for (let i = 0; i < given.length; i++) different |= given.charCodeAt(i) ^ stored.charCodeAt(i);
  return different === 0;
}

function lilycoSiteToken(c: SessionContext) {
  const fields = (c.req.header("Cookie") ?? "").split(";").map(field => field.trim());
  const token = fields.find(field => field.startsWith(LILYCO_SITE_COOKIE + "="))?.split("=")[1];
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function sessionTokens(c: SessionContext): string[] {
  const token = lilycoSiteToken(c);
  if (token) return [token];
  const raw = c.req.header("Cookie") ?? "";
  const out: string[] = [];
  for (const field of raw.split(";")) {
    const pair = field.trim();
    if (pair.startsWith(COOKIE + "=")) {
      const token = pair.slice(COOKIE.length + 1);
      if (/^[a-f0-9]{64}$/.test(token) && !out.includes(token)) out.push(token);
    } else if (pair.startsWith(SSO_COOKIE + "=")) {
      const token = pair.slice(SSO_COOKIE.length + 1);
      if (/^[a-f0-9]{64}$/.test(token) && !out.includes(token)) out.push(token);
    }
  }
  return out;
}

function sessionToken(c: SessionContext) {
  return sessionTokens(c)[0] ?? null;
}

export async function getSocialUser(c: SessionContext): Promise<PublicUser | null> {
  const tokens = sessionTokens(c);
  if (!tokens.length || !c.env.DB) return null;
  const now = seconds();
  const hashes = await Promise.all(tokens.map((t) => sha256(t)));
  const guarding = moderationEnabled(c.env);
  const placeholders = hashes.map(() => "?").join(",");
  const statement = c.env.DB.prepare(
    `SELECT u.id, u.username FROM social_sessions s JOIN social_users u ON u.id=s.user_id WHERE s.token_hash IN (${placeholders}) AND s.expires_at>?` +
    (guarding ? " AND NOT EXISTS (SELECT 1 FROM moji_social_user_bans b WHERE b.user_id=u.id AND (b.expires_at IS NULL OR b.expires_at>?))" : "") +
    " ORDER BY s.expires_at DESC LIMIT 1",
  );
  return (guarding ? statement.bind(...hashes, now, now) : statement.bind(...hashes, now)).first<PublicUser>();
}

function cookie(token: string, maxAge: number, name = COOKIE) {
  return name + "=" + token + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Strict";
}

function ssoCookie(c: Context<AuthEnv>, token: string, maxAge: number) {
  let host = "";
  let originHost = "";
  try {
    host = new URL(c.req.url).hostname.toLowerCase();
  } catch {
    host = "";
  }
  try {
    const origin = c.req.header("origin");
    if (origin) originHost = new URL(origin).hostname.toLowerCase();
  } catch {
    originHost = "";
  }
  const isLilyco =
    host === "lilyco42.top" ||
    host.endsWith(".lilyco42.top") ||
    host === "moji-1cx.pages.dev" ||
    originHost === "lilyco42.top" ||
    originHost.endsWith(".lilyco42.top");
  if (!isLilyco) return null;
  return SSO_COOKIE + "=" + token + "; Domain=.lilyco42.top; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Lax";
}

function setSessionCookies(c: Context<AuthEnv>, token: string, maxAge: number, siteOnly = false) {
  c.header("Set-Cookie", cookie(token, maxAge, siteOnly ? LILYCO_SITE_COOKIE : COOKIE));
  c.header("Set-Cookie", cookie("", 0, siteOnly ? COOKIE : LILYCO_SITE_COOKIE), { append: true });
  const shared = ssoCookie(c, siteOnly ? "" : token, siteOnly ? 0 : maxAge);
  if (shared) c.header("Set-Cookie", shared, { append: true });
}

async function issueSession(c: Context<AuthEnv>, db: D1Database, user: PublicUser, extra:Record<string,unknown>={}, recordDevice=false, siteOnly=false) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const oldToken = sessionToken(c);
  const tokenHash = await sha256(token);
  const now = seconds(), expires = now + SESSION_AGE;
  const guarding = moderationEnabled(c.env);
  const insert = guarding
    ? db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?))").bind(tokenHash,user.id,expires,user.id,now)
    : db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(tokenHash,user.id,expires);
  const statements = [insert];
  if (oldToken) statements.push(db.prepare("DELETE FROM social_sessions WHERE token_hash=?").bind(await sha256(oldToken)));
  const [issued] = await db.batch(statements);
  if (guarding && !issued?.meta.changes) return c.json({ok:false,error:"此账号已被封禁"},403);
  if (recordDevice && issued?.meta.changes) {
    await db.prepare("UPDATE social_sessions SET device_summary=CASE WHEN token_hash=? THEN ? ELSE NULL END WHERE user_id=? AND (token_hash=? OR device_summary IS NOT NULL)")
      .bind(tokenHash,JSON.stringify(coarseLoginDevice(c.req.header("user-agent"))),user.id,tokenHash).run().catch(()=>{});
  }
  setSessionCookies(c, token, SESSION_AGE, siteOnly);
  return c.json({ ok: true, user, ...extra });
}

async function readCredentials(c: Context<AuthEnv>, registering: boolean) {
  const type = c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new Error("请发送 JSON 请求");
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new Error("请输入用户名和密码");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > BODY_LIMIT) {
        await reader.cancel().catch(() => {});
        throw new Error("请求内容过长");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, pos);
    pos += chunk.length;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buffer));
  } catch {
    throw new Error("请求格式不正确");
  }
  if (!raw || typeof raw !== "object" || !("username" in raw) || !("password" in raw)
    || typeof raw.username !== "string" || typeof raw.password !== "string") {
    throw new Error("请输入用户名和密码");
  }
  const username = raw.username.trim().normalize("NFKC").toLowerCase().normalize("NFKC");
  if (!/^[\p{L}\p{N}_]{3,24}$/u.test(username)) throw new Error("用户名须为 3–24 个字母、数字或下划线");
  const password = raw.password;
  if (!password.length || encoder.encode(password).length > 128 || (registering && Array.from(password).length < 12)) {
    throw new Error("密码须至少 12 个字符，最多 128 字节");
  }
  return { username, password, email: emailAddress("email" in raw ? raw.email : null), recordDevice: !registering && "recordDevice" in raw && raw.recordDevice===true };
}

function validOrigin(c: Context<AuthEnv>) {
  return sameMojiOrigin(c.req.url, c.req.header("origin"));
}

async function mayAttempt(c: Context<AuthEnv>, db: D1Database, action: "login") {
  const now = seconds();
  const ip = (c.req.header("CF-Connecting-IP") ?? "local").slice(0, 64);
  const bucket = Math.floor(now / WINDOW_SECONDS);
  const key = await sha256(action + ":" + bucket + ":" + ip);
  const row = await db.prepare(
    "INSERT INTO social_auth_limits(bucket_key,expires_at,attempts) VALUES(?,?,1) "
    + "ON CONFLICT(bucket_key) DO UPDATE SET attempts=social_auth_limits.attempts+1 WHERE social_auth_limits.attempts<? RETURNING attempts",
  ).bind(key, (bucket + 1) * WINDOW_SECONDS, 20).first<{ attempts: number }>();
  // Bound retention without growing every request into a cleanup query.
  if (crypto.getRandomValues(new Uint8Array(1))[0] < 4) {
    await db.batch([
      db.prepare("DELETE FROM social_auth_limits WHERE bucket_key IN (SELECT bucket_key FROM social_auth_limits WHERE expires_at<=? LIMIT 128)").bind(now),
      db.prepare("DELETE FROM social_sessions WHERE token_hash IN (SELECT token_hash FROM social_sessions WHERE expires_at<=? LIMIT 128)").bind(now),
    ]);
  }
  return !!row;
}

export function createAuthRoutes() {
  const auth = new Hono<AuthEnv>();
  auth.use("*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    const origin = c.req.header("origin");
    if (origin === "https://cutout.lilyco42.top") {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      c.header("Access-Control-Allow-Headers", "Content-Type");
      c.header("Vary", "Origin");
      if (c.req.method === "OPTIONS") return c.body(null, 204);
    }
    if (!c.env.DB) return c.json({ ok: false, error: "账号服务暂不可用" }, 503);
    if (c.req.method !== "GET" && !validOrigin(c)) return c.json({ ok: false, error: "仅接受站内操作" }, 403);
    await next();
  });
  auth.onError((_error, c) => c.json({ ok: false, error: "账号服务暂不可用，请稍后重试" }, 503));

  auth.get("/session", async c => {
    const user=await getSocialUser(c);
    if (user && !lilycoSiteToken(c)) {
      const rawCookie = c.req.header("Cookie") ?? "";
      const hasSso = rawCookie.split(";").some((p) => p.trim().startsWith(SSO_COOKIE + "="));
      const tok = sessionToken(c);
      if (!hasSso && tok) {
        const shared = ssoCookie(c, tok, SESSION_AGE);
        if (shared) c.header("Set-Cookie", shared);
      }
    }
    const state=user ? await emailState(c.env,user.id) : {email:null,pendingEmail:null};
    return c.json({ok:true,user,lilycoSession:!!user && !!lilycoSiteToken(c),emailEnabled:emailEnabled(c.env),lilycoEnabled:lilycoAccountEnabled(c.env),...state});
  });
  auth.use("/lilyco/cutout", bodyLimit({maxSize: 2048, onError: c => c.json({ok:false},413)}));
  auth.post("/lilyco/cutout", async c => {
    if (!lilycoAccountEnabled(c.env) || c.req.header("Origin") !== "https://cutout.lilyco42.top"
        || c.req.header("Cookie")) return c.json({ok:false},403);
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ok:false},400);
    const {code, verifier, previous} = body as Record<string,unknown>;
    const opaque = /^[A-Za-z0-9_-]{43}$/;
    if (typeof code !== "string" || !opaque.test(code) || typeof verifier !== "string" || !opaque.test(verifier)
        || (previous !== null && (typeof previous !== "string" || !/^[a-f0-9]{64}$/.test(previous)))) {
      return c.json({ok:false},400);
    }
    const store = resourceStore(c.env);
    const subject = await exchangeLilycoGrant(store, "cutout", code, verifier);
    if (!subject) return c.json({ok:false},401);
    // Only the existing community session can prove ownership of a legacy profile.
    const current = previous ? await getSocialUser({
      env: c.env, req: {header: name => name === "Cookie" ? COOKIE + "=" + previous : undefined},
    }) : null;
    if (previous && !current) return c.json({ok:false},401);
    const user = await findOrLinkLilycoAccount(c.env.DB!, store, subject.id, current);
    return user ? c.json(user) : c.json({ok:false},409);
  });

  auth.on(["GET", "POST"], "/lilyco/start", async c => {
    if (!lilycoAccountEnabled(c.env)) return c.notFound();
    const current = await getSocialUser(c);
    if (c.req.method === "POST") {
      if (c.req.header("Origin") !== "https://moji.lilyco42.top" || !current ||
          c.req.header("Content-Type") !== "application/x-www-form-urlencoded" ||
          (await c.req.parseBody()).profile !== current.id) {
        return c.text("账号发生变化，请重新进入登录页面。", 403);
      }
    } else if (current && !lilycoSiteToken(c)) {
      c.header("Content-Security-Policy", "frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
      c.header("Referrer-Policy", "same-origin");
      return c.html(html`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>确认关联 Lilyco 账号</title>
        <main style="max-width:28rem;margin:12vh auto;padding:20px;font:16px/1.7 system-ui;overflow-wrap:anywhere">
        <h2>关联已有墨页账号</h2>
        <p>你正在使用 <strong>${current.username}</strong>。继续后，该账号将关联到本浏览器当前登录或接下来登录的 Lilyco 账号。</p>
        <p>如果两个账号不都属于你，请取消并先退出原账号。</p>
        <form method="post"><input type="hidden" name="profile" value="${current.id}">
        <button style="min-height:44px;padding:0 20px;font-size:16px">确认关联并继续</button>
        <a style="padding:12px" href="/">取消</a></form></main></html>`);
    }
    c.header("Referrer-Policy", "no-referrer");
    const result = await beginLilycoLogin(current);
    c.header("Set-Cookie", result.cookie);
    return c.redirect(result.redirect, 303);
  });

  auth.get("/lilyco/callback", async c => {
    if (!lilycoAccountEnabled(c.env)) return c.notFound();
    c.header("Referrer-Policy", "no-referrer");
    const current = await getSocialUser(c);
    const links = resourceStore(c.env);
    const subject = await acceptLilycoLogin(links, c.req.url, c.req.header("Cookie"), current).catch(() => null);
    if (!subject) {
      c.header("Set-Cookie", pendingHeader("", 0));
      return c.redirect("/?account_error=lilyco#/account", 303);
    }
    const user = await findOrLinkLilycoAccount(c.env.DB!, links, subject, current);
    if (!user) {
      c.header("Set-Cookie", pendingHeader("", 0));
      return c.redirect("/?account_error=linked#/account", 303);
    }
    const session = await issueSession(c, c.env.DB!, user, {}, false, true);
    session.headers.append("Set-Cookie", pendingHeader("", 0));
    if (!session.ok) return session;
    const headers = new Headers(session.headers);
    headers.set("Location", "/#/account");
    headers.delete("Content-Type");
    return new Response(null, { status: 303, headers });
  });

  auth.use("/email/*", bodyLimit({maxSize:1024,onError:c=>c.json({error:"请求过长"},413)}));
  auth.post("/email/request",async c=>{
    const user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    const body=await c.req.json().catch(()=>null);
    const email=emailAddress(body?.email);
    if(!email) return c.json({error:"请输入有效邮箱"},400);
    const r=await sendEmailCode(c.env,user.id,email);
    return r.ok ? c.json({ok:true}) : c.json({error:r.error},r.status);
  });
  auth.post("/email/verify",async c=>{
    const user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    const body=await c.req.json().catch(()=>null);
    const r=await verifyEmailCode(c.env,user.id,body?.code);
    return r.ok ? c.json({ok:true}) : c.json({error:r.error},r.status);
  });

  auth.post("/register", async (c) => {
    let input: Awaited<ReturnType<typeof readCredentials>>;
    try { input = await readCredentials(c, true); }
    catch (error) { return c.json({ ok: false, error: (error as Error).message }, 400); }
    const db = c.env.DB!;
    if (emailEnabled(c.env) && !input.email) return c.json({error:"注册需要填写邮箱"},400);
    const quota=await reserveSignup(db,{ip:c.req.header("CF-Connecting-IP"),email:emailEnabled(c.env)?input.email:null,pepper:c.env.MOJI_EMAIL_PEPPER});
    if (!quota.ok) {
      c.header("Retry-After",String(quota.retryAfter));
      return c.json({ok:false,error:"注册请求暂时无法完成，请稍后再试或登录已有账号"},quota.status);
    }
    const user = { id: crypto.randomUUID(), username: input.username };
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const result = await db.prepare(
      "INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?) ON CONFLICT(username) DO NOTHING",
    ).bind(user.id, user.username, await passwordHash(input.password, salt), salt, seconds()).run();
    if (!result.meta.changes) return c.json({ ok: false, error: "用户名已被使用" }, 409);
    const delivery = emailEnabled(c.env) && input.email ? await sendEmailCode(c.env,user.id,input.email).catch(()=>null) : null;
    return issueSession(c,db,user,{emailEnabled:emailEnabled(c.env),verificationSent:delivery?.ok??false});
  });

  auth.post("/login", async (c) => {
    let input: Awaited<ReturnType<typeof readCredentials>>;
    try { input = await readCredentials(c, false); }
    catch (error) { return c.json({ ok: false, error: (error as Error).message }, 400); }
    const db = c.env.DB!;
    if (!await mayAttempt(c, db, "login")) return c.json({ ok: false, error: "登录过于频繁，请稍后再试" }, 429);
    const user = await db.prepare("SELECT id,username,password_hash,salt FROM social_users WHERE username=?")
      .bind(input.username).first<UserRow>();
    const hash = await passwordHash(input.password, user?.salt ?? "0".repeat(32));
    if (!equalDigest(hash, user?.password_hash ?? "0".repeat(64)) || !user) {
      return c.json({ ok: false, error: "用户名或密码不正确" }, 401);
    }
    return issueSession(c, db, { id: user.id, username: user.username },{},input.recordDevice);
  });

  auth.get("/login-device",async c=>{
    const user=await getSocialUser(c);
    if(!user)return c.json({error:"请先登录"},401);
    return c.json({device:await readLoginDevice(c.env.DB!,user.id)});
  });
  auth.delete("/login-device",async c=>{
    const user=await getSocialUser(c);
    if(!user)return c.json({error:"请先登录"},401);
    await c.env.DB!.prepare("UPDATE social_sessions SET device_summary=NULL WHERE user_id=? AND device_summary IS NOT NULL").bind(user.id).run();
    return c.json({ok:true});
  });

  auth.use("/password/*", bodyLimit({maxSize:1024,onError:c=>c.json({ok:false,error:"请求过长"},413)}));
  auth.post("/password/request", async (c) => {
    const body = await c.req.json().catch(() => null);
    const email = emailAddress(body?.email);
    if (!email) return c.json({ ok: false, error: "请输入有效的绑定邮箱" }, 400);
    const r = await sendPasswordResetCode(c.env, email);
    return r.ok
      ? c.json({ ok: true, message: "若该邮箱已绑定账号，重置验证码已发送（15 分钟内有效）" })
      : c.json({ ok: false, error: r.error }, r.status);
  });

  auth.post("/password/reset", async (c) => {
    const body = await c.req.json().catch(() => null);
    const email = emailAddress(body?.email);
    const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
    if (!email) return c.json({ ok: false, error: "请输入有效的绑定邮箱" }, 400);
    if (Array.from(newPassword).length < 12 || encoder.encode(newPassword).length > 128) {
      return c.json({ ok: false, error: "新密码须至少 12 个字符，最多 128 字节" }, 400);
    }
    const verified = await consumePasswordResetCode(c.env, email, body?.code);
    if (!verified.ok) return c.json({ ok: false, error: verified.error }, verified.status);
    const db = c.env.DB!;
    const user = await db.prepare("SELECT id, username FROM social_users WHERE id=?")
      .bind(verified.userId).first<PublicUser>();
    if (!user) return c.json({ ok: false, error: "账号不存在" }, 404);
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const hash = await passwordHash(newPassword, salt);
    await db.batch([
      db.prepare("UPDATE social_users SET password_hash=?, salt=? WHERE id=?").bind(hash, salt, user.id),
      db.prepare("DELETE FROM social_sessions WHERE user_id=?").bind(user.id),
    ]);
    return issueSession(c, db, user, { reset: true });
  });

  auth.post("/logout", async (c) => {
    const token = sessionToken(c);
    if (token) await c.env.DB!.prepare("DELETE FROM social_sessions WHERE token_hash=?").bind(await sha256(token)).run();
    setSessionCookies(c, "", 0);
    return c.json({ ok: true });
  });

  return auth;
}
