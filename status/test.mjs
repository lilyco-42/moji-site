import assert from "node:assert/strict";
import worker from "./worker.mjs";
let requests=0, cached;
globalThis.caches={default:{
  match:async key=>cached?.url===key.url?cached.value.clone():undefined,
  put:async (key,value)=>{cached={url:key.url,value}}
}};
globalThis.fetch=async (url,options)=>{
  requests++;
  assert.equal(options.headers,undefined);
  const target=new URL(url);
  if(target.pathname==="/")return new Response("error code: 1027",{status:429});
  if(target.pathname==="/api/trending")return Response.json({items:[]});
  if(target.pathname.startsWith("/api/catalog-cover-image/"))return new Response(new Uint8Array(256),{headers:{"Content-Type":"image/jpeg"}});
  if(target.hostname==="media.lilyco42.top") return new Response("bad",{status:503});
  throw new Error("timeout");
};
const read=path=>worker.fetch(new Request("https://status.lilyco42.top"+path,{headers:{Cookie:"private=abc"}}),
  {CACHE_SECONDS:180,TIMEOUT_MS:6000},{waitUntil(){}});
assert.equal((await read("/unknown")).status,404);
const [a,b]=await Promise.all([read("/api/status"),read("/api/status?q=1")]);
const snapshot=await a.json();
assert.deepEqual(snapshot.services.map(item=>item.state),["quota","invalid","ok","failed","unknown"]);
assert.deepEqual(snapshot,await b.json());
assert.deepEqual(snapshot,await (await read("/api/status?refresh=yes")).json());
assert.equal(requests,5);
console.log("Status classification, parallel requests and cache isolation passed");
