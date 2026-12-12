import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createHash, randomUUID} from "node:crypto";
import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
const bundle = await build({entryPoints:["worker.ts"],format:"esm",bundle:true,write:false});
const a="https://books.example.org", b="https://radio.example.org", id=randomUUID();
const sites={[a]:"books",[b]:"radio"}, issuer="https://auth.example.org/api/lilyco";
const grants = new Map();
const runtime=new Miniflare(convertV4MiniflareOptions({
  script:bundle.outputFiles[0].text,modules:true,compatibilityDate:"2026-12-01",
  d1Databases:["DB"],bindings:{SITES:sites,ISSUER:issuer,PENDING_SECONDS:300,SESSION_SECONDS:600,TIMEOUT_MS:5000},
  async outboundService(req) {
    assert.equal(req.url,issuer+"/token");
    const {client_id,code,code_verifier}=await req.json();
    const challenge=createHash("sha256").update(code_verifier).digest("base64url");
    if(grants.get(code)!==client_id+challenge) return new Response(null,{status:401});
    grants.delete(code);
    return Response.json({id});
  }
}));
const call=(site,path,cookie="",method="GET",data,origin=site)=>runtime.dispatchFetch(site+"/api/account/"+path,{
  method,redirect:"manual",headers:{Cookie:cookie,Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(data)
});
const firstCookie=res=>res.headers.get("set-cookie").split(";")[0];
async function login(site,status=303){
  const res=await call(site,"start");
  assert.equal(res.status,303);
  const url=new URL(res.headers.get("Location"));
  assert.equal(url.origin+url.pathname,issuer+"/authorize");
  const params=url.searchParams, code=createHash("sha256").update(randomUUID()).digest("base64url");
  assert.equal(params.get("client_id"),sites[site]);
  grants.set(code,sites[site]+params.get("code_challenge"));
  const path="callback?code="+code+"&state="+params.get("state");
  assert.equal((await call(site,path+"x",firstCookie(res))).status,400);
  const result=await call(site,path,firstCookie(res));
  assert.equal(result.status,status);
  assert.equal((await call(site,path,firstCookie(res))).status,401);
  if(status===303) return firstCookie(result);
}
try {
  const db=await runtime.getD1Database("DB");
  await db.prepare("SELECT 1").first();
  const sql=await readFile("schema.sql","utf8");
  for(const statement of sql.trim().split(/;\n(?=CREATE)/)) await db.prepare(statement).run();
  const spec=await (await call(a,"openapi.json")).json();
  assert.equal(spec.openapi,"3.1.0");
  assert.ok(spec.paths["/me"].patch);
  const ca=await login(a),cb=await login(b);
  assert.equal((await call(b,"me",ca)).status,401);
  assert.equal((await call(a,"me",ca+"; "+ca)).status,401);
  const agentPath=".well-known/agent.json";
  const card=await (await call(a,agentPath,ca)).json();
  assert.deepEqual(card.skills.map(s=>s.id),["accountCapabilities"]);
  assert.equal(card.skills[0].method,"GET");
  assert.equal(card.skills[0].endpoint,"/api/account/capabilities");
  const guide=await (await call(a,"llms.txt")).text();
  assert.ok(guide.includes(card.endpoints.openapi) && guide.includes(card.endpoints.agent));
  for (const path of [...Object.values(card.endpoints),card.skills[0].endpoint]) {
    const guest=await runtime.dispatchFetch(a+path);
    const signed=await runtime.dispatchFetch(a+path,{headers:{Cookie:ca}});
    assert.equal(guest.status,200);
    assert.equal(signed.headers.get("Set-Cookie"),null);
    const data=await signed.text();
    assert.equal(data,await guest.text());
    assert.ok(!data.includes(id) && !data.includes(ca));
    assert.notEqual((await runtime.dispatchFetch(a+path.slice("/api/account".length))).status,200);
  }
  assert.equal((await call("https://unknown.example.org",agentPath)).status,404);
  const meta=await (await call(a,"capabilities")).json();
  assert.deepEqual(meta.operations,Object.values(spec.paths).flatMap(group=>Object.values(group).map(op=>op.operationId)));
  const payload={nickname:"猫",revision:0};
  assert.equal((await call(a,"me",ca,"PATCH",payload,b)).status,403);
  assert.equal((await call(a,"me",ca,"PATCH",{...payload,legacy:"99"})).status,400);
  assert.equal((await call(a,"me",ca,"PATCH",payload)).status,200);
  assert.equal((await call(b,"me",cb,"PATCH",payload)).status,409);
  await db.prepare("INSERT INTO links VALUES('books','old-42',?)").bind(id).run();
  await assert.rejects(db.prepare("INSERT INTO links VALUES('books','old-99',?)").bind(id).run());
  assert.equal((await (await call(a,"me",ca)).json()).legacy,"old-42");
  assert.deepEqual(await (await call(b,"me",cb)).json(),{subject:id,legacy:null,nickname:"猫",revision:1});
  assert.equal((await call(a,"logout-all",ca,"POST")).status,204);
  assert.equal((await call(b,"me",cb)).status,401);
  const fresh=await login(a);
  await db.prepare("UPDATE profiles SET blocked=1").run();
  await login(b,403);
  await db.prepare("UPDATE profiles SET blocked=0").run();
  assert.equal((await call(a,"me",fresh)).status,401);
  console.log("Two-site login, isolated cookies, profile conflict, legacy mappings, revocation and block passed");
} finally {await runtime.dispose()}

const standalone=new Miniflare(convertV4MiniflareOptions({
  script:bundle.outputFiles[0].text,modules:true,compatibilityDate:"2026-12-01",
  bindings:{SITES:sites,ISSUER:issuer,ROOT_DISCOVERY:true},
}));
try {
  for(const path of ["/llms.txt","/.well-known/agent.json","/openapi.json"]) {
    const root=await standalone.dispatchFetch(a+path);
    assert.equal(root.status,200);
    assert.equal(await root.text(),await (await standalone.dispatchFetch(a+"/api/account"+path)).text());
  }
  console.log("Scoped and standalone discovery passed without access to the account store");
} finally {await standalone.dispose()}
