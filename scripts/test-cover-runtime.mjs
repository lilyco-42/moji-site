import {build} from "esbuild";
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import assert from "node:assert/strict";
const {outputFiles}=await build({
  stdin:{resolveDir:process.cwd(),contents:`
    import {fetchCoverSource} from "./functions/api/_lib/catalog-cover.ts";
    export default {async fetch(req){
      try {return await fetchCoverSource(req.url,{Accept:"image/jpeg"},1800)}
      catch {return new Response(null,{status:502})}
    }}
  `},bundle:true,write:false,format:"esm"
});
const seen=[];
const runtime=new Miniflare(convertV4MiniflareOptions({
  modules:true,script:outputFiles[0].text,compatibilityDate:"2026-12-01",
  outboundService:async req=>{
    seen.push(req.url);
    assert.equal(req.headers.get("Accept"),"image/jpeg");
    if(req.url.endsWith("/redirect"))return Response.redirect("https://other.example/");
    return new Response("sample");
  }
}));
try {
  const url="https://source.example";
  assert.equal(await (await runtime.dispatchFetch(url+"/ok")).text(),"sample");
  assert.equal((await runtime.dispatchFetch(url+"/redirect",{redirect:"manual"})).status,502);
  assert.deepEqual(seen,[url+"/ok",url+"/redirect"]);
  console.log("Worker cover fetch and redirect rejection passed");
} finally {await runtime.dispose()}
