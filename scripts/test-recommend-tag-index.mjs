import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {build} from "esbuild";
import {gzipSync} from "node:zlib";
const {outputFiles}=await build({entryPoints:["functions/api/_lib/recommend-tag-index.ts"],bundle:true,write:false,platform:"node",format:"esm"});
const {parseRecommendationTagIndex,taggedCandidateWorks,taggedWorkGenres}=await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
const payload=await readFile("public/search/recommend-tags-v1.json");
const raw=JSON.parse(payload);
const idx=parseRecommendationTagIndex(raw);
assert.ok(idx && idx.works.length>26 && idx.genresById.size>idx.works.length);
assert.ok(payload.length<=150_000);
for(const genre of ["fantasy","adventure","humor","sci-fi","history","mystery","slice-of-life","education"]){
  const matches=taggedCandidateWorks(idx,{genres:[genre],limit:384});
  for(const item of matches)assert.ok(taggedWorkGenres(item.id,idx).includes(genre));
  console.log(genre,matches.length);
}
const fantasy=taggedCandidateWorks(idx,{genres:["fantasy"],limit:384});
assert.ok(fantasy.length>26);
const last=fantasy.at(-1);
assert.equal(taggedCandidateWorks(idx,{genres:["fantasy"],limit:1,preferIds:[last.id]})[0].id,last.id);
assert.ok(!taggedCandidateWorks(idx,{limit:384,excludeId:last.id}).some(x=>x.id===last.id));
assert.equal(parseRecommendationTagIndex({...raw,version:2}),null);
assert.equal(parseRecommendationTagIndex({version:1,works:[[42,"wrong",255,""]],lookup:[[42,1]]}).works.length,0);
assert.deepEqual(taggedWorkGenres("unclassified",idx),[]);
console.log("catalog tag index verified:", idx.works.length,idx.genresById.size,payload.length,gzipSync(payload).length);
