import rules from "../../../shared/reading.json" with { type: "json" };
import tiers from "../../../shared/membership-tiers.json" with { type: "json" };
export type Task = keyof typeof rules.labels;
export type MemberTier = "free" | "go" | "plus" | "pro";

export function isPaidTier(value: unknown): value is Exclude<MemberTier, "free"> {
  return value === "go" || value === "plus" || value === "pro";
}

type Daily = {
  day: string;
  works: string[];
  tasks: Task[];
  memberUntil: number;
  receipts?: Record<string, number>;
  tier?: Exclude<MemberTier, "free">;
  shares?: number;
  apiCalls?: number;
};

type Change =
  | { kind: "manage"; expected: number; previous: MemberTier; tier: MemberTier }
  | { kind: "read" | "check"; work: string }
  | { kind: "reward"; task: Task }
  | { kind: "membership"; active: boolean; tier?: Exclude<MemberTier, "free"> }
  | { kind: "receipt"; order: string; tier: Exclude<MemberTier, "free">; days: number; expires: number }
  | { kind: "share" }
  | { kind: "api_call" }
  | { kind: "status" };

export const dayOf = (now: number) =>
  new Date(now + 8 * 3600000).toISOString().slice(0, 10);

function activeTier(state: Daily, now: number): MemberTier {
  if (state.memberUntil <= now) return "free";
  return isPaidTier(state.tier) ? state.tier : "go";
}

function summary(state: Daily, now: number) {
  const tier = activeTier(state, now);
  const member = tier !== "free";
  const spec = tiers[tier];
  const base = spec.dailyWorks;
  const total = base + state.tasks.length * rules.reward;
  const sharesUsed = state.shares ?? 0;
  const apiUsed = state.apiCalls ?? 0;
  return {
    day: state.day,
    tier,
    member,
    memberUntil: state.memberUntil,
    base,
    total,
    used: state.works.length,
    remaining: Math.max(0, total - state.works.length),
    sharesUsed,
    sharesLimit: spec.dailyShares,
    sharesRemaining: Math.max(0, spec.dailyShares - sharesUsed),
    apiUsed,
    apiLimit: spec.dailyApiCalls,
    apiRemaining: Math.max(0, spec.dailyApiCalls - apiUsed),
    tasks: state.tasks,
  };
}

export class Exhausted extends Error {}

export function transition(old: Daily | null, change: Change, now: number) {
  const day = dayOf(now);
  const state: Daily =
    old?.day === day
      ? structuredClone(old)
      : {
          day,
          works: [],
          tasks: [],
          memberUntil: old?.memberUntil ?? 0,
          tier: old?.tier,
          receipts: old?.receipts,
          shares: 0,
          apiCalls: 0,
        };
  let changed = false;
  // Store the replay marker with the entitlement in the same conditional R2 write.
  if (change.kind === "receipt") {
    if (change.expires <= now) throw new Error("receipt_expired");
    const receipts = Object.fromEntries(Object.entries(state.receipts ?? {}).filter(([, until]) => until > now));
    if (!receipts[change.order]) {
      receipts[change.order] = change.expires;
      state.receipts = receipts;
      const start = state.tier === change.tier ? Math.max(now, state.memberUntil) : now;
      state.memberUntil = start + change.days * 86400000;
      state.tier = change.tier;
      changed = true;
    }
  }
  if (change.kind === "manage") {
    const active = activeTier(state, now);
    if (active !== change.previous || state.memberUntil !== change.expected || (active === "free" && change.tier === "free")) {
      throw new Error("stale_membership");
    }
    if (change.tier === "free") {
      state.memberUntil = 0;
      state.tier = undefined;
    } else {
      // Switching tiers preserves remaining time. Same-tier grants extend it.
      state.memberUntil = active !== "free" && active !== change.tier
        ? state.memberUntil : Math.max(now, state.memberUntil) + rules.membershipDays * 86400000;
      state.tier = change.tier;
    }
    changed = true;
  }
  if (change.kind === "membership") {
    const targetTier = change.active ? (change.tier ?? "go") : undefined;
    const currentlyActive = state.memberUntil > now;
    if (change.active !== currentlyActive || (change.active && state.tier !== targetTier)) {
      state.memberUntil = change.active ? now + rules.membershipDays * 86400000 : 0;
      state.tier = targetTier;
      changed = true;
    }
  }
  if (
    (change.kind === "read" || change.kind === "check") &&
    !state.works.includes(change.work)
  ) {
    if (!summary(state, now).remaining) throw new Exhausted();
    if (change.kind === "read") {
      state.works.push(change.work);
      changed = true;
    }
  }
  if (change.kind === "share") {
    const s = summary(state, now);
    if (!s.sharesRemaining) throw new Exhausted();
    state.shares = (state.shares ?? 0) + 1;
    changed = true;
  }
  if (change.kind === "api_call") {
    const s = summary(state, now);
    if (!s.apiRemaining) throw new Exhausted();
    state.apiCalls = (state.apiCalls ?? 0) + 1;
    changed = true;
  }
  if (change.kind === "reward" && !state.tasks.includes(change.task)) {
    state.tasks.push(change.task);
    changed = true;
  }
  return { state, changed, quota: summary(state, now) };
}

// One object per reader. Conditional writes serialize devices without a global hot key.
export async function ledger(bucket: R2Bucket, user: string, change: Change) {
  const key = "reader/v1/" + encodeURIComponent(user);
  for (let attempt = 0; attempt < 6; attempt++) {
    const item = await bucket.get(key);
    const old = item ? await item.json<Daily>() : null;
    const { state, changed, quota } = transition(old, change, Date.now());
    if (!changed) return quota;
    const onlyIf = item
      ? { etagMatches: item.etag }
      : { etagDoesNotMatch: "*" };
    if (await bucket.put(key, JSON.stringify(state), { onlyIf })) return quota;
    await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
  }
  throw new Error("reader_conflict");
}

export function post(kind: unknown, body: string, score: unknown) {
  if (kind !== "recommend" && kind !== "review" && kind !== "rating")
    return null;
  if (
    Array.from(body.replace(/\s/gu, "")).length < rules.minimum ||
    new Set(body).size < 4
  )
    return null;
  if (
    kind === "rating" &&
    !(
      typeof score === "number" &&
      Number.isInteger(score) &&
      score >= 1 &&
      score <= 5
    )
  )
    return null;
  const label =
    rules.labels[kind] + (kind === "rating" ? " " + String(score) + "/5" : "");
  return { task: kind as Task, body: "【" + label + "】" + body };
}
