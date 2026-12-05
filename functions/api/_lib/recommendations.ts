import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getSocialUser } from "./social-auth";
import { sameMojiOrigin } from "./same-origin";
import { recommendationGenres, recommendationSeedWorks, type RecommendationGenre } from "./recommend-rank";
import { rankTaggedWorks, type TaggedWork, type WorkEngagement } from "./recommend-site-rank";
import { parseRecommendationTagIndex, recommendationTagAssetPath, taggedCandidateWorks, taggedWorkGenres, type RecommendationTagIndex } from "./recommend-tag-index";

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

type Env={DB:D1Database;MOJI_MODERATION_ENABLED?:string;ASSETS?:{fetch(request:Request):Promise<Response>}};
const seeds=new Map(recommendationSeedWorks.map(w=>[w.id,w]));
let indexCache:{until:number;promise:Promise<RecommendationTagIndex|null>}|undefined;
function readIndex(env:Env,origin:string){
  if(!env.ASSETS)return Promise.resolve(null);
  if(indexCache&&indexCache.until>Date.now())return indexCache.promise;
  const loader=env.ASSETS;
  const promise=loader.fetch(new Request(new URL(recommendationTagAssetPath,origin)))
    .then(async r=>r.ok?parseRecommendationTagIndex(await r.json()):null)
    .catch(()=>null);
  indexCache={until:Date.now()+300000,promise};
  void promise.then(index=>{if(!index&&indexCache?.promise===promise)indexCache=undefined;});
  return promise;
}
function genresFor(id:string,index:RecommendationTagIndex|null){
  return seeds.get(id)?.genres ?? taggedWorkGenres(id,index);
}
function candidatesFor(index:RecommendationTagIndex|null,genres:readonly RecommendationGenre[],exclude?:string){
  const dynamic=taggedCandidateWorks(index,{genres,limit:62,excludeId:exclude});
  const curated=[...seeds.values()].filter(w=>w.id!==exclude&&(!genres.length||w.genres.some(g=>genres.includes(g))));
  // Reserve a few positions for known readable choices without letting them prevent newer tagged results.
  const known=new Set(curated.slice(0,12).map(w=>w.id));
  return [...curated.slice(0,12),...dynamic.filter(w=>!known.has(w.id)),...curated.slice(12)].slice(0,75);
}
async function readSignals(db:D1Database,candidates:readonly TaggedWork[]){
  const result=new Map<string,WorkEngagement>();
  const ids=candidates.map(w=>w.id);
  if(!ids.length)return result;
  const m=ids.map(()=>"?").join(","), since=now()-90*86400;
  const [reactions,comments]=await Promise.all([
    db.prepare("SELECT work_id,kind,COUNT(DISTINCT user_id) AS score FROM moji_social_reactions "+
      "WHERE created_at>=? AND work_id IN ("+m+") GROUP BY work_id,kind").bind(since,...ids)
      .all<{work_id:string;kind:string;score:number}>(),
    db.prepare("SELECT work_id,COUNT(DISTINCT user_id) AS score FROM moji_social_comments "+
      "WHERE created_at>=? AND work_id IN ("+m+") GROUP BY work_id").bind(since,...ids)
      .all<{work_id:string;score:number}>(),
  ]);
  for(const r of reactions.results){
    const score=Number(r.score), old=result.get(r.work_id)??{};
    if(r.kind==="like")result.set(r.work_id,{...old,likes:score});
    if(r.kind==="favorite"&&score>=5)result.set(r.work_id,{...old,favorites:score});
  }
  for(const r of comments.results)result.set(r.work_id,{...result.get(r.work_id),commenters:Number(r.score)});
  return result;
}
async function readCohort(db:D1Database,otherThan:string,candidates:readonly TaggedWork[],genres:readonly RecommendationGenre[]){
  const result=new Map<string,number>(); if(!candidates.length||!genres.length)return result;
  const ids=candidates.map(w=>w.id), m=ids.map(()=>"?").join(",");
  const topicMatch=genres.map(()=>"p.genres_json LIKE ?").join(" OR ");
  const r=await db.prepare("SELECT r.work_id,COUNT(DISTINCT r.user_id) AS score FROM moji_social_reactions r "+
    "JOIN moji_social_recommendation_preferences p ON p.user_id=r.user_id "+
    "WHERE p.share_aggregate=1 AND p.use_history=1 AND r.user_id<>? AND r.created_at>=? AND r.work_id IN ("+m+") "+
    "AND ("+topicMatch+") GROUP BY r.work_id HAVING COUNT(DISTINCT r.user_id)>=5")
    .bind(otherThan,now()-90*86400,...ids,...genres.map(t=>'%"'+t+'"%')).all<{work_id:string;score:number}>();
  for(const x of r.results)result.set(x.work_id,Number(x.score));
  return result;
}
const topics=Object.entries(recommendationGenres).map(([id,label])=>({id,label}));
export function recommendationRoutes() {
  const app=new Hono<{Bindings:Env}>();
  app.onError((_e,c)=>c.json({error:"推荐暂时不可用"},503));
  app.use("*",async(c,next)=>{
    c.header("Cache-Control","private, no-store");
    if(c.req.method!=="GET" && !sameMojiOrigin(c.req.url,c.req.header("origin")))return c.json({error:"仅接受站内操作"},403);
    await next();
  });
  app.get("/",async c=>{
    const db=c.env.DB,[user,index]=await Promise.all([getSocialUser(c),readIndex(c.env,c.req.url)]);
    const pref=user?await readPref(db,user.id):fallback();
    const historyGenres:RecommendationGenre[]=[];
    const excluded=new Set<string>();
    if(user&&pref.enabled&&pref.useHistory){
      const r=await db.prepare("SELECT work_id,kind FROM moji_social_reactions WHERE user_id=? ORDER BY created_at DESC LIMIT 60").bind(user.id)
        .all<{work_id:string;kind:string}>();
      for(const x of r.results){
        excluded.add(x.work_id);
        const genres=genresFor(x.work_id,index);
        historyGenres.push(...genres);
        if(x.kind==="favorite")historyGenres.push(...genres);
      }
    }
    const genres=[...new Set([...pref.tags,...historyGenres])];
    const people=user&&pref.enabled&&genres.length>0;
    const candidates=candidatesFor(index,people?genres:[]);
    const [engagement,cohort]=await Promise.all([readSignals(db,candidates),user&&people?readCohort(db,user.id,candidates,genres):Promise.resolve(new Map<string,number>())]);
    const items=rankTaggedWorks({candidates,preferred:pref.tags,historyGenres,engagement,cohort,exclude:excluded,limit:12});
    return c.json({authenticated:!!user,preference:pref,topics,mode:people?"personalized":"popular",
      candidateCount:index?index.works.length:recommendationSeedWorks.length,items:items.map(({genres,...item})=>({...item,tags:genres}))});
  });
  app.get("/related/:workId",async c=>{
    const id=c.req.param("workId");
    if(!/^[a-z0-9][a-z0-9_-]{0,70}$/i.test(id))return c.json({error:"作品编号无效"},400);
    const index=await readIndex(c.env,c.req.url);
    const genres=genresFor(id,index);
    if(!genres.length)return c.json({topics:[],items:[]});
    const candidates=candidatesFor(index,genres,id);
    const engagement=await readSignals(c.env.DB,candidates);
    const items=rankTaggedWorks({candidates,preferred:genres,engagement,limit:8,exclude:new Set([id])});
    return c.json({topics:topics.filter(t=>genres.includes(t.id as RecommendationGenre)),items:items.map(({genres,...item})=>({...item,tags:genres}))});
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
