import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
import {build} from "esbuild";

const temp=await mkdtemp(join(tmpdir(),"moji-reco-rank-"));
try{
  const result=await build({entryPoints:["functions/api/_lib/recommend-rank.ts"],bundle:true,write:false,platform:"node",format:"cjs"});
  const file=join(temp,"rank.cjs");
  await writeFile(file,result.outputFiles[0].contents);
  const {recommendWorks,curatedRecommendationIds,isRecommendationGenre}=createRequire(import.meta.url)(file);
  const catalog=JSON.parse(await readFile("public/readable.json","utf8"));
  const byId=new Map(catalog.series.map(work=>[work.id,work]));
  assert.ok(curatedRecommendationIds.length>=20);
  assert.equal(new Set(curatedRecommendationIds).size,curatedRecommendationIds.length);
  const all=recommendWorks({limit:100});
  assert.equal(all.length,24);
  for(const id of curatedRecommendationIds)assert.ok(byId.has(id),id);
  for(const row of all){
    assert.equal(row.title,byId.get(row.id).title);
    assert.equal(row.cover,byId.get(row.id).cover);
    assert.ok(row.genres.every(isRecommendationGenre));
  }
  assert.equal(isRecommendationGenre("__proto__"),false);
  assert.equal(recommendWorks({limit:-1}).length,0);
  assert.ok(recommendWorks({genres:["sci-fi"],limit:1})[0].genres.includes("sci-fi"));
  assert.ok(recommendWorks({genres:["education"],limit:1})[0].genres.includes("education"));
  assert.ok(recommendWorks({likes:["star-station"],limit:1})[0].genres.includes("sci-fi"));
  assert.ok(recommendWorks({favorites:["sandra-and-woo"],limit:1})[0].genres.includes("slice-of-life"));
  const seen=new Set(["pepper-carrot","xkcd","star-station"]);
  assert.ok(recommendWorks({likes:[...seen],limit:10}).every(work=>!seen.has(work.id)));
  assert.equal(recommendWorks({popularity:new Map([["gaia",100],["unknown",1e100]]),limit:1})[0].id,"gaia");
  assert.equal(recommendWorks({popularity:new Map([["gaia",100]]),limit:1})[0].reason,"站内热门");
  assert.equal(recommendWorks({limit:1})[0].reason,"编辑精选");
  assert.deepEqual(recommendWorks({likes:["pepper-carrot"]}),recommendWorks({likes:["pepper-carrot"]}));
  assert.deepEqual(recommendWorks({genres:["fantasy"],cohort:new Map([["gaia",4]])}),recommendWorks({genres:["fantasy"]}));
  assert.deepEqual(recommendWorks({cohort:new Map([["gaia",50]])}),recommendWorks());
  assert.equal(recommendWorks({genres:["fantasy"],cohort:new Map([["gaia",5]]),limit:1})[0].reason,"同好也喜欢");
  console.log("Recommendation ranking: curated readable titles/covers, topic/like/favorite ranking, bounds, unseen-first and honest fallback passed.");
} finally { await rm(temp,{force:true,recursive:true}); }
