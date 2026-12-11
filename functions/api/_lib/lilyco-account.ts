const issuer = "https://lilyco42.top";
const pendingCookie = "__Host-moji_lilyco_pending";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const opaque = /^[A-Za-z0-9_-]{43}$/;

export type LilycoAccountBindings = { LILYCO_ACCOUNT_ENABLED?: string };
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
    redirect: `${issuer}/api/v1/account/authorize?${query}`,
    cookie: pendingHeader([state, verifier, user?.id ?? ""].join("."), 600),
  };
}

export async function acceptLilycoLogin(url: string, cookie: string | undefined, user: MojiAccount | null) {
  const query = new URL(url).searchParams;
  const code = query.get("code");
  const state = query.get("state");
  const matches = (cookie ?? "").split(";").map(value => value.trim())
    .filter(value => value.startsWith(pendingCookie + "="));
  if (matches.length !== 1 || !code || !opaque.test(code)) return null;
  const [expected, verifier, userId] = matches[0].slice(pendingCookie.length + 1).split(".");
  if (state !== expected || !opaque.test(expected) || !opaque.test(verifier) || userId !== (user?.id ?? "")) return null;
  const response = await fetch(issuer + "/api/v1/account/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: "moji", code, code_verifier: verifier }),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  const result: unknown = await response.json().catch(() => null);
  if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string" || !uuid.test(result.id)) return null;
  return result.id;
}

export async function findOrLinkLilycoAccount(db: D1Database, subject: string, legacy: MojiAccount | null) {
  const lookup = () => db.prepare(
    "SELECT u.id,u.username FROM moji_social_lilyco_accounts l JOIN social_users u ON u.id=l.user_id WHERE l.subject=?",
  ).bind(subject).first<MojiAccount>();
  const linked = await lookup();
  if (linked) return !legacy || linked.id === legacy.id ? linked : null;

  const id = legacy?.id ?? "lilyco:" + subject;
  const steps: D1PreparedStatement[] = [];
  if (!legacy) {
    const name = "lyco_" + subject.replace(/-/g, "").slice(0, 19);
    const unavailable = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2,"0")).join("");
    steps.push(db.prepare(
      "INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
    ).bind(id, name, unavailable, unavailable.slice(0, 32), Math.floor(Date.now() / 1000)));
  }
  steps.push(db.prepare(
    "INSERT INTO moji_social_lilyco_accounts(subject,user_id) VALUES(?,?) ON CONFLICT DO NOTHING",
  ).bind(subject, id));
  await db.batch(steps);
  const result = await lookup();
  return result?.id === id ? result : null;
}
