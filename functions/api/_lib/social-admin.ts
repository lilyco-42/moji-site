import {isPaidTier, ledger} from "./reading";
import {mutateServerlessWallet, type WalletLedgerEntry} from "./membership";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { readLoginDevice } from "./login-device";
import { getSocialUser } from "./social-auth";
import { moderateUser, moderationEnabled, validSocialUserId, type ModerationBindings } from "./social-admin-moderation";
import { sameMojiOrigin } from "./same-origin";

type B = ModerationBindings & {DB: D1Database; WISHES?:R2Bucket; MOJI_ADMIN_USER_ID?: string};
type Admin = {id:string};
const pageSize = 25;
const now=()=>Math.floor(Date.now()/1000);
const readPage = (raw?: string) => {
  const n=Number(raw ?? 1);
  return Number.isSafeInteger(n) && n >= 1 && n <= 200 ? n : null;
};
export function createAdminRoutes() {
  const router = new Hono<{Bindings:B;Variables:{admin:Admin}}>();
  router.onError((_err,c) => c.json({error:"管理服务暂不可用"},503));
  router.use("*", async (c,next) => {
    c.header("Cache-Control","private, no-store");
    c.header("X-Robots-Tag","noindex, nofollow");
    if (!moderationEnabled(c.env) || !validSocialUserId(c.env.MOJI_ADMIN_USER_ID)) return c.json({error:"无管理权限"},403);
    if (c.req.method!=="GET" && !sameMojiOrigin(c.req.url,c.req.header("origin"))) return c.json({error:"仅接受站内操作"},403);
    const user=await getSocialUser(c);
    if (!user || user.id!==c.env.MOJI_ADMIN_USER_ID) return c.json({error:"无管理权限"},403);
    const verified=await c.env.DB.prepare("SELECT 1 FROM moji_social_user_emails WHERE user_id=?").bind(user.id).first();
    if (!verified) return c.json({error:"无管理权限"},403);
    c.set("admin",{id:user.id});
    await next();
  });

  router.get("/users/:id/membership",async c=>{
    const id=c.req.param("id");
    if(!validSocialUserId(id)||!c.env.WISHES)return c.json({error:"无法查询会员"},400);
    return c.json(await ledger(c.env.WISHES,id,{kind:"status"}));
  });
  router.post("/users/:id/membership",async c=>{
    const id=c.req.param("id");
    if(!validSocialUserId(id)||!c.env.WISHES||!await c.env.DB.prepare("SELECT 1 FROM social_users WHERE id=?").bind(id).first())
      return c.json({error:"账号不存在"},404);
    const body:unknown=await c.req.json().catch(()=>null);
    if(!body||typeof body!=="object"||!("active" in body)||typeof body.active!=="boolean")
      return c.json({error:"会员状态无效"},400);
    const tier = "tier" in body && isPaidTier(body.tier) ? body.tier : undefined;
    const audit={actor:c.get("admin").id,subject:id,active:body.active,tier:tier??"go",at:Date.now()};
    await c.env.WISHES.put("reader-admin/v1/"+crypto.randomUUID(),JSON.stringify(audit));
    return c.json(await ledger(c.env.WISHES,id,{kind:"membership",active:body.active,tier}));
  });
  router.post("/users/:id/points",async c=>{
    const id=c.req.param("id");
    if(!validSocialUserId(id)||!c.env.WISHES||!await c.env.DB.prepare("SELECT 1 FROM social_users WHERE id=?").bind(id).first())
      return c.json({error:"账号不存在"},404);
    const body=await c.req.json().catch(()=>null) as {delta?:unknown;note?:unknown}|null;
    const delta=typeof body?.delta==="number"&&Number.isInteger(body.delta)&&body.delta!==0&&Math.abs(body.delta)<=1000000?body.delta:0;
    const note=typeof body?.note==="string"&&body.note.trim()?body.note.trim().slice(0,120):"管理员积分调整";
    if(!delta)return c.json({error:"积分变动值无效"},400);
    const paidPoints=await mutateServerlessWallet(c.env.WISHES,id,w=>{
      const next=w.paidPoints+delta;
      if(next<0)throw new Error("negative_balance");
      w.paidPoints=next;
      const entry: WalletLedgerEntry = {id:"ADM-"+crypto.randomUUID().slice(0,8).toUpperCase(),delta,kind:"adjust",note,createdAt:Date.now()};
      w.ledger=[entry,...w.ledger].slice(0,80);
      return {changed:true,result:next};
    }).catch(()=>null);
    if(paidPoints===null)return c.json({error:"余额不能为负"},400);
    await c.env.WISHES.put("reader-admin/v1/"+crypto.randomUUID(),JSON.stringify({actor:c.get("admin").id,subject:id,delta,note,at:Date.now()}));
    return c.json({ok:true,userId:id,paidPoints});
  });
  router.get("/users",async c=>{
    const page=readPage(c.req.query("page")), q=(c.req.query("q")??"").trim();
    if (!page || q.length>24) return c.json({error:"搜索参数无效"},400);
    const escaped=q.toLowerCase().replace(/[!_%]/g,c=>"!"+c);
    const rows=await c.env.DB.prepare(
      "SELECT u.id,u.username,u.created_at,CASE WHEN b.user_id IS NULL THEN 0 ELSE 1 END AS banned,b.expires_at,CASE WHEN e.user_id IS NULL THEN 0 ELSE 1 END AS email_verified "+
      "FROM social_users u LEFT JOIN moji_social_user_bans b ON b.user_id=u.id AND (b.expires_at IS NULL OR b.expires_at>?) LEFT JOIN moji_social_user_emails e ON e.user_id=u.id "+
      "WHERE LOWER(u.username) LIKE ? ESCAPE '!' ORDER BY u.created_at DESC,u.id LIMIT ? OFFSET ?",
    ).bind(now(),"%"+escaped+"%",pageSize+1,(page-1)*pageSize).all<{id:string;username:string;created_at:number;banned:number;expires_at:number|null;email_verified:number}>();
    return c.json({items:rows.results.slice(0,pageSize).map(r=>({id:r.id,username:r.username,createdAt:Number(r.created_at),banned:Number(r.banned)===1,bannedUntil:r.expires_at==null?null:Number(r.expires_at),emailVerified:Number(r.email_verified)===1})),page,hasMore:rows.results.length>pageSize&&page<200});
  });

  router.get("/users/:id",async c=>{
    const id=c.req.param("id");
    if (!validSocialUserId(id)) return c.json({error:"用户编号无效"},400);
    const db=c.env.DB;
    const profile=await db.prepare(
      "SELECT u.username,u.created_at,e.email,e.verified_at,b.banned_at,b.expires_at,"+
      "(SELECT COUNT(*) FROM moji_social_reactions r WHERE r.user_id=u.id AND r.kind='like') AS likes,"+
      "(SELECT COUNT(*) FROM moji_social_comments c WHERE c.user_id=u.id) AS comments "+
      "FROM social_users u LEFT JOIN moji_social_user_emails e ON e.user_id=u.id "+
      "LEFT JOIN moji_social_user_bans b ON b.user_id=u.id AND (b.expires_at IS NULL OR b.expires_at>?) WHERE u.id=?",
    ).bind(now(),id).first<{username:string;created_at:number;email:string|null;verified_at:number|null;banned_at:number|null;expires_at:number|null;likes:number;comments:number}>();
    if (!profile) return c.json({error:"用户不存在"},404);
    const recent=await db.prepare(
      "SELECT c.id,c.body,c.created_at,w.work_id,w.title FROM moji_social_comments c "+
      "JOIN moji_social_works w ON c.work_id=w.work_id WHERE c.user_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT 5",
    ).bind(id).all<{id:string;body:string;created_at:number;work_id:string;title:string}>();
    return c.json({username:profile.username,createdAt:Number(profile.created_at),
      verifiedEmail:profile.verified_at==null?null:profile.email,
      emailVerifiedAt:profile.verified_at==null?null:Number(profile.verified_at),
      bannedAt:profile.banned_at==null?null:Number(profile.banned_at),
      bannedUntil:profile.expires_at==null?null:Number(profile.expires_at),
      likeCount:Number(profile.likes),commentCount:Number(profile.comments),
      loginDevice:await readLoginDevice(db,id),
      recentComments:recent.results.map(r=>({id:r.id,body:r.body,createdAt:Number(r.created_at),workId:r.work_id,title:r.title}))});
  });

  router.get("/users/:id/likes",async c=>{
    const userId=c.req.param("id"), page=readPage(c.req.query("page"));
    if (!validSocialUserId(userId)||!page) return c.json({error:"查询参数无效"},400);
    if (!await c.env.DB.prepare("SELECT 1 FROM social_users WHERE id=?").bind(userId).first()) return c.json({error:"用户不存在"},404);
    const rows=await c.env.DB.prepare(
      "SELECT w.work_id AS id,w.title,r.created_at AS liked_at FROM moji_social_reactions r JOIN moji_social_works w ON w.work_id=r.work_id "+
      "WHERE r.user_id=? AND r.kind='like' ORDER BY r.created_at DESC,r.work_id LIMIT ? OFFSET ?",
    ).bind(userId,pageSize+1,(page-1)*pageSize).all<{id:string;title:string;liked_at:number}>();
    return c.json({items:rows.results.slice(0,pageSize).map(r=>({id:r.id,title:r.title,href:"#/series/"+encodeURIComponent(r.id),likedAt:Number(r.liked_at)})),page,hasMore:rows.results.length>pageSize&&page<200});
  });

  router.post("/users/:id/moderation",bodyLimit({maxSize:1800,onError:c=>c.json({error:"内容过长"},413)}),async c=>{
    const id=c.req.param("id"), body=await c.req.json().catch(()=>null);
    if (!validSocialUserId(id) || (body?.action!=="ban"&&body?.action!=="unban") || (body.reason!==undefined&&typeof body.reason!=="string")) return c.json({error:"管理操作无效"},400);
    const result=await moderateUser(c.env.DB,c.get("admin").id,id,body.action,body.reason??"",body.duration);
    return result.ok ? c.json(result) : c.json({error:result.error},result.status);
  });

  return router;
}
