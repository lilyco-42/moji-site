export type ModerationBindings = { MOJI_MODERATION_ENABLED?: string };
export const moderationEnabled = (env: ModerationBindings) => env.MOJI_MODERATION_ENABLED === "1";
export const validSocialUserId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
const banSeconds = {hour:3600,day:86400,week:604800,month:2592000,permanent:null} as const;
type BanDuration = keyof typeof banSeconds;
const validDuration = (value:unknown):value is BanDuration =>
  typeof value === "string" && Object.hasOwn(banSeconds,value);
type ModerationResult = {ok:true; banned:boolean; changed:boolean; expiresAt:number|null} |
  {ok:false; status:400|404; error:string};

// Only call after validating the owner's existing session and same-origin request.
export async function moderateUser(db: D1Database, actorId: string, subjectId: string,
  action: unknown, inputReason: unknown = "", duration: unknown = "permanent"): Promise<ModerationResult> {
  if (actorId === subjectId) return {ok:false,status:400,error:"不能封禁或解封自己的站长账号"};
  if (!validSocialUserId(actorId) || !validSocialUserId(subjectId)
    || (action !== "ban" && action !== "unban")) return {ok:false,status:400,error:"操作无效"};
  if (action === "ban" && !validDuration(duration)) return {ok:false,status:400,error:"封禁时长无效"};
  if (typeof inputReason !== "string") return {ok:false,status:400,error:"请填写有效的操作原因"};
  const reason = inputReason.trim().normalize("NFC");
  if ((action === "ban" && !reason) || Array.from(reason).length > 240 || /[\p{Cc}\p{Cf}]/u.test(reason)) {
    return {ok:false,status:400,error:"封禁原因须为 1 至 240 个字符"};
  }
  if (!(await db.prepare("SELECT id FROM social_users WHERE id=?").bind(subjectId).first())) {
    return {ok:false,status:404,error:"找不到该用户"};
  }
  const ts = Math.floor(Date.now()/1000);
  const seconds = validDuration(duration) ? banSeconds[duration] : null;
  const expiresAt = seconds===null ? null : ts+seconds;
  // Active bans are idempotent, but an old expired row must not block a new ban.
  const clearExpired = db.prepare("DELETE FROM moji_social_user_bans WHERE user_id=? AND expires_at<=?").bind(subjectId,ts);
  const insert = db.prepare("INSERT INTO moji_social_user_bans(user_id,banned_at,banned_by,reason,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO NOTHING")
    .bind(subjectId,ts,actorId,reason,expiresAt);
  const remove = db.prepare("DELETE FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?)").bind(subjectId,ts);
  // Never invalidate a fresh session for the owner pressing unban on an already expired ban.
  const revoke = db.prepare("DELETE FROM social_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?))")
    .bind(subjectId,subjectId,ts);
  const audit = db.prepare("INSERT INTO moji_social_admin_audit(id,actor_id,subject_id,action,reason,created_at,expires_at) VALUES(?,?,?,?,?,?,(SELECT expires_at FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?)))")
    .bind(crypto.randomUUID(),actorId,subjectId,action,reason,ts,subjectId,ts);

  if(action==="ban"){
    const [,row]=await db.batch([clearExpired,insert,revoke,audit]);
    const changed = row.meta.changes>0;
    if(changed) return {ok:true,banned:true,changed,expiresAt};
    const active = await db.prepare("SELECT expires_at FROM moji_social_user_bans WHERE user_id=? AND (expires_at IS NULL OR expires_at>?)")
      .bind(subjectId,ts).first<{expires_at:number|string|null}>();
    return {ok:true,banned:!!active,changed,expiresAt:active?.expires_at==null?null:Number(active.expires_at)};
  }
  const [,,row]=await db.batch([revoke,audit,remove]);
  return {ok:true,banned:false,changed:row.meta.changes>0,expiresAt:null};
}
