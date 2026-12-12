import rules from "../../../shared/reading.json" with { type: "json" };
export type Task = keyof typeof rules.labels;
type Daily = {
  day: string;
  works: string[];
  tasks: Task[];
  memberUntil: number;
};
type Change =
  | { kind: "read" | "check"; work: string }
  | { kind: "reward"; task: Task }
  | { kind: "membership"; active: boolean }
  | { kind: "status" };
export const dayOf = (now: number) =>
  new Date(now + 8 * 3600000).toISOString().slice(0, 10);
function summary(state: Daily, now: number) {
  const member = state.memberUntil > now;
  const base = member ? rules.member : rules.free;
  const total = base + state.tasks.length * rules.reward;
  return {
    day: state.day,
    member,
    memberUntil: state.memberUntil,
    base,
    total,
    used: state.works.length,
    remaining: Math.max(0, total - state.works.length),
    tasks: state.tasks,
  };
}
export class Exhausted extends Error {}
export function transition(old: Daily | null, change: Change, now: number) {
  const day = dayOf(now);
  const state: Daily =
    old?.day === day
      ? structuredClone(old)
      : { day, works: [], tasks: [], memberUntil: old?.memberUntil ?? 0 };
  let changed = false;
  if (
    change.kind === "membership" &&
    change.active !== state.memberUntil > now
  ) {
    state.memberUntil = change.active
      ? now + rules.membershipDays * 86400000
      : 0;
    changed = true;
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
