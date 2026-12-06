export type EmailBindings = { DB?: D1Database; MOJI_RESEND_API_KEY?: string; MOJI_EMAIL_FROM?: string; MOJI_EMAIL_PEPPER?: string };
const valid = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/;
const utf8 = new TextEncoder();
export const emailEnabled = (env:EmailBindings) =>
  !!(env.MOJI_RESEND_API_KEY && env.MOJI_EMAIL_FROM && (env.MOJI_EMAIL_PEPPER?.length ?? 0) >= 32);
export function emailAddress(input:unknown) {
  const email=typeof input==="string"?input.trim().toLowerCase():"";
  return email.length<=254 && valid.test(email) && /^[\x21-\x7e]+$/.test(email) ? email : null;
}
const now=()=>Math.floor(Date.now()/1000);
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
async function digest(env:EmailBindings, input:string) {
  const key=await crypto.subtle.importKey("raw",utf8.encode(env.MOJI_EMAIL_PEPPER!),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC",key,utf8.encode(input))));
}
export async function emailState(env:EmailBindings,userId:string) {
  if (!emailEnabled(env)) return {email:null,pendingEmail:null};
  const db=env.DB!;
  const [bound,pending]=await Promise.all([
    db.prepare("SELECT email FROM moji_social_user_emails WHERE user_id=?").bind(userId).first<{email:string}>(),
    db.prepare("SELECT email FROM moji_social_email_codes WHERE user_id=? AND expires_at>?").bind(userId,now()).first<{email:string}>(),
  ]);
  return {email:bound?.email??null,pendingEmail:bound?null:pending?.email??null};
}
export type EmailResult = {ok:true} | {ok:false;status:400|403|409|429|503;error:string};
const bad=(status:400|403|409|429|503,error:string):EmailResult=>({ok:false,status,error});

export async function sendEmailCode(env:EmailBindings,userId:string,email:string,send=fetch):Promise<EmailResult>{
  if(!emailEnabled(env)) return bad(503,"验证邮件暂未启用");
  const db=env.DB!,ts=now();
  if(await db.prepare("SELECT 1 FROM moji_social_user_emails WHERE user_id=?").bind(userId).first()) return bad(409,"此账号已绑定邮箱");
  // Account and recipient throttles both run before sending anything; recipients cannot be logged in clear.
  const day=Math.floor(ts/86400);
  const key=await digest(env,"recipient:"+email+":"+Math.floor(ts/3600));
  const globalKey="day:"+day;
  const code=hex(crypto.getRandomValues(new Uint8Array(4))).toUpperCase();
  const hash=await digest(env,userId+":"+code);
  const row=await db.prepare("INSERT INTO moji_social_email_codes(user_id,email,code_hash,created_at,expires_at,attempts) VALUES(?,?,?,?,?,0) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email, code_hash=excluded.code_hash,created_at=excluded.created_at,expires_at=excluded.expires_at,attempts=0 WHERE moji_social_email_codes.created_at<=? RETURNING user_id").bind(userId,email,hash,ts,ts+900,ts-75).first();
  if(!row) return bad(429,"请等 75 秒后再取验证码");
  const invalidate=()=>db.prepare("DELETE FROM moji_social_email_codes WHERE user_id=? AND code_hash=?").bind(userId,hash).run();
  const throttle=(k:string,max:number,expires:number)=>db.prepare("INSERT INTO moji_social_email_limits(bucket_key,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(bucket_key) DO UPDATE SET attempts=moji_social_email_limits.attempts+1 WHERE moji_social_email_limits.attempts<? RETURNING attempts").bind(k,expires,max).first();
  try {
    if(!await throttle(key,3,ts+7200)||!await throttle(globalKey,90,(day+1)*86400)){
      await invalidate();return bad(429,"邮箱验证请求过多，请稍后再试");
    }
    const response=await send("https://api.resend.com/emails",{
      method:"POST",headers:{Authorization:"Bearer "+env.MOJI_RESEND_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({from:env.MOJI_EMAIL_FROM,to:[email],subject:"墨页 · 验证你的邮箱",text:"你的墨页邮箱验证码是 "+code+"。15 分钟内有效。不是你发起的请求，请忽略这封邮件。"}),
      signal:AbortSignal.timeout(5000),
    });
    if(!response.ok){await invalidate();return bad(503,"邮件暂时没有发出，请稍后重试");}
    if(crypto.getRandomValues(new Uint8Array(1))[0]<4) {
      // Cleanup failure cannot turn a sent email into a failed request.
      try { await db.prepare("DELETE FROM moji_social_email_limits WHERE expires_at<?").bind(ts).run(); } catch {}
    }
    return {ok:true};
  } catch {await invalidate().catch(()=>undefined);return bad(503,"邮件暂时没有发出，请稍后重试");}
}

export async function verifyEmailCode(env:EmailBindings,userId:string,value:unknown):Promise<EmailResult>{
  if(!emailEnabled(env)) return bad(503,"验证邮件暂未启用");
  const code=typeof value==="string"?value.trim().toUpperCase():"";
  if(!/^[0-9A-F]{8}$/.test(code)) return bad(400,"请输入 8 位验证码");
  const db=env.DB!,ts=now(),hash=await digest(env,userId+":"+code);
  const claimed=await db.prepare("UPDATE moji_social_email_codes SET attempts=attempts+1 WHERE user_id=? AND expires_at>? AND attempts<5 RETURNING code_hash").bind(userId,ts).first<{code_hash:string}>();
  if(!claimed || claimed.code_hash!==hash) return bad(400,"验证码无效或已过期");
  const results=await db.batch([
    db.prepare("INSERT INTO moji_social_user_emails(user_id,email,verified_at) SELECT user_id,email,? FROM moji_social_email_codes WHERE user_id=? AND code_hash=? AND expires_at>? AND attempts<=5 ON CONFLICT DO NOTHING").bind(ts,userId,hash,ts),
    db.prepare("DELETE FROM moji_social_email_codes WHERE user_id=? AND code_hash=?").bind(userId,hash),
  ]);
  return results[0]?.meta.changes ? {ok:true} : bad(409,"无法绑定这个邮箱，请更换邮箱重试");
}

export async function sendPasswordResetCode(env:EmailBindings,email:string,send=fetch):Promise<EmailResult>{
  if(!emailEnabled(env)) return bad(503,"邮件重置密码暂未启用");
  const db=env.DB!,ts=now();
  const owner=await db.prepare("SELECT user_id FROM moji_social_user_emails WHERE email=?").bind(email).first<{user_id:string}>();
  if(!owner) return {ok:true};
  const userId=owner.user_id;
  const day=Math.floor(ts/86400);
  const key=await digest(env,"reset-recipient:"+email+":"+Math.floor(ts/3600));
  const globalKey="day:"+day;
  const code=hex(crypto.getRandomValues(new Uint8Array(4))).toUpperCase();
  const hash=await digest(env,"reset:"+userId+":"+code);
  const row=await db.prepare("INSERT INTO moji_social_email_codes(user_id,email,code_hash,created_at,expires_at,attempts) VALUES(?,?,?,?,?,0) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email, code_hash=excluded.code_hash,created_at=excluded.created_at,expires_at=excluded.expires_at,attempts=0 WHERE moji_social_email_codes.created_at<=? RETURNING user_id").bind(userId,email,hash,ts,ts+900,ts-75).first();
  if(!row) return bad(429,"请等 75 秒后再获取重置验证码");
  const invalidate=()=>db.prepare("DELETE FROM moji_social_email_codes WHERE user_id=? AND code_hash=?").bind(userId,hash).run();
  const throttle=(k:string,max:number,expires:number)=>db.prepare("INSERT INTO moji_social_email_limits(bucket_key,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(bucket_key) DO UPDATE SET attempts=moji_social_email_limits.attempts+1 WHERE moji_social_email_limits.attempts<? RETURNING attempts").bind(k,expires,max).first();
  try {
    if(!await throttle(key,3,ts+7200)||!await throttle(globalKey,90,(day+1)*86400)){
      await invalidate();return bad(429,"重置请求过多，请稍后再试");
    }
    const response=await send("https://api.resend.com/emails",{
      method:"POST",headers:{Authorization:"Bearer "+env.MOJI_RESEND_API_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({from:env.MOJI_EMAIL_FROM,to:[email],subject:"Lilyco / 墨页 · 重置密码验证码",text:"你的密码重置验证码是 "+code+"（15 分钟内有效）。如果不是你本人操作，请忽略此邮件。"}),
      signal:AbortSignal.timeout(5000),
    });
    if(!response.ok){await invalidate();return bad(503,"重置邮件暂时没有发出，请稍后重试");}
    return {ok:true};
  } catch {await invalidate().catch(()=>undefined);return bad(503,"重置邮件暂时没有发出，请稍后重试");}
}

export async function consumePasswordResetCode(env:EmailBindings,email:string,value:unknown):Promise<{ok:true;userId:string}|{ok:false;status:400|503;error:string}>{
  if(!emailEnabled(env)) return {ok:false,status:503,error:"邮件重置密码暂未启用"};
  const code=typeof value==="string"?value.trim().toUpperCase():"";
  if(!/^[0-9A-F]{8}$/.test(code)) return {ok:false,status:400,error:"请输入 8 位重置验证码"};
  const db=env.DB!,ts=now();
  const owner=await db.prepare("SELECT user_id FROM moji_social_user_emails WHERE email=?").bind(email).first<{user_id:string}>();
  if(!owner) return {ok:false,status:400,error:"验证码无效或已过期"};
  const hash=await digest(env,"reset:"+owner.user_id+":"+code);
  const claimed=await db.prepare("UPDATE moji_social_email_codes SET attempts=attempts+1 WHERE user_id=? AND expires_at>? AND attempts<5 RETURNING code_hash").bind(owner.user_id,ts).first<{code_hash:string}>();
  if(!claimed || claimed.code_hash!==hash) return {ok:false,status:400,error:"验证码无效或已过期"};
  await db.prepare("DELETE FROM moji_social_email_codes WHERE user_id=? AND code_hash=?").bind(owner.user_id,hash).run();
  return {ok:true,userId:owner.user_id};
}
