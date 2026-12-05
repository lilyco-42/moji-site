import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {build} from "esbuild";

const tmp=await mkdtemp(join(tmpdir(),"moji-metrics-"));
try{
 const target=join(tmp,"routes.cjs");
 const result=await build({stdin:{contents:'export {createAnonymousMetricsRoutes} from "./functions/api/_lib/anonymous-metrics";',resolveDir:process.cwd()},bundle:true,write:false,platform:"node",format:"cjs",logLevel:"silent"});
 await writeFile(target,result.outputFiles[0].contents);
 const {createAnonymousMetricsRoutes}=createRequire(import.meta.url)(target);
 const app=createAnonymousMetricsRoutes(), points=[], origin="https://moji.lilyco42.top";
 const binding={writeDataPoint(p){points.push(p);}};
 const on={MOJI_ANONYMOUS_METRICS:binding,MOJI_ANONYMOUS_METRICS_ENABLED:"1"};
 const off={MOJI_ANONYMOUS_METRICS:binding};
 const good={consent:true,screen:"small"};
 async function post(env, value, headers={}, cf={country:"KR",city:"Seoul"}){
   const req=new Request(origin+"/anonymous",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json",...headers},body:JSON.stringify(value)});
   Object.defineProperty(req,"cf",{value:cf});
   return app.fetch(req,env);
 }
 assert.deepEqual(await (await app.fetch(new Request(origin+"/anonymous"),off)).json(),{available:false});
 assert.deepEqual(await (await app.fetch(new Request(origin+"/anonymous"),on)).json(),{available:true});
 assert.equal((await post(off,good)).status,204);
 assert.equal((await post(on,good,{"Sec-GPC":"1"})).status,204);
 assert.equal((await post(on,good,{DNT:"1"})).status,204);
 assert.equal((await post(on,good,{Origin:"https://example.invalid"})).status,403);
 assert.equal((await post(on,{...good,device:"specific-phone"})).status,400);
 assert.equal((await post(on,{...good,consent:false})).status,400);
 assert.equal((await post(on,{...good,screen:"arbitrary"})).status,400);
 assert.equal((await post(on,{...good,screen:"0".repeat(200)})).status,413);
 assert.equal(points.length,0);
 assert.equal((await post(on,good,{Cookie:"do-not-record", "CF-Connecting-IP":"192.0.2.2", "CF-IPCountry":"JP","User-Agent":"Private device"})).status,204);
 assert.equal((await post(on,{consent:true,screen:"large"},{"CF-IPCountry":"JP"},{country:"XX"})).status,204);
 assert.deepEqual(points,[{indexes:["moji"],blobs:["small","KR"],doubles:[1]},{indexes:["moji"],blobs:["large","unknown"],doubles:[1]}]);
 console.log("Consent, disabled mode, GPC/DNT, origin, payload limits and coarse-only persistence passed");
}finally{await rm(tmp,{recursive:true,force:true});}
