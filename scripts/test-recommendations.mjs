import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
const tmp=await mkdtemp(join(tmpdir(),"moji-recommendations-")),db=new DatabaseSync(":memory:");
try{
  const bundled=await build({stdin:{contents:'export {recommendationRoutes} from "./functions/api/_lib/recommendations";',resolveDir:process.cwd()},
    bundle:true,write:false,platform:"node",format:"cjs",logLevel:"silent"});
  const file=join(tmp,"reco.cjs");await writeFile(file,bundled.outputFiles[0].contents);
  const {recommendationRoutes}=createRequire(import.meta.url)(file);
  for(const m of ["0001_social_auth","0002_social","0008_social_recommendation_preferences"])db.exec(await readFile("migrations/"+m+".sql","utf8"));
  const DB={prepare(sql){const s=db.prepare(sql);return {bind(...args){return {first:async()=>s.get(...args)??null,
    all:async()=>({results:s.all(...args)}),run:async()=>({meta:{changes:s.run(...args).changes}})};}};}};
  const t=Math.floor(Date.now()/1000),token="a".repeat(64),origin="https://moji.lilyco42.top";
  for (const id of ["reader","cohort1","cohort2","cohort3","cohort4","cohort5","no-opt-in"]){
    db.prepare("INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?)")
      .run(id,id,"b".repeat(64),"c".repeat(32),t);
  }
  db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").run(createHash("sha256").update(token).digest("hex"),"reader",t+3600);
  db.prepare("INSERT INTO moji_social_works(work_id,title,href) VALUES(?,?,?)").run("pepper-carrot","Pepper","bad-user-influenced-url");
  db.prepare("INSERT INTO moji_social_reactions(user_id,work_id,kind,created_at) VALUES(?,?,?,?)").run("no-opt-in","pepper-carrot","like",t);
  const app=recommendationRoutes();
  const ASSETS={fetch:async r=>{
    assert.equal(new URL(r.url).pathname,"/search/recommend-tags-v1.json");
    return Response.json({version:1,
      works:[[777001,"Tagged fantasy recommendation",1,"Reader A"],[777002,"Unrelated history",16,"Reader B"]],
      lookup:[[777000,1],[777001,1],[777002,16]]});
  }};
  const related=await app.fetch(new Request(origin+"/related/mw-777000"),{DB,ASSETS});
  assert.equal(related.status,200);
  const tagResult=await related.json();
  assert.ok(tagResult.items.some(x=>x.id==="mw-777001"),"a real tagged candidate comes into the list");
  assert.ok(!tagResult.items.some(x=>x.id==="mw-777002"),"unrelated tag is excluded");
  assert.ok(!tagResult.items.some(x=>x.id==="mw-777000"),"viewed work is excluded");
  assert.ok(tagResult.topics.some(x=>x.id==="fantasy"));

  const call=async (method,path,body,authed=true,originHeader=origin)=>{
    const headers={Origin:originHeader}; if(authed)headers.Cookie="__Host-moji_session="+token;
    if(body)headers["Content-Type"]="application/json";
    const r=await app.fetch(new Request(origin+path,{method,headers,body:body?JSON.stringify(body):undefined}),{DB});
    return [r.status,await r.json(),r.headers.get("cache-control")];
  };
  const data={enabled:true,useHistory:false,shareAggregate:true,tags:["fantasy","fantasy"]};
  const [guestStatus,guest,cache]=await call("GET","/",undefined,false);
  assert.equal(guestStatus,200);assert.equal(guest.mode,"popular");assert.equal(guest.authenticated,false);assert.match(cache,/no-store/);
  assert.equal((await call("PUT","/preference",data,false))[0],401);
  assert.equal((await call("PUT","/preference",data,true,"https://other.invalid"))[0],403);
  assert.equal((await call("PUT","/preference",{...data,tags:["device-profile"]}))[0],400);
  assert.equal((await call("PUT","/preference",data))[0],200);
  const [,first]=await call("GET","/");
  assert.deepEqual(first.preference,{enabled:true,useHistory:false,shareAggregate:false,tags:["fantasy"]});
  assert.equal(first.mode,"personalized");
  for(let n=1;n<=5;n++){
    const id="cohort"+n;
    db.prepare("INSERT INTO moji_social_recommendation_preferences(user_id,genres_json,use_history,share_aggregate,updated_at) VALUES(?,?,?,?,?)")
      .run(id,'["fantasy"]',1,1,t);
    for(const kind of ["like","favorite"]) db.prepare("INSERT INTO moji_social_reactions(user_id,work_id,kind,created_at) VALUES(?,?,?,?)").run(id,"pepper-carrot",kind,t);
    if(n===4)assert.notEqual((await call("GET","/"))[1].items.find(i=>i.id==="pepper-carrot")?.reason,"同好也喜欢");
  }
  const [,group]=await call("GET","/");
  assert.equal(group.items.find(i=>i.id==="pepper-carrot")?.reason,"同好也喜欢");
  assert.equal(JSON.stringify(group).includes("cohort"),false);
  assert.equal(JSON.stringify(group).includes("bad-user-influenced-url"),false);
  assert.equal((await call("DELETE","/preference"))[0],200);
  const [,reset]=await call("GET","/");
  assert.equal(reset.preference.enabled,false);assert.equal(reset.mode,"popular");
  assert.equal(db.prepare("SELECT 1 FROM moji_social_recommendation_preferences WHERE user_id='reader'").get(),undefined);
  console.log("Recommendation routes: opt-in, cache/origin/auth, anonymous 5-member threshold, reset and fallback passed");
}finally{db.close();await rm(tmp,{force:true,recursive:true});}
