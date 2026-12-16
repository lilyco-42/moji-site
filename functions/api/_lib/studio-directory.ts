import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { readLoginDevice } from "./login-device";
import { ledger, isPaidTier } from "./reading";
import { getUnifiedWalletState } from "./unified-wallet";
import { resourceStore, type ResourceBindings } from "./resource-store";

type Env = ResourceBindings & {
  WISHES: R2Bucket;
  DB: D1Database;
  LILYCO_MOJI_DIRECTORY_KEY?: string;
  MOJI_ADMIN_USER_ID?: string;
};
const bytes = new TextEncoder();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
async function mapping(env: Env, owner: number) {
  const store = resourceStore(env);
  if ("prepare" in store) {
    const row = await store
      .prepare(
        "SELECT a.subject,l.user_id FROM lilyco_resource_accounts a LEFT JOIN lilyco_resource_community_links l ON l.subject=a.subject WHERE a.upstream_id=?",
      )
      .bind(owner)
      .first<{ subject: string; user_id: string | null }>();
    return { subject: row?.subject, profile: row?.user_id };
  }
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes.encode("owner:" + owner)),
  );
  const key = btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const subject = await (
    await store.get("resource-account/v1/subject/" + key)
  )?.text();
  if (!subject || !uuid.test(subject)) return {};
  const links = await (
    await store.get("resource-account/v1/community")
  )?.json<Record<string, string>>();
  return { subject, profile: links?.[subject] };
}

export function directoryRoutes() {
  const router = new Hono<{ Bindings: Env }>();
  router.onError((_err, c) => c.json({ ok: false }, 503));
  router.post(
    "/account",
    bodyLimit({ maxSize: 2048, onError: (c) => c.json({ ok: false }, 413) }),
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      const key = c.env.LILYCO_MOJI_DIRECTORY_KEY?.trim();
      const sig = c.req.header("X-Lilyco-Signature") ?? "";
      if (!key || key.length < 32 || !/^[\w-]{43}$/.test(sig))
        return c.notFound();
      const body = await c.req.text();
      const hmac = await crypto.subtle.importKey(
        "raw",
        bytes.encode(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const signature = Uint8Array.from(
        atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "="),
        (v) => v.charCodeAt(0),
      );
      if (
        !(await crypto.subtle.verify(
          "HMAC",
          hmac,
          signature,
          bytes.encode(body),
        ))
      )
        return c.notFound();
      const { nonce, time, owner, kind, until, reason, previous } =
        JSON.parse(body);
      if (
        !uuid.test(nonce) ||
        !Number.isSafeInteger(time) ||
        Math.abs(Date.now() / 1000 - time) > 60 ||
        !Number.isSafeInteger(owner) ||
        owner < 1
      )
        return c.json({ ok: false }, 400);
      const { subject, profile } = await mapping(c.env, owner);
      if (!subject || !profile)
        return kind === "lookup"
          ? c.json({ ok: true, subject, linked: false })
          : c.json({ ok: false }, 409);
      if (
        !uuid.test(subject) ||
        !(uuid.test(profile) || profile === "lilyco:" + subject)
      )
        return c.json({ ok: false }, 409);
      const user = await c.env.DB.prepare(
        "SELECT username FROM social_users WHERE id=?",
      )
        .bind(profile)
        .first<{ username: string }>();
      if (!user) return c.json({ ok: false }, 409);
      const bucket = c.env.WISHES;
      const canManage =
        !!c.env.MOJI_ADMIN_USER_ID && profile !== c.env.MOJI_ADMIN_USER_ID;
      if (kind === "lookup") {
        const [member, device, wallet, ban] = await Promise.all([
          ledger(bucket, profile, { kind: "status" }),
          readLoginDevice(c.env.DB, profile).catch(() => null),
          getUnifiedWalletState(c.env, profile).catch(() => null),
          c.env.DB.prepare(
            "SELECT expires_at FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?)",
          )
            .bind(profile, Math.floor(Date.now() / 1000))
            .first()
            .then(Boolean)
            .catch(() => null),
        ]);
        return c.json({
          ok: true,
          subject,
          linked: true,
          username: user.username,
          canManage,
          device,
          ban,
          tier: member.tier,
          until: member.memberUntil,
          cutout: wallet?.entitlements.cutout,
          legacy: wallet?.balance,
          storage: wallet?.storage,
        });
      }
      const tier =
        typeof kind === "string" && kind.startsWith("moji.")
          ? kind.slice(5)
          : "";
      if (
        !canManage ||
        (!isPaidTier(tier) && tier !== "cancel") ||
        !Number.isSafeInteger(until) ||
        (previous !== "free" && !isPaidTier(previous)) ||
        typeof reason !== "string" ||
        reason.trim().length < 2 ||
        reason.length > 320
      )
        return c.json({ ok: false }, 403);
      const record = {
        actor: "studio-admin",
        subject: profile,
        owner,
        kind,
        until,
        reason,
        at: Date.now(),
      };
      if (
        !(await bucket.put("reader-admin/v1/" + nonce, JSON.stringify(record), {
          onlyIf: { etagDoesNotMatch: "*" },
        }))
      )
        return c.json({ ok: false }, 409);
      try {
        const member = await ledger(bucket, profile, {
          kind: "manage",
          expected: until,
          previous,
          tier: isPaidTier(tier) ? tier : "free",
        });
        return c.json({
          ok: true,
          until: member.memberUntil,
          tier: member.tier,
        });
      } catch (err) {
        if (err instanceof Error && err.message === "stale_membership")
          return c.json({ ok: false }, 409);
        throw err;
      }
    },
  );
  return router;
}
