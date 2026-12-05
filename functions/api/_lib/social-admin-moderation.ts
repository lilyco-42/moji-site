export type ModerationBindings = { MOJI_MODERATION_ENABLED?: string };
export const moderationEnabled = (env: ModerationBindings) => env.MOJI_MODERATION_ENABLED === "1";
export const validSocialUserId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
type ModerationResult = {ok:true; banned:boolean; changed:boolean} |
  {ok:false; status:400|404; error:string};

// Only call after validating the owner's existing session and same-origin request.
export async function moderateUser(db: D1Database, actorId: string, subjectId: string,
  action: unknown, inputReason: unknown = ""): Promise<ModerationResult> {
  if (actorId === subjectId) return {ok:false,status:400,error:"不能封禁或解封自己的站长账号"};
  if (!validSocialUserId(actorId) || !validSocialUserId(subjectId)
    || (action !== "ban" && action !== "unban")) return {ok:false,status:400,error:"操作无效"};
  if (typeof inputReason !== "string") return {ok:false,status:400,error:"请填写有效的操作原因"};
  const reason = inputReason.trim().normalize("NFC");
  if ((action === "ban" && !reason) || Array.from(reason).length > 240 || /[\p{Cc}\p{Cf}]/u.test(reason)) {
    return {ok:false,status:400,error:"封禁原因须为 1 至 240 个字符"};
  }
  if (!(await db.prepare("SELECT id FROM social_users WHERE id=?").bind(subjectId).first())) {
    return {ok:false,status:404,error:"找不到该用户"};
  }
  const ts = Math.floor(Date.now()/1000);
  const mutation = action === "ban"
    ? db.prepare("INSERT INTO moji_social_user_bans(user_id,banned_at,banned_by,reason) VALUES(?,?,?,?) ON CONFLICT(user_id) DO NOTHING")
      .bind(subjectId,ts,actorId,reason)
    : db.prepare("DELETE FROM moji_social_user_bans WHERE user_id=?").bind(subjectId);
  // Run before DELETE on unban so a repeated unban doesn't revoke active sessions.
  const revoke = db.prepare("DELETE FROM social_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM moji_social_user_bans WHERE user_id=?)")
    .bind(subjectId,subjectId);
  const audit = db.prepare("INSERT INTO moji_social_admin_audit(id,actor_id,subject_id,action,reason,created_at) VALUES(?,?,?,?,?,?)")
    .bind(crypto.randomUUID(),actorId,subjectId,action,reason,ts);
  const [first,second] = await db.batch(action === "ban" ? [mutation,revoke,audit] : [revoke,mutation,audit]);
  return {ok:true,banned:action==="ban",changed:(action==="ban"?first:second).meta.changes>0};
}
