import {ledger,post} from "./reading";
import { sameMojiOrigin } from "./same-origin";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getSocialUser } from "./social-auth";

type Env = {Bindings:{DB:D1Database;WISHES?:R2Bucket}};
type TitleLookup = (id:string, request:Request) => Promise<string|null>;
const now = () => Math.floor(Date.now()/1000);
const goodId = (id:string) => /^[\p{L}\p{N}_.:-]{1,120}$/u.test(id) && id !== "." && id !== "..";
const commentIdOk = (id:unknown): id is string => typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const href = (id:string) => "#/series/"+encodeURIComponent(id);

export function socialRoutes(lookup: (id:string, req:Request, env:Env["Bindings"]) => ReturnType<TitleLookup>) {
  const router = new Hono<Env>();
  router.use("*", async(c,next)=>{
    c.header("Cache-Control","no-store");
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (!sameMojiOrigin(c.req.url,c.req.header("origin"))) return c.json({error:"拒绝跨站请求"},403);
    }
    await next();
  });
  router.use("*",bodyLimit({maxSize:4096,onError:c=>c.json({error:"内容太长"},413)}));
  const ensureWork = async(id:string, req:Request, env:Env["Bindings"])=>{
    if (await env.DB.prepare("SELECT 1 FROM moji_social_works WHERE work_id=?").bind(id).first()) return true;
    const title=await lookup(id,req,env);
    if(!title?.trim()) return false;
    await env.DB.prepare("INSERT INTO moji_social_works (work_id,title,href) VALUES(?,?,?) ON CONFLICT(work_id) DO NOTHING")
      .bind(id,title.trim().slice(0,300),href(id)).run();
    return true;
  };
  router.get("/favorites",async c=>{
    const user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    const page=Math.min(1000,Math.max(1,Number(c.req.query("page")) || 1));
    const rows=await c.env.DB.prepare("SELECT w.work_id AS id,w.title,w.href FROM moji_social_reactions r JOIN moji_social_works w ON r.work_id=w.work_id WHERE r.user_id=? AND r.kind='favorite' ORDER BY r.created_at DESC,r.work_id LIMIT 31 OFFSET ?").bind(user.id,(Math.floor(page)-1)*30).all();
    return c.json({items:rows.results.slice(0,30),hasMore:rows.results.length>30});
  });
  router.get("/works/:id",async c=>{
    const id=c.req.param("id");
    if(!goodId(id)) return c.json({error:"作品编号无效"},400);
    const user=await getSocialUser(c);
    const [counts,comments]=await Promise.all([
      c.env.DB.prepare("SELECT kind,COUNT(*) AS n,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS mine FROM moji_social_reactions WHERE work_id=? GROUP BY kind").bind(user?.id??"",id).all<{kind:string;n:number;mine:number}>(),
      c.env.DB.prepare("SELECT c.id,c.body,c.created_at,u.username,c.user_id,c.reply_to,pu.username AS reply_username FROM moji_social_comments c JOIN social_users u ON u.id=c.user_id LEFT JOIN moji_social_comments p ON p.id=c.reply_to AND p.work_id=c.work_id LEFT JOIN social_users pu ON pu.id=p.user_id WHERE c.work_id=? ORDER BY c.created_at DESC,c.id DESC LIMIT 40").bind(id).all<{id:string;body:string;created_at:number;username:string;user_id:string;reply_to:string|null;reply_username:string|null}>(),
    ]);
    const like=counts.results.find(r=>r.kind==="like");
    const favorite=counts.results.find(r=>r.kind==="favorite");
    return c.json({likes:Number(like?.n??0),liked:!!like?.mine,favorited:!!favorite?.mine,
      comments:comments.results.map(({id,body,created_at,username,user_id,reply_to,reply_username})=>({id,body,createdAt:Number(created_at),username,mine:!!user&&user.id===user_id,replyTo:reply_to?{id:reply_username?reply_to:null,username:reply_username}:null}))});
  });
  router.put("/works/:id/reaction/:kind",async c=>{
    const id=c.req.param("id"), kind=c.req.param("kind"), user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    if(!goodId(id)||!(kind==="like"||kind==="favorite")) return c.json({error:"操作无效"},400);
    const body=await c.req.json().catch(()=>null);
    if(typeof body?.active!=="boolean") return c.json({error:"操作无效"},400);
    if(body.active) {
      if(!await ensureWork(id,c.req.raw,c.env)) return c.json({error:"作品不存在"},404);
      await c.env.DB.prepare("INSERT INTO moji_social_reactions(user_id,work_id,kind,created_at) VALUES(?,?,?,?) ON CONFLICT(user_id,work_id,kind) DO NOTHING").bind(user.id,id,kind,now()).run();
    } else {
      await c.env.DB.prepare("DELETE FROM moji_social_reactions WHERE user_id=? AND work_id=? AND kind=?").bind(user.id,id,kind).run();
    }
    return c.json({ok:true,active:body.active});
  });
  router.post("/works/:id/comments",async c=>{
    const id=c.req.param("id"), user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    if(!goodId(id)) return c.json({error:"作品编号无效"},400);
    const input=await c.req.json().catch(()=>null);
    const raw=typeof input?.body==="string"?input.body.trim():"";
    const contribution=input?.kind===undefined?null:post(input.kind,raw,input.score);
    if(input?.kind!==undefined&&(!contribution||input.replyTo!=null||!c.env.WISHES))
      return c.json({error:"请填写有效的独立作品帖，检查字数及评分。"},400);
    const body=contribution?.body??raw;
    if(!body || Array.from(body).length>500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) return c.json({error:"评论需为 1–500 个字"},400);
    const parent = input?.replyTo;
    if (parent !== undefined && parent !== null && !commentIdOk(parent)) return c.json({error:"要回复的评论无效"},400);
    if (!parent && !await ensureWork(id,c.req.raw,c.env)) return c.json({error:"作品不存在"},404);
    const ts=now(),commentId=crypto.randomUUID(), db=c.env.DB;
    const result=parent
      ? await db.prepare("INSERT INTO moji_social_comments (id,user_id,work_id,body,created_at,reply_to) SELECT ?,?,?,?, ?,p.id FROM moji_social_comments p WHERE p.id=? AND p.work_id=? AND (SELECT COUNT(*) FROM moji_social_comments WHERE user_id=? AND created_at>=?) < 4")
        .bind(commentId,user.id,id,body,ts,parent,id,user.id,ts-60).run()
      : await db.prepare("INSERT INTO moji_social_comments (id,user_id,work_id,body,created_at) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM moji_social_comments WHERE user_id=? AND created_at>=?) < 4")
        .bind(commentId,user.id,id,body,ts,user.id,ts-60).run();
    if (!result.meta.changes) {
      if (parent && !await db.prepare("SELECT 1 FROM moji_social_comments WHERE id=? AND work_id=?").bind(parent,id).first()) {
        return c.json({error:"原评论已删除或不属于这部作品"},404);
      }
      return c.json({error:"评论发送太快，请稍后再试"},429);
    }
    if(contribution&&c.env.WISHES){
      try{
        const quota=await ledger(c.env.WISHES,user.id,{kind:"reward",task:contribution.task});
        return c.json({ok:true,id:commentId,quota},201);
      }catch{
        return c.json({ok:true,id:commentId,rewardPending:true},201);
      }
    }
    return c.json({ok:true,id:commentId},201);
  });
  router.delete("/works/:id/comments/:comment",async c=>{
    const id=c.req.param("id"), comment=c.req.param("comment"), user=await getSocialUser(c);
    if(!user) return c.json({error:"请先登录"},401);
    if(!goodId(id)||!commentIdOk(comment)) return c.json({error:"评论无效"},400);
    const res=await c.env.DB.prepare("DELETE FROM moji_social_comments WHERE id=? AND work_id=? AND user_id=?").bind(comment,id,user.id).run();
    if(!res.meta.changes) return c.json({error:"评论不存在或不属于你"},404);
    return c.json({ok:true});
  });
  return router;
}
