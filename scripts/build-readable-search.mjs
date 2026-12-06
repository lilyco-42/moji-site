import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {normalizeReadableAlias,readableAliasRows} from "../shared/readable-search.ts";
const path=new URL("../shared/readable-search.json",import.meta.url);
const catalogue=JSON.parse(readFileSync(new URL("../public/readable.json",import.meta.url),"utf8"));
const aliases = new Map(), rows = {};
const extra = { "pepper-carrot": ["Pepper & Carrot", "Pepper and Carrot", "Pepper Carrot"] };
for(const work of catalogue.series){
  if(!/^[a-z0-9][a-z0-9-]+$/.test(work.id))continue;
  const variants = new Set([work.id, work.title, ...(Object.hasOwn(extra,work.id)?extra[work.id]:[])].map(normalizeReadableAlias).filter(Boolean));
  if(!variants.size)continue;
  rows[work.id]=[work.id,work.title,0,100000+(work.chapters??[]).reduce((n,c)=>n+(c.pages?.length??0),0),work.cover??"","readable"];
  for(const variant of variants){
    // Ambiguous aliases go through the normal search, not a forced exact match.
    if(aliases.has(variant)&&aliases.get(variant)!==work.id) aliases.set(variant,null);
    else aliases.set(variant,work.id);
  }
}
const output=JSON.stringify({aliases:Object.fromEntries([...aliases].filter(([,v])=>v).sort()),rows})+"\n";
if(process.argv.includes("--check")){
  assert.equal(readFileSync(path,"utf8"),output,"Rebuild shared/readable-search.json");
  for(const variant of ["Pepper & Carrot","Pepper&Carrot","Pepper and Carrot","pepper-carrot","PEPPER CARROT"]){
    assert.equal(readableAliasRows(variant)[0]?.[0],"pepper-carrot",variant);
  }
  for(const [query,id] of [["Popeye","popeye"],["Mickey Mouse","mickey-mouse"],["Becassine","becassine"]]){
    assert.equal(readableAliasRows(query)[0]?.[0],id,query);
  }
  for(const term of ["constructor","__proto__","海贼王","Carrot Only","Pepper & Other"])assert.deepEqual(readableAliasRows(term),[],term);
}else writeFileSync(path,output);
console.log("Readable title aliases:",[...aliases.values()].filter(Boolean).length,"keys");
