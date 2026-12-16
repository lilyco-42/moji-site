export type ResourceStore = D1Database | R2Bucket;
export type ResourceBindings = {
  LILYCO_STORE?: string;
  LILYCO_STUDIO_SSO?: string;
  WISHES?: R2Bucket;
  MOJI_CATALOG_DB?: D1Database;
  DB?: D1Database;
};

export function resourceStore(env: ResourceBindings): ResourceStore {
  const store = env.LILYCO_STORE === "r2" ? env.WISHES : env.MOJI_CATALOG_DB ?? env.DB;
  if (!store) throw new Error("Missing resource store");
  return store;
}

const root = "resource-account/v1/";
const createOnly = {onlyIf: {etagDoesNotMatch: "*"}};

export async function checkBucket(bucket: R2Bucket) {
  const key = root + "ready";
  if (!await bucket.head(key)) {
    await bucket.put(key, "1", createOnly);
    if (!await bucket.head(key)) throw new Error("Account storage unavailable");
  }
}

export async function reserveAttempt(bucket: R2Bucket, digest: string, cap: number) {
  // Each slot is immutable, even when several attempts arrive within one second.
  for (let slot = 0; slot < cap; slot++) {
    const key = root + "temp/rate/" + digest + "/" + slot;
    if (await bucket.put(key, "1", createOnly)) return true;
  }
  return false;
}

async function subjectFor(bucket: R2Bucket, digest: string) {
  const key = root + "subject/" + digest;
  const existing = await bucket.get(key);
  if (existing) return existing.text();
  const subject = crypto.randomUUID();
  if (await bucket.put(key, subject, createOnly)) return subject;
  const winner = await bucket.get(key);
  if (!winner) throw new Error("Missing account mapping");
  return winner.text();
}

type Session = {id: string; expires: number};
const sessions = root + "temp/session/";
export async function createSession(bucket: R2Bucket, account: string, digest: string, expires: number) {
  const id = await subjectFor(bucket, account);
  if (!await bucket.put(sessions + digest, JSON.stringify({id, expires}), createOnly)) {
    throw new Error("Session collision");
  }
}

export async function readSession(bucket: R2Bucket, digest: string, now: number) {
  const entry = await bucket.get(sessions + digest);
  const session = await entry?.json<Session>();
  return session && session.expires > now ? {id: session.id} : null;
}

export function revokeSession(bucket: R2Bucket, digest: string) {
  return bucket.delete(sessions + digest);
}

type Grant = {session: string; client: string; proof: string; expires: number};
const grants = root + "temp/grant/";
export async function issueGrant(bucket: R2Bucket, digest: string, grant: Grant, now: number) {
  if (!await readSession(bucket, grant.session, now)) return false;
  return Boolean(await bucket.put(grants + digest, JSON.stringify(grant), createOnly));
}

export async function redeemGrant(bucket: R2Bucket, digest: string, check: Omit<Grant,"session"|"expires">, now: number) {
  const key = grants + digest;
  const entry = await bucket.get(key);
  if (!entry) return null;
  const grant = await entry.json<Grant>();
  if (grant.expires <= now || grant.client !== check.client || grant.proof !== check.proof) return null;
  // A separate create-only claim avoids overwriting a freshly issued grant.
  const consumed = await bucket.put(root + "temp/used/" + digest, "1", createOnly);
  return consumed ? readSession(bucket, grant.session, now) : null;
}

// One conditional update enforces uniqueness in both directions for the community.
export async function linkProfile(bucket: R2Bucket, subject: string, current?: string) {
  const key = root + "community";
  const proposed = current ?? "lilyco:" + subject;
  for (let attempt = 0; attempt < 3; attempt++) {
    const entry = await bucket.get(key);
    const links = await entry?.json<Record<string,string>>() ?? {};
    if (Object.hasOwn(links, subject)) {
      return !current || links[subject] === current ? links[subject] : null;
    }
    if (Object.values(links).includes(proposed)) return null;
    links[subject] = proposed;
    const options = entry ? {onlyIf: {etagMatches: entry.etag}} : createOnly;
    if (await bucket.put(key, JSON.stringify(links), options)) return proposed;
  }
  throw new Error("Concurrent profile update");
}

// Only short-lived, non-reusable keys are eligible. Authorization checks expiry independently.
export async function sweepExpired(bucket: R2Bucket) {
  const kind = ["grant", "used", "session", "rate"][Math.floor(Math.random() * 4)];
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const prefix = root + "temp/" + kind + "/" + alphabet[Math.floor(Math.random() * alphabet.length)];
  const page = await bucket.list({prefix, limit: 500});
  const cutoff = Date.now() - (kind === "session" ? 8 : 1) * 86400000;
  const expired = page.objects.filter(item => item.uploaded.getTime() < cutoff);
  if (expired.length) await bucket.delete(expired.map(item => item.key));
}
