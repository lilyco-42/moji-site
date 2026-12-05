// Compact local recall floor for configured title translations. This is derived
// entirely from the existing catalog and does not replace live or indexed results.
import {readFileSync,writeFileSync} from "node:fs";
const read=(name)=>JSON.parse(readFileSync(new URL("../"+name,import.meta.url),"utf8"));
const items=read("public/catalog.json").items;
const aliases=read("shared/search-aliases.json");
const terms=[...new Set(Object.values(aliases).map(s=>s.toLowerCase()))].sort();
const snapshot={};
for(const term of terms){
  const rows=items.filter(item=>item[5]!=="manwa"&&item[1].toLowerCase().includes(term));
  const rank=([,t])=>{const title=t.toLowerCase();return title===term?0:title.startsWith(term)?1:2;};
  rows.sort((a,b)=>rank(a)-rank(b)||Number(b[3])-Number(a[3])||(a[0]<b[0]?-1:1));
  snapshot[term]=rows.slice(0,64);
}
const result=JSON.stringify(snapshot)+"\n";
const path=new URL("../shared/search-alias-catalogue.json",import.meta.url);
if(process.argv.includes("--check")){
  if(readFileSync(path,"utf8")!==result) throw Error("Rebuild shared/search-alias-catalogue.json");
  for(const key of ["frieren","attack on titan","naruto"]){
    const sources=new Set(snapshot[key].map(r=>r[5]));
    if(!sources.has("kitsu")||!sources.has("mangadex"))throw Error("Missing indexed sources: "+key);
  }
}else writeFileSync(path,result);
console.log("Alias catalogue:",terms.length,"terms,",Buffer.byteLength(result),"bytes");
