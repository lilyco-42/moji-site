import assert from "node:assert/strict";
import {keepSearchCovers,softDeadline,sufficientLocal} from "../functions/api/_lib/search-deadline.ts";

const first=["mw-1","First title",0,0,"","manwa"];
const wrong=["mw-1","Different provider",0,0,"/different.jpg","kitsu"];
const owned=["mw-1","Same work",0,0,"/api/md/img/example","manwa"];
const other=["mw-2","Other",0,0,"image","manwa"];
const merged=keepSearchCovers([first,wrong,other,owned]);
assert.deepEqual(merged,[["mw-1","First title",0,0,"/api/md/img/example","manwa"],other]);
assert.equal(first[4],"","cached input must not mutate");
assert.deepEqual(keepSearchCovers([owned,first]),[owned]);
const broad=Array.from({length:12},(_,i)=>[String(i),"Spy title "+i]);
assert.equal(sufficientLocal(broad,"spy","spy",40),false,"broad with no exact title must preserve upstream recall");
assert.equal(sufficientLocal([["a","One Piece"]],"海贼王","one piece",40),false,"sparse exact hits must augment");
const exact=Array.from({length:8},(_,i)=>[String(i),i===0?"One Piece":"One Piece "+i]);
assert.equal(sufficientLocal(exact,"海贼王","one piece",40),true,"canonical exact alias plus local variants");
assert.equal(sufficientLocal(Array(10).fill(["a","One Piece"]),"海贼王","one piece",40),false,"duplicate source IDs don't inflate confidence");
assert.deepEqual(await softDeadline(Promise.resolve(["hit"]),100),{ready:true,value:["hit"]});
let finish;
const late=new Promise(resolve=>{finish=resolve;});
assert.deepEqual(await softDeadline(late,5),{ready:false});
finish(["upstream-only"]);
assert.deepEqual(await late,["upstream-only"],"full and sparse searches can still await upstream");
console.log("Search: alias, sparse/broad recall, deduplication, and optional-source deadline passed");

const {searchWithFallbackDetail}=await import("../src/data.ts");
const originalFetch=globalThis.fetch, calls=[];
try {
  globalThis.fetch=async (path,init)=>{
    calls.push([path,init?.signal]);
    return new Response(JSON.stringify({items:[["safe","One Piece",1999,1,"","kitsu"]]}),{headers:{"x-moji-search-partial":path.includes("complete")?"0":"1"}});
  };
  const controller=new AbortController();
  assert.equal((await searchWithFallbackDetail("海贼王",40,controller.signal)).partial,true);
  assert.equal((await searchWithFallbackDetail("海贼王",40,controller.signal,true)).partial,false);
  assert.match(calls[1][0],/&complete=1$/);
  assert.equal(calls[0][1],controller.signal);
  controller.abort();
  assert.deepEqual(await searchWithFallbackDetail("海贼王",40,controller.signal),{items:[],partial:false});
  assert.equal(calls.length,2);
  console.log("Search browser fetch: partial signal, complete query and aborted request passed");
} finally {globalThis.fetch=originalFetch;}

try {
  globalThis.fetch=async path=>{
    assert.match(path,/^\/api\/search\?/,"offline curated alias must not request a full catalogue");
    return new Response(null,{status:503});
  };
  assert.equal((await searchWithFallbackDetail("Pepper & Carrot")).items[0]?.[0],"pepper-carrot");
  globalThis.fetch=async()=>Response.json({items:[["other","Related title",2000,0,"","kitsu"]]});
  assert.deepEqual((await searchWithFallbackDetail("PEPPER CARROT")).items.map(row=>row[0]),["pepper-carrot","other"]);
} finally {globalThis.fetch=originalFetch;}
const {normalizeSearchText,searchWords,mergeSearchPasses}=await import("../shared/search-text.ts");
for(const [input,key] of [
  ["ＡＴＴＡＣＫ　ＯＮ　ＴＩＴＡＮ！","attack on titan"],["Bécassine","becassine"],["Pepper&Carrot","pepper and carrot"],
  ["ONE—PIECE","one piece"],["《葬送的芙莉莲》","葬送的芙莉莲"],["がっこう","がっこう"],
])assert.equal(normalizeSearchText(input),key,input);
assert.equal(searchWords("one fantasy adventure school another long title query").length,6);
assert.equal(searchWords("attack attack on titan").length,2);
assert.deepEqual(mergeSearchPasses([owned,other],[first,["mw-3","Extra",0,0,"","manwa"]]).map(row=>[row[0],row[4]]),
[["mw-1","/api/md/img/example"],["mw-2","image"],["mw-3",""]]);
try {
  globalThis.fetch=async()=>new Response(null,{status:503});
  await assert.rejects(searchWithFallbackDetail("One Piece",40,undefined,true),/full search unavailable/);
} finally {globalThis.fetch=originalFetch;}
const {respectsMixedSearch}=await import("../shared/search-text.ts");
assert.equal(respectsMixedSearch("不存在xyz1234","河门——不存在的神圣"),false);
assert.equal(respectsMixedSearch("漫画 abc123","漫画 ABC123"),true);
const externalTitles=JSON.parse((await import("node:fs")).readFileSync(new URL("../shared/search-source-titles.json",import.meta.url),"utf8"));
assert.equal(externalTitles["shingeki no kyojin"],"attack on titan");
assert.equal(externalTitles["sousou no frieren"],"frieren");

const {coverUrl}=await import("../src/data.ts");
for(const src of ["kitsu-17","/covers/kitsu-17.avif","https://media.lilyco42.top/covers/kitsu-17.avif"]){
  assert.equal(coverUrl(src),"/covers/kitsu-17.avif?reader=1");
  assert.equal(coverUrl(coverUrl(src)),coverUrl(src));
}
assert.equal(coverUrl("/api/md/img/u_token"),"/api/md/img/u_token");
