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
  let DB, migrate, migrateTimed, migrateDevice;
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
    migrateTimed=async()=>admin.unsafe(await readFile("supabase/migrations/0007_moji_timed_bans.sql","utf8")).simple();
    migrateDevice=async()=>admin.unsafe(await readFile("supabase/migrations/0008_moji_login_device.sql","utf8")).simple();
    const scoped=openSocialPostgres(local,true);
    close=async()=>{await scoped.close();await admin.end();}; DB=scoped.db;
  } else {
    const db=new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    close=async()=>db.close();
    db.exec(await readFile("migrations/0001_social_auth.sql","utf8"));
    migrate=async()=>db.exec(await readFile("migrations/0005_social_moderation.sql","utf8"));
    migrateTimed=async()=>db.exec(await readFile("migrations/0006_social_timed_bans.sql","utf8"));
    migrateDevice=async()=>db.exec(await readFile("migrations/0007_social_login_device.sql","utf8"));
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
  async function request(path,{method="GET",cookie,body,agent,requestOrigin=origin}={}) {
    const headers=new Headers({Origin:requestOrigin});
    if(agent)headers.set("User-Agent",agent);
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
  await migrate();await migrate();await migrateTimed();if(local)await migrateTimed();enabled=true;
  assert.equal((await moderateUser(DB,alice.id,alice.id,"ban","reason")).status,400);
  assert.equal((await moderateUser(DB,alice.id,randomUUID(),"ban","reason")).status,404);
  assert.equal((await moderateUser(DB,alice.id,bob.id,"ban","")).status,400);
  assert.equal((await moderateUser(DB,alice.id,bob.id,"destroy","reason")).status,400);
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Repeated spam"),{ok:true,banned:true,changed:true,expiresAt:null});
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Again"),{ok:true,banned:true,changed:false,expiresAt:null});
  assert.equal((await (await request("/session",{cookie:bob.cookie})).json()).user,null);
  const login=await request("/login",{method:"POST",body:{username:"bob",password}});
  assert.equal(login.status,403);assert.equal(login.headers.get("set-cookie"),null);
  assert.equal((await (await request("/session",{cookie:alice.cookie})).json()).user.id,alice.id);
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"unban"),{ok:true,banned:false,changed:true,expiresAt:null});
  assert.equal((await (await request("/session",{cookie:bob.cookie})).json()).user,null);
  const accepted=await request("/login",{method:"POST",body:{username:"bob",password}});
  assert.equal(accepted.status,200);
  const fresh=accepted.headers.get("set-cookie").split(";")[0];
  assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"unban"),{ok:true,banned:false,changed:false,expiresAt:null});
  assert.equal((await (await request("/session",{cookie:fresh})).json()).user.id,bob.id);
  const audit=await DB.prepare("SELECT COUNT(*) AS count FROM moji_social_admin_audit WHERE subject_id=?").bind(bob.id).first();
  assert.equal(Number(audit.count),4);
  assert.equal((await moderateUser(DB,alice.id,bob.id,"ban","Repeated spam","toString")).status,400);
  const now=Date.now, start=Math.floor(now()/1000);
  Date.now=()=>start*1000;
  try {
    const hour=start+3600;
    assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Timed spam","hour"),{ok:true,banned:true,changed:true,expiresAt:hour});
    assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Don't extend","month"),{ok:true,banned:true,changed:false,expiresAt:hour});
    const events=await DB.prepare("SELECT expires_at FROM moji_social_admin_audit WHERE subject_id=? AND reason=?").bind(bob.id,"Don't extend").first();
    assert.equal(Number(events.expires_at),hour);
    assert.equal((await (await request("/session",{cookie:fresh})).json()).user,null);
    Date.now=()=>(hour-1)*1000;
    assert.equal((await request("/login",{method:"POST",body:{username:"bob",password}})).status,403);
    Date.now=()=>hour*1000;
    const later=await request("/login",{method:"POST",body:{username:"bob",password}});
    assert.equal(later.status,200);
    const laterToken=later.headers.get("set-cookie").split(";")[0];
    assert.equal((await (await request("/session",{cookie:fresh})).json()).user,null,"older session stays revoked at expiry");
    assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"unban"),{ok:true,banned:false,changed:false,expiresAt:null});
    assert.equal((await (await request("/session",{cookie:laterToken})).json()).user.id,bob.id,"unban of expired ban keeps fresh login");
    assert.deepEqual(await moderateUser(DB,alice.id,bob.id,"ban","Second offence","week"),{ok:true,banned:true,changed:true,expiresAt:hour+604800});
    assert.equal((await (await request("/session",{cookie:laterToken})).json()).user,null);
  } finally {Date.now=now;}
  await migrateDevice();
  if(local) await migrateDevice();
  assert.equal((await request("/login-device")).status,401);
  const agent="Mozilla/5.0 (Linux; Android 15; model-PersonalIdentifier-TEST) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36";
  const notStored=await request("/login",{method:"POST",body:{username:"alice",password},agent,cookie:alice.cookie});
  const absentToken=notStored.headers.get("set-cookie").split(";")[0];
  assert.equal((await (await request("/login-device",{cookie:absentToken})).json()).device,null);
  const stored=await request("/login",{method:"POST",body:{username:"alice",password,recordDevice:true},agent,cookie:absentToken});
  assert.equal(stored.status,200);
  const deviceToken=stored.headers.get("set-cookie").split(";")[0];
  const d=(await (await request("/login-device",{cookie:deviceToken})).json()).device;
  assert.deepEqual([d.kind,d.system,d.browser],["手机","Android","Chrome"]);
  assert.ok(Number.isInteger(d.loggedAt));
  const storedSummary=await DB.prepare("SELECT device_summary FROM social_sessions WHERE user_id=?").bind(alice.id).first();
  assert.equal(storedSummary.device_summary,'{"kind":"手机","system":"Android","browser":"Chrome"}');
  assert.equal((await request("/login-device",{method:"DELETE",cookie:deviceToken,requestOrigin:"https://example.invalid"})).status,403);
  assert.equal((await request("/login-device",{method:"DELETE",cookie:deviceToken})).status,200);
  assert.equal((await (await request("/login-device",{cookie:deviceToken})).json()).device,null);
  assert.equal((await (await request("/session",{cookie:deviceToken})).json()).user.id,alice.id);
  console.log((local?"PostgreSQL":"SQLite")+": moderation and authentication checks passed");
} finally {
  await close();
  await rm(scratch,{force:true,recursive:true});
}
