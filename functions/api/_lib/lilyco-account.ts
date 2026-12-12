import type {ResourceBindings, ResourceStore} from "./resource-store";
import { communityUserId } from "./lilyco-community-link";
import { exchangeLilycoGrant } from "./lilyco-issuer";

const issuer = "https://moji.lilyco42.top/api/lilyco";
const pendingCookie = "__Host-moji_lilyco_pending";
const opaque = /^[A-Za-z0-9_-]{43}$/;

export type LilycoAccountBindings = ResourceBindings & { LILYCO_ACCOUNT_ENABLED?: string };
export type MojiAccount = { id: string; username: string };

function base64url(data: Uint8Array) {
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function random() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function lilycoAccountEnabled(env: LilycoAccountBindings) {
  return env.LILYCO_ACCOUNT_ENABLED === "1";
}

export function pendingHeader(payload: string, maxAge: number) {
  return `${pendingCookie}=${payload}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Lax`;
}

export async function beginLilycoLogin(user: MojiAccount | null) {
  const state = random();
  const verifier = random();
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    client_id: "moji",
    state,
    code_challenge: base64url(new Uint8Array(hash)),
  });
  return {
    redirect: `${issuer}/authorize?${query}`,
    cookie: pendingHeader([state, verifier, user?.id ?? ""].join("."), 600),
  };
}

export async function acceptLilycoLogin(db: ResourceStore, url: string, cookie: string | undefined, user: MojiAccount | null) {
  const query = new URL(url).searchParams;
  const code = query.get("code");
  const state = query.get("state");
  const matches = (cookie ?? "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(pendingCookie + "="));
  if (matches.length !== 1 || !code || !opaque.test(code)) return null;
  const [expected, verifier, userId] = matches[0].slice(pendingCookie.length + 1).split(".");
  if (state !== expected || !opaque.test(expected) || !opaque.test(verifier) || userId !== (user?.id ?? "")) return null;
  return (await exchangeLilycoGrant(db, "moji", code, verifier))?.id ?? null;
}

export async function findOrLinkLilycoAccount(db: D1Database, links: ResourceStore, subject: string, legacy: MojiAccount | null) {
  const id = await communityUserId(links, subject, legacy?.id);
  if (!id) return null;
  if (id === "lilyco:" + subject) {
    const name = "lyco_" + subject.replace(/-/g, "").slice(0, 19);
    const unavailable = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2,"0")).join("");
    await db.prepare(
      "INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
    ).bind(id, name, unavailable, unavailable.slice(0, 32), Math.floor(Date.now() / 1000)).run();
  }
  return db.prepare("SELECT id,username FROM social_users WHERE id=?").bind(id).first<MojiAccount>();
}
