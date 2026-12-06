// Optional maintainer refresh: fetch public titles only for catalogue anchors
// whose canonical alias already matches an exact local work title.
import {readFileSync,writeFileSync} from "node:fs";
import {normalizeSearchText} from "../shared/search-text.ts";
const read=name=>JSON.parse(readFileSync(new URL("../"+name,import.meta.url),"utf8"));
const rules=read("shared/search-aliases.json");
const items=read("public/catalog.json").items;
const anchors=[];
for(const canonical of new Set(Object.values(rules))){
  const term=normalizeSearchText(canonical);
  const match=items.filter(w=>/^kitsu-[1-9]\d*$/.test(w[0])&&normalizeSearchText(w[1])===term)
    .sort((a,b)=>b[3]-a[3])[0];
  if(match)anchors.push([match[0].slice(6),canonical]);
}
// Canonical title may be a franchise keyword rather than the full primary title.
anchors.push(["56355","frieren"]);
const problem=[], found=new Map();
async function take(){
  while(anchors.length){
    const [id,canonical]=anchors.shift();
    try{
      const reply=await fetch("https://kitsu.app/api/edge/manga/"+id,{signal:AbortSignal.timeout(6500),headers:{Accept:"application/vnd.api+json","User-Agent":"moji-site/1.0 (manga catalog reader)"}});
      if(!reply.ok)throw Error(String(reply.status));
      const data=(await reply.json()).data;
      if(data?.id!==id||data?.type!=="manga")throw Error("unexpected catalogue id");
      for(const name of Object.values(data.attributes.titles??{})){
        if(typeof name!=="string")continue;
        const key=normalizeSearchText(name);
        if(key.length<2||key===normalizeSearchText(canonical))continue;
        if(found.has(key)&&found.get(key)!==canonical)found.set(key,null);
        else found.set(key,canonical);
      }
    }catch{problem.push(id);}
  }
}
await Promise.all(Array.from({length:3},take));
const path=new URL("../shared/search-source-titles.json",import.meta.url);
if(problem.length)console.warn("Unavailable anchors:",problem.join(", "));
let prior={};
try{prior=JSON.parse(readFileSync(path,"utf8"));}catch{}
const entries=new Map(Object.entries(prior));
for(const [key,value] of found){if(value)entries.set(key,value);else entries.delete(key);}
const sorted=[...entries].sort(([a],[b])=>a<b?-1:a>b?1:0);
if(!sorted.length)throw Error("No source titles could be read");
writeFileSync(path,JSON.stringify(Object.fromEntries(sorted),null,2)+"\n");
console.log("Verified upstream title variants:",sorted.length);
