import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

const output=await build({stdin:{contents:`export {reserveSignup} from "./functions/api/_lib/registration-guard";export {createAuthRoutes} from "./functions/api/_lib/social-auth";`,resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"esm"});
const {reserveSignup,createAuthRoutes}=await import("data:text/javascript;base64,"+Buffer.from(output.outputFiles[0].contents).toString("base64"));
const migration=await readFile("migrations/0001_social_auth.sql","utf8");
const email=await readFile("migrations/0003_social_email.sql","utf8");
const pepper="p".repeat(32);
function fixture(){
  const db=new DatabaseSync(":memory:");
  db.exec(migration+email);
  return {db,api:{prepare(q){const st=db.prepare(q);return {bind(...args){return {first:async()=>st.get(...args)??null,run:async()=>({meta:{changes:Number(st.run(...args).changes)}})};}};},batch:async ss=>Promise.all(ss.map(s=>s.run()))}};
}
let {db,api}=fixture();
for(let i=0;i<5;i++)assert.equal((await reserveSignup(api,{ip:"203.0.113.2",email:"sample"+i+"@example.invalid",pepper},900)).ok,true);
assert.deepEqual(await reserveSignup(api,{ip:"203.0.113.2",email:"fresh@example.invalid",pepper},901),{ok:false,status:429,retryAfter:899});
assert.equal((await reserveSignup(api,{ip:"203.0.113.3",email:"sample.4@gmail.com",pepper},901)).ok,true);
assert.equal((await reserveSignup(api,{ip:"203.0.113.4",email:"sample4+more@googlemail.com",pepper},901)).status,429);
assert.equal((await reserveSignup(api,{ip:"203.0.113.2",email:"fresh@example.invalid",pepper},1800)).ok,true);
const rows=db.prepare("SELECT bucket_key FROM social_auth_limits").all();
assert.ok(rows.every(r=>/^[a-f0-9]{64}$/.test(r.bucket_key)));
assert.ok(!rows.some(r=>r.bucket_key===createHash("sha256").update("moji-signup-v2:network:1:203.0.113.2").digest("hex")));
db.prepare("INSERT INTO social_users(id,username,password_hash,salt,created_at) VALUES(?,?,?,?,?)").run("qa","verify_test","b".repeat(64),"c".repeat(32),1);
db.prepare("INSERT INTO moji_social_user_emails(user_id,email,verified_at) VALUES(?,?,?)").run("qa","known@example.invalid",1);
assert.equal((await reserveSignup(api,{ip:"203.0.113.4",email:"known@example.invalid",pepper},1800)).status,429);
db.close();
({db,api}=fixture());
for(let i=0;i<5;i++)assert.equal((await reserveSignup(api,{ip:"2001:db8:4:5::"+(i+1),email:"sample"+i+"@example.invalid",pepper},900)).ok,true);
assert.equal((await reserveSignup(api,{ip:"2001:db8:4:5:1111:ffff::2",email:"other@example.invalid",pepper},900)).status,429);
assert.equal((await reserveSignup(api,{ip:"2001:db8:4:6::1",email:"other@example.invalid",pepper},900)).ok,true);
db.close();
({db,api}=fixture());
for(let i=0;i<30;i++)assert.equal((await reserveSignup(api,{ip:"2a06:98c0:3600::103",email:"sample"+i+"@example.invalid",pepper},900)).ok,true);
assert.equal((await reserveSignup(api,{ip:"203.0.113.8",email:"capped@example.invalid",pepper},900)).status,429);
for(let i=0;i<30;i++)assert.equal((await reserveSignup(api,{ip:"203.0.113."+ (i+20),email:"new"+i+"@example.invalid",pepper},1800)).ok,true);
for(let i=0;i<10;i++)assert.equal((await reserveSignup(api,{ip:"203.0.113."+ (i+100),email:"day"+i+"@example.invalid",pepper},2700)).ok,true);
assert.equal((await reserveSignup(api,{ip:"203.0.113.109",email:"after@example.invalid",pepper},2700)).status,429);
db.close();
({db,api}=fixture());
const settings={DB:api,MOJI_EMAIL_PEPPER:pepper,MOJI_RESEND_API_KEY:"test-local-only",MOJI_EMAIL_FROM:"qa@example.invalid"};
const auth=createAuthRoutes();
const originalFetch=globalThis.fetch;
let deliveries=0, otp;
globalThis.fetch=async (_url,init)=>{
  deliveries++;
  const message=JSON.parse(init.body);
  assert.equal(message.to[0],"qa-reader@example.invalid");
  otp=message.text.match(/[0-9A-F]{8}/)[0];
  return Response.json({id:"fixture"});
};
const origin="https://moji.lilyco42.top";
function call(path,body,ip,cookie) {
  const headers=new Headers({Origin:origin,"Content-Type":"application/json","CF-Connecting-IP":ip});
  if(cookie)headers.set("Cookie",cookie);
  return auth.fetch(new Request(origin+path,{method:"POST",headers,body:JSON.stringify(body)}),settings);
}
try{
 const first=await call("/register",{username:"qa_reader",password:"local-smoke-password",email:"qa-reader@example.invalid"},"203.0.113.3");
 assert.equal(first.status,200);
 const firstBody=await first.json();
 assert.equal(firstBody.verificationSent,true);
 assert.equal(deliveries,1);
 const cookie=first.headers.get("set-cookie").split(";")[0];
 const repeat=await call("/register",{username:"other_reader",password:"local-smoke-password",email:"qa-reader@example.invalid"},"203.0.113.4");
 assert.equal(repeat.status,429);
 assert.match(repeat.headers.get("retry-after"),/^[0-9]+$/);
 assert.equal(deliveries,1);
 const verify=await call("/email/verify",{code:otp},"203.0.113.3",cookie);
 assert.equal(verify.status,200);
 const verifiedRepeat=await call("/register",{username:"third_reader",password:"local-smoke-password",email:"qa-reader@example.invalid"},"203.0.113.5");
 assert.equal(verifiedRepeat.status,429);
 assert.deepEqual(await verifiedRepeat.json(),await repeat.json());
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM social_users").get().n,1);
 assert.equal(deliveries,1);
}finally{globalThis.fetch=originalFetch;db.close();}
console.log("Registration guard: bounded burst/day, CIDR, mailbox, expiry, Cloudflare proxy, keyed privacy and signup-to-email-verification tests pass");
