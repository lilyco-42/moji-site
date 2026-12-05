// Run from the repository root on Node 22.13+: node scripts/test-comment-replies.mjs
// Optional isolated Postgres: MOJI_TEST_LOCAL_POSTGRES=postgresql://...@127.0.0.1:.../scratch
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtemp, rm, writeFile, readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import postgres from "postgres";

const root=await mkdtemp(join(tmpdir(),"moji-replies-"));
const compiled=join(root,"routes.cjs");
let close=async()=>{};
try {
  const result=await build({stdin:{contents:`export {socialRoutes} from "./functions/api/_lib/social"; export {openSocialPostgres} from "./functions/api/_lib/social-postgres"`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs",logLevel:"silent"});
  await writeFile(compiled,result.outputFiles[0].contents);
  const {socialRoutes,openSocialPostgres}=createRequire(import.meta.url)(compiled);
  const local=process.env.MOJI_TEST_LOCAL_POSTGRES;
  let DB;
  if(local){
    const url=new URL(local);
    assert.equal(url.hostname,"127.0.0.1");
    assert.match(url.pathname,/^\/scratch_[a-z0-9_]+$/);
    const admin=postgres(local,{prepare:false,max:1});
    close=()=>admin.end();
    assert.equal((await admin`SELECT current_schema()`)[0].current_schema,"public");
    assert.equal((await admin`SELECT 1 FROM pg_namespace WHERE nspname='moji_social'`).length,0,"fresh scratch database required");
    if (!(await admin`SELECT 1 FROM pg_roles WHERE rolname='moji_social_app'`).length) await admin`CREATE ROLE moji_social_app`;
    await admin.unsafe(await readFile("supabase/migrations/0003_moji_social.sql","utf8"));
    const migration=await readFile("supabase/migrations/0005_moji_comment_replies.sql","utf8");
    for(let i=0;i<2;i++) await admin.unsafe(migration);
    const scoped=openSocialPostgres(local,true);
    close=async()=>{await scoped.close();await admin.end();};
    DB=scoped.db;
  } else {
    const db=new DatabaseSync(":memory:");
    close=async()=>db.close();
    for(const path of ["0001_social_auth","0002_social","0004_social_replies"]) db.exec(await readFile("migrations/"+path+".sql","utf8"));
    DB={prepare(sql){
      const statement=db.prepare(sql);
      return {bind(...args){ return {
        first:async()=>statement.get(...args)??null,
        all:async()=>({results:statement.all(...args)}),
        run:async()=>({meta:{changes:statement.run(...args).changes}}),
      };}};
    }};
  }

  const t=Math.floor(Date.now()/1000);
  const tokens=["a".repeat(64),"b".repeat(64)];
  for(const [index,name] of ["alice","bob"].entries()){
    await DB.prepare("INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?)").bind(name,name,"c".repeat(64),"d".repeat(32),t).run();
    await DB.prepare("INSERT INTO social_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(createHash("sha256").update(tokens[index]).digest("hex"),name,t+3600).run();
  }
  const app=socialRoutes(async id=>["work-one","work-two"].includes(id)?id:null);
  const origin="https://moji.lilyco42.top";
  async function call(method,path,user=null,body=undefined){
    const headers=new Headers({Origin:origin});
    if(user!==null) headers.set("Cookie","__Host-moji_session="+tokens[user]);
    if(body!==undefined) headers.set("Content-Type","application/json");
    const res=await app.fetch(new Request(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)}),{DB});
    return [res.status,await res.json()];
  }
  const one="/works/work-one", two="/works/work-two";
  const [status,comment]=await call("POST",one+"/comments",0,{body:"Alice 的原评论"});
  assert.equal(status,201,JSON.stringify(comment));
  const parent=comment.id;
  assert.equal((await call("POST",one+"/comments",null,{body:"匿名回复",replyTo:parent}))[0],401);
  assert.equal((await call("POST",one+"/comments",1,{body:"非法 ID",replyTo:true}))[0],400);
  assert.equal((await call("POST",two+"/comments",1,{body:"跨作品引用",replyTo:parent}))[0],404);
  const [rs,reply]=await call("POST",one+"/comments",1,{body:"Bob 回复 Alice",replyTo:parent});
  assert.equal(rs,201,JSON.stringify(reply));
  const [selfStatus,selfRoot]=await call("POST",one+"/comments",0,{body:"回复自己的原评论",replyTo:parent});
  const [ownNestedStatus,ownNested]=await call("POST",one+"/comments",0,{body:"回复自己的回复",replyTo:selfRoot.id});
  const [otherNestedStatus,otherNested]=await call("POST",one+"/comments",0,{body:"回复别人的回复",replyTo:reply.id});
  assert.deepEqual([selfStatus,ownNestedStatus,otherNestedStatus],[201,201,201]);
  let [,feed]=await call("GET",one);
  assert.deepEqual(feed.comments.find(c=>c.id===selfRoot.id).replyTo,{id:parent,username:"alice"});
  assert.deepEqual(feed.comments.find(c=>c.id===ownNested.id).replyTo,{id:selfRoot.id,username:"alice"});
  assert.deepEqual(feed.comments.find(c=>c.id===otherNested.id).replyTo,{id:reply.id,username:"bob"});
  assert.equal(feed.comments.find(c=>c.id===parent).replyTo,null);
  assert.deepEqual(feed.comments.find(c=>c.id===reply.id).replyTo,{id:parent,username:"alice"});
  assert.equal((await call("DELETE",one+"/comments/"+parent,1))[0],404);
  assert.equal((await call("DELETE",one+"/comments/"+parent,0))[0],200);
  [,feed]=await call("GET",one);
  assert.deepEqual(feed.comments.find(c=>c.id===reply.id).replyTo,{id:null,username:null});
  assert.equal((await call("POST",one+"/comments",1,{body:"已删除",replyTo:parent}))[0],404);
  assert.equal((await call("DELETE",one+"/comments/"+reply.id,1))[0],200);
  console.log((local?"Postgres":"SQLite") + ": comment reply API smoke checks passed");
} finally {
  await close();
  await rm(root,{force:true,recursive:true});
}
