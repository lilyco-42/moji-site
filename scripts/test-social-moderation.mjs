// Run: node scripts/test-social-moderation.mjs (Node 22.13+).
// Optional test of the same suite against a fresh local PG scratch database.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";
import postgres from "postgres";

const scratch=await mkdtemp(join(tmpdir(),"moji-social-moderation-"));
let close=async()=>{};
try {
  const modules=await build({stdin:{contents:`
    export {createAuthRoutes} from "./functions/api/_lib/social-auth";
    export {moderateUser} from "./functions/api/_lib/social-admin-moderation";
    export {openSocialPostgres} from "./functions/api/_lib/social-postgres";
  `,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs"});
  const file=join(scratch,"routes.cjs");
  await writeFile(file,modules.outputFiles[0].contents);
  const {createAuthRoutes,moderateUser,openSocialPostgres}=createRequire(import.meta.url)(file);
  const local=process.env.MOJI_TEST_LOCAL_POSTGRES;
  let DB, migrate;
  if(local) {
    const url=new URL(local);
    assert.equal(url.hostname,"127.0.0.1");
    assert.match(url.pathname,/^\/scratch_[a-z0-9_]+$/);
    const admin=postgres(local,{prepare:false,max:1});
    close=()=>admin.end();
    assert.equal((await admin`SELECT 1 FROM pg_namespace WHERE nspname='moji_social'`).length,0,"fresh scratch database required");
    if(!(await admin`SELECT 1 FROM pg_roles WHERE rolname='moji_social_app'`).length) await admin`CREATE ROLE moji_social_app`;
    await admin.unsafe(await readFile("supabase/migrations/0003_moji_social.sql","utf8")).simple();
    migrate=async()=>admin.unsafe(await readFile("supabase/migrations/0006_moji_moderation.sql","utf8")).simple();
    const scoped=openSocialPostgres(local,true);
    close=async()=>{await scoped.close();await admin.end();}; DB=scoped.db;
  } else {
    const db=new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    close=async()=>db.close();
    db.exec(await readFile("migrations/0001_social_auth.sql","utf8"));
    migrate=async()=>db.exec(await readFile("migrations/0005_social_moderation.sql","utf8"));
    DB={prepare(sql){
      const stmt=db.prepare(sql);
      return {bind(...args){ const write=()=>({meta:{changes:stmt.run(...args).changes}});
        return {first:async()=>stmt.get(...args)??null,run:async()=>write(),write};
      }};
    },async batch(stmts){
      db.exec("BEGIN");
      try {const results=stmts.map(s=>s.write());db.exec("COMMIT");return results;}
      catch(e){db.exec("ROLLBACK");throw e;}
    }};
  }
  const app=createAuthRoutes(), origin="https://moji.lilyco42.top";
  let enabled=false;
  const password="testing-only-example-897";
  async function request(path,{method="GET",cookie,body}={}) {
    const headers=new Headers({Origin:origin});
    if(cookie)headers.set("Cookie",cookie);
    if(body)headers.set("Content-Type","application/json");
    return app.fetch(new Request(origin+path,{method,headers,body:body?JSON.stringify(body):undefined}),
      {DB,MOJI_MODERATION_ENABLED:enabled?"1":""});
  }
  async function register(username) {
    const res=await request("/register",{method:"POST",body:{username,password}});
    assert.equal(res.status,200);
    return {id:(await res.json()).user.id,cookie:res.headers.get("Set-Cookie").split(";")[0]};
  }
  const alice=await register("alice"), bob=await register("bob");
  assert.equal((await (await request("/session",{cookie:bob.cookie})).json()).user.id,bob.id,"works before migration while disabled");
  await migrate();await migrate();enabled=true;
  assert.equal((await moderateUser(DB,alice.id,alice.id,"ban","reason")).status,400);
  assert.equal((await moderateUser(DB,alice.id,randomUUID(),"ban","reason")).status,404);
  assert.equal((await moderateUser(DB,alice.id,bob.id,"ban","")).status,400);
  assert.equal((await moderateUser(DB,alice.id,bob.id,"destroy","reason")).status,400);
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Repeated spam"),{ok:true,banned:true,changed:true});
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Again"),{ok:true,banned:true,changed:false});
  assert.equal((await (await request("/session",{cookie:bob.cookie})).json()).user,null);
  const login=await request("/login",{method:"POST",body:{username:"bob",password}});
  assert.equal(login.status,403);assert.equal(login.headers.get("set-cookie"),null);
  assert.equal((await (await request("/session",{cookie:alice.cookie})).json()).user.id,alice.id);
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"unban"),{ok:true,banned:false,changed:true});
  assert.equal((await (await request("/session",{cookie:bob.cookie})).json()).user,null);
  const accepted=await request("/login",{method:"POST",body:{username:"bob",password}});
  assert.equal(accepted.status,200);
  const fresh=accepted.headers.get("set-cookie").split(";")[0];
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"unban"),{ok:true,banned:false,changed:false});
  assert.equal((await (await request("/session",{cookie:fresh})).json()).user.id,bob.id);
  const audit=await DB.prepare("SELECT COUNT(*) AS count FROM moji_social_admin_audit WHERE subject_id=?").bind(bob.id).first();
  assert.equal(Number(audit.count),4);
  console.log((local?"PostgreSQL":"SQLite")+": moderation and authentication checks passed");
} finally {
  await close();
  await rm(scratch,{force:true,recursive:true});
}
