import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getSocialUser } from "./social-auth";
import { sameMojiOrigin } from "./same-origin";
import { curatedRecommendationIds, recommendationGenres, recommendWorks, type RecommendationGenre } from "./recommend-rank";

type Pref = {enabled:boolean;useHistory:boolean;shareAggregate:boolean;tags:RecommendationGenre[]};
const fallback=():Pref=>({enabled:false,useHistory:false,shareAggregate:false,tags:[]});
const now=()=>Math.floor(Date.now()/1000);
const valid=(value:unknown):value is RecommendationGenre => typeof value==="string" && Object.hasOwn(recommendationGenres,value);

function validatedPreference(input:unknown):Pref|null {
  if(!input||typeof input!=="object"||Array.isArray(input))return null;
  const p=input as Partial<Pref>;
  if(typeof p.enabled!=="boolean"||typeof p.useHistory!=="boolean"||(p.shareAggregate!==undefined&&typeof p.shareAggregate!=="boolean")||
    !Array.isArray(p.tags)||p.tags.length>8||!p.tags.every(valid))return null;
  if(!p.enabled) return fallback();
  return {enabled:true,useHistory:p.useHistory,shareAggregate:p.useHistory&&p.shareAggregate===true,tags:[...new Set(p.tags)]};
}

async function readPref(db:D1Database,id:string) {
  const r=await db.prepare("SELECT genres_json,use_history,share_aggregate FROM moji_social_recommendation_preferences WHERE user_id=?").bind(id)
    .first<{genres_json:string;use_history:number;share_aggregate:number}>();
  if(!r)return fallback();
  try{return validatedPreference({enabled:true,useHistory:Number(r.use_history)===1,shareAggregate:Number(r.share_aggregate)===1,tags:JSON.parse(r.genres_json)})??fallback();}
  catch{return fallback();}
}

type Env={DB:D1Database;MOJI_MODERATION_ENABLED?:string};
export function recommendationRoutes() {
  const app=new Hono<{Bindings:Env}>();
  app.onError((_e,c)=>c.json({error:"推荐暂时不可用"},503));
  app.use("*",async(c,next)=>{
    c.header("Cache-Control","private, no-store");
    if(c.req.method!=="GET" && !sameMojiOrigin(c.req.url,c.req.header("origin")))return c.json({error:"仅接受站内操作"},403);
    await next();
  });
  app.get("/",async c=>{
    const db=c.env.DB,user=await getSocialUser(c),pref=user?await readPref(db,user.id):fallback();
    const ids=[...curatedRecommendationIds];
    const marks=ids.map(()=>"?").join(",");
    const publicPopular=await db.prepare("SELECT work_id,SUM(CASE WHEN kind='like' THEN 1 ELSE 0 END) AS score FROM moji_social_reactions "+
      "WHERE kind='like' AND created_at>=? AND work_id IN ("+marks+") GROUP BY work_id").bind(now()-90*86400,...ids)
      .all<{work_id:string;score:number}>();
    const popularity=new Map(publicPopular.results.map(r=>[r.work_id,Number(r.score)]));
    let likes:string[]=[],favorites:string[]=[];
    let cohort=new Map<string,number>();
    if(user&&pref.enabled&&pref.useHistory) {
      const r=await db.prepare("SELECT work_id,kind FROM moji_social_reactions WHERE user_id=? AND work_id IN ("+marks+") ORDER BY created_at DESC LIMIT 100")
        .bind(user.id,...ids).all<{work_id:string;kind:string}>();
      likes=r.results.filter(x=>x.kind==="like").map(x=>x.work_id);
      favorites=r.results.filter(x=>x.kind==="favorite").map(x=>x.work_id);
    }
    if(user&&pref.enabled&&pref.tags.length) {
      const topicMatch=pref.tags.map(()=>"p.genres_json LIKE ?").join(" OR ");
      const r=await db.prepare("SELECT r.work_id,COUNT(DISTINCT r.user_id) AS score FROM moji_social_reactions r "+
        "JOIN moji_social_recommendation_preferences p ON p.user_id=r.user_id "+
        "WHERE p.share_aggregate=1 AND p.use_history=1 AND r.user_id<>? AND r.created_at>=? AND r.work_id IN ("+marks+") "+
        "AND ("+topicMatch+") GROUP BY r.work_id HAVING COUNT(DISTINCT r.user_id)>=5")
        .bind(user.id,now()-90*86400,...ids,...pref.tags.map(t=>'%"'+t+'"%')).all<{work_id:string;score:number}>();
      cohort=new Map(r.results.map(x=>[x.work_id,Number(x.score)]));
    }
    const personalized=!!(user&&pref.enabled&&(pref.tags.length||likes.length||favorites.length));
    const rows=recommendWorks({genres:pref.tags,likes,favorites,popularity,cohort,limit:12});
    return c.json({authenticated:!!user,preference:pref,topics:Object.entries(recommendationGenres).map(([id,label])=>({id,label})),
      mode:personalized?"personalized":"popular",items:rows.map(({genres,...item})=>({...item,tags:genres}))});
  });
  app.put("/preference",bodyLimit({maxSize:1024,onError:c=>c.json({error:"内容过长"},413)}),async c=>{
    const user=await getSocialUser(c);
    if(!user)return c.json({error:"请先登录"},401);
    const p=validatedPreference(await c.req.json().catch(()=>null));
    if(!p)return c.json({error:"推荐设置无效"},400);
    if(!p.enabled) await c.env.DB.prepare("DELETE FROM moji_social_recommendation_preferences WHERE user_id=?").bind(user.id).run();
    else await c.env.DB.prepare("INSERT INTO moji_social_recommendation_preferences(user_id,genres_json,use_history,share_aggregate,updated_at) VALUES(?,?,?,?,?) "+
      "ON CONFLICT(user_id) DO UPDATE SET genres_json=excluded.genres_json,use_history=excluded.use_history,share_aggregate=excluded.share_aggregate,updated_at=excluded.updated_at")
      .bind(user.id,JSON.stringify(p.tags),Number(p.useHistory),Number(p.shareAggregate),now()).run();
    return c.json({ok:true});
  });
  app.delete("/preference",async c=>{
    const user=await getSocialUser(c);
    if(!user)return c.json({error:"请先登录"},401);
    await c.env.DB.prepare("DELETE FROM moji_social_recommendation_preferences WHERE user_id=?").bind(user.id).run();
    return c.json({ok:true});
  });
  return app;
}
