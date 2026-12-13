export type QuotaLevel = "ok" | "warn" | "critical" | "exhausted";

export type SiteQuotaSnapshot = {
  day: string;
  used: number;
  limit: number;
  pct: number;
  level: QuotaLevel;
  resetAt: string;
  source: "cloudflare" | "sampled";
  updatedAt: string;
};

export type SiteQuotaEnv = {
  WISHES?: R2Bucket;
  CLOUDFLARE_ANALYTICS_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CF_DAILY_QUOTA_LIMIT?: string;
};

const DEFAULT_DAILY_LIMIT = 100_000;
const SAMPLE_STRIDE = 25;

// Per-isolate in-memory counter to batch writes and avoid burning R2 ops on every request.
let memDay = "";
let memPending = 0;
let memLastFlush = 0;

export function utcDayOf(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function nextUtcResetIso(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  return new Date(next).toISOString();
}

export function classifyQuotaLevel(used: number, limit: number): QuotaLevel {
  if (used >= limit) return "exhausted";
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  if (pct >= 90) return "critical";
  if (pct >= 70) return "warn";
  return "ok";
}

/**
 * Lightweight sampled counter invoked from middleware.
 * Only touches R2 once every SAMPLE_STRIDE requests or every 30s per isolate.
 */
export function recordSampledHit(
  bucket: R2Bucket | undefined,
  ctx?: { waitUntil?: (promise: Promise<unknown>) => void },
): void {
  if (!bucket) return;
  const now = Date.now();
  const day = utcDayOf(now);
  if (memDay !== day) {
    memDay = day;
    memPending = 0;
    memLastFlush = now;
  }
  memPending += 1;
  if (memPending < SAMPLE_STRIDE && now - memLastFlush < 30_000) return;

  const delta = memPending;
  memPending = 0;
  memLastFlush = now;

  const flush = async () => {
    const key = `site-quota/v1/${day}.json`;
    try {
      const obj = await bucket.get(key);
      const prev = obj ? ((await obj.json<{ used?: number }>().catch(() => null))?.used ?? 0) : 0;
      const nextUsed = Math.max(0, Number(prev) || 0) + delta;
      await bucket.put(
        key,
        JSON.stringify({ day, used: nextUsed, updatedAt: new Date().toISOString() }),
      );
    } catch {
      // Never impact user requests on telemetry failure
    }
  };

  if (ctx?.waitUntil) {
    ctx.waitUntil(flush());
  } else {
    void flush();
  }
}

async function queryCloudflareDailyInvocations(
  accountId: string,
  token: string,
  day: string,
): Promise<number | null> {
  const since = `${day}T00:00:00Z`;
  const until = new Date().toISOString();
  const query = `
    query ($accountTag: string!, $since: Time!, $until: Time!) {
      viewer {
        accounts(filter: { accountTag: $accountTag }) {
          workersInvocationsAdaptive(
            filter: { datetime_geq: $since, datetime_leq: $until }
            limit: 100
          ) {
            sum { requests }
          }
          pagesFunctionsInvocationsAdaptiveGroups(
            filter: { datetime_geq: $since, datetime_leq: $until }
            limit: 100
          ) {
            sum { requests }
          }
        }
      }
    }
  `;
  try {
    const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query,
        variables: { accountTag: accountId, since, until },
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as {
      data?: {
        viewer?: {
          accounts?: Array<{
            workersInvocationsAdaptive?: Array<{ sum?: { requests?: number } }>;
            pagesFunctionsInvocationsAdaptiveGroups?: Array<{ sum?: { requests?: number } }>;
          }>;
        };
      };
    } | null;
    const acc = json?.data?.viewer?.accounts?.[0];
    if (!acc) return null;
    const wSum = (acc.workersInvocationsAdaptive ?? []).reduce(
      (sum, row) => sum + Number(row.sum?.requests ?? 0),
      0,
    );
    const pSum = (acc.pagesFunctionsInvocationsAdaptiveGroups ?? []).reduce(
      (sum, row) => sum + Number(row.sum?.requests ?? 0),
      0,
    );
    return wSum + pSum;
  } catch {
    return null;
  }
}

export async function readSiteQuota(env: SiteQuotaEnv): Promise<SiteQuotaSnapshot> {
  const nowMs = Date.now();
  const day = utcDayOf(nowMs);
  const limit = Math.max(1000, Number(env.CF_DAILY_QUOTA_LIMIT) || DEFAULT_DAILY_LIMIT);
  const resetAt = nextUtcResetIso(nowMs);

  // 1. Prefer exact Cloudflare GraphQL Analytics when configured
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ANALYTICS_TOKEN) {
    const cfCount = await queryCloudflareDailyInvocations(
      env.CLOUDFLARE_ACCOUNT_ID,
      env.CLOUDFLARE_ANALYTICS_TOKEN,
      day,
    );
    if (cfCount !== null) {
      const pct = Math.min(100, Math.round((cfCount / limit) * 1000) / 10);
      return {
        day,
        used: cfCount,
        limit,
        pct,
        level: classifyQuotaLevel(cfCount, limit),
        resetAt,
        source: "cloudflare",
        updatedAt: new Date(nowMs).toISOString(),
      };
    }
  }

  // 2. Fallback to lightweight R2 sampled counter
  let used = memDay === day ? memPending : 0;
  let updatedAt = new Date(nowMs).toISOString();
  if (env.WISHES) {
    const obj = await env.WISHES.get(`site-quota/v1/${day}.json`).catch(() => null);
    if (obj) {
      const parsed = await obj.json<{ used?: number; updatedAt?: string }>().catch(() => null);
      used = Math.max(0, Number(parsed?.used) || 0) + (memDay === day ? memPending : 0);
      if (parsed?.updatedAt) updatedAt = parsed.updatedAt;
    }
  }
  const pct = Math.min(100, Math.round((used / limit) * 1000) / 10);
  return {
    day,
    used,
    limit,
    pct,
    level: classifyQuotaLevel(used, limit),
    resetAt,
    source: "sampled",
    updatedAt,
  };
}
