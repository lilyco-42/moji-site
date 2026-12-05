import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtemp, rm, writeFile, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const tmp=await mkdtemp(join(tmpdir(),"moji-admin-test-")), db=new DatabaseSync(":memory:");
try{
 const file=join(tmp,"admin.cjs");
 const bundled=await build({stdin:{contents:'export { createAdminRoutes } from "./functions/api/_lib/social-admin";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs",logLevel:"silent"});
 await writeFile(file,bundled.outputFiles[0].contents);
 const {createAdminRoutes}=createRequire(import.meta.url)(file);
 for(const name of ["0001_social_auth","0002_social","0003_social_email","0005_social_moderation","0006_social_timed_bans","0007_social_login_device"]) db.exec(await readFile("migrations/"+name+".sql","utf8"));
 const owner="11111111-1111-4111-8111-111111111111", reader="22222222-2222-4222-8222-222222222222";
 const dig=t=>createHash("sha256").update(t).digest("hex");
 const now=Math.floor(Date.now()/1000), t1="a".repeat(64),t2="b".repeat(64);
 for(const [id,username,token] of [[owner,"siteowner",t1],[reader,"testreader",t2]]){
  db.prepare("INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?)").run(id,username,"c".repeat(64),"d".repeat(32),now);
  db.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").run(dig(token),id,now+1000);
 }
 db.prepare("INSERT INTO moji_social_works(work_id,title,href) VALUES(?,?,?)").run("demo1","Demo liked","#/series/demo1");
 db.prepare("INSERT INTO moji_social_works(work_id,title,href) VALUES(?,?,?)").run("demo2","Private favorite","#/series/demo2");
 db.prepare("INSERT INTO moji_social_reactions(user_id,work_id,kind,created_at) VALUES(?,?,?,?)").run(reader,"demo1","like",now);
 db.prepare("INSERT INTO moji_social_reactions(user_id,work_id,kind,created_at) VALUES(?,?,?,?)").run(reader,"demo2","favorite",now);
 const DB={prepare(sql){
  const st=db.prepare(sql);
  return {bind(...args){return {first:async()=>st.get(...args)??null,all:async()=>({results:st.all(...args)})};}};
 }};
 const app=createAdminRoutes();
 const origin="https://moji.lilyco42.top";
 const env={DB,MOJI_ADMIN_USER_ID:owner, MOJI_MODERATION_ENABLED:"1"};
 const get=(path,token,config=env)=>app.fetch(new Request(origin+path,{headers:token?{Cookie:"__Host-moji_session="+token}:{}}),config);
 assert.equal((await get("/users",t1,{...env,MOJI_MODERATION_ENABLED:undefined})).status,403);
 assert.equal((await get("/users")).status,403);
 assert.equal((await get("/users",t1)).status,403);
 db.prepare("INSERT INTO moji_social_user_emails(user_id,email,verified_at) VALUES(?,?,?)").run(owner,"owner@example.invalid",now);
 assert.equal((await get("/users",t2)).status,403);
 const list=await get("/users?q=reader",t1);
 assert.equal(list.status,200);
 assert.match(list.headers.get("cache-control"),/no-store/);
 assert.deepEqual((await list.json()).items,[{id:reader,username:"testreader",createdAt:now,banned:false,bannedUntil:null,emailVerified:false}]);
 assert.equal((await (await get("/users?q=%25",t1)).json()).items.length,0);
 db.prepare("INSERT INTO moji_social_comments(id,user_id,work_id,body,created_at) VALUES(?,?,?,?,?)").run("testcomment",reader,"demo1","Public comment",now);
 assert.equal((await get("/users/"+reader,t2)).status,403);
 const detail=await get("/users/"+reader,t1);
 assert.equal(detail.status,200);
 assert.deepEqual(await detail.json(),{username:"testreader",createdAt:now,verifiedEmail:null,emailVerifiedAt:null,bannedAt:null,bannedUntil:null,likeCount:1,commentCount:1,loginDevice:null,recentComments:[{id:"testcomment",body:"Public comment",createdAt:now,workId:"demo1",title:"Demo liked"}]});
 db.prepare("INSERT INTO moji_social_user_emails(user_id,email,verified_at) VALUES(?,?,?)").run(reader,"reader@example.invalid",now-100);
 assert.equal((await (await get("/users/"+reader,t1)).json()).verifiedEmail,"reader@example.invalid");
 assert.equal(JSON.stringify(await (await get("/users?q=reader",t1)).json()).includes("reader@example.invalid"),false);
 db.prepare("INSERT INTO moji_social_user_bans(user_id,banned_at,banned_by,reason,expires_at) VALUES(?,?,?,?,?)").run(reader,now-50,owner,"test",now+120);
 assert.equal((await (await get("/users/"+reader,t1)).json()).bannedUntil,now+120);
 db.prepare("UPDATE moji_social_user_bans SET expires_at=? WHERE user_id=?").run(now-1,reader);
 assert.equal((await (await get("/users/"+reader,t1)).json()).bannedAt,null);
 const likes=await get("/users/"+reader+"/likes",t1);
 assert.deepEqual((await likes.json()).items,[{id:"demo1",title:"Demo liked",href:"#/series/demo1",likedAt:now}]);
 assert.equal((await get("/users/"+"33333333-3333-4333-8333-333333333333"+"/likes",t1)).status,404);
 const cross=await app.fetch(new Request(origin+"/users/"+reader+"/moderation",{method:"POST",headers:{Origin:"https://example.invalid",Cookie:"__Host-moji_session="+t1,"Content-Type":"application/json"},body:'{"action":"ban","reason":"test"}'}),env);
 assert.equal(cross.status,403);
 console.log("Admin access, owner email verification, literal search, likes-only projection and cross-origin denial passed");
}finally{db.close();await rm(tmp,{recursive:true,force:true});}
