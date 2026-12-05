import {isKitsuCoverUrl,kitsuCoverIdentifier} from "../shared/kitsu-cover";

const eligible=/^(?:mw-[1-9]\d{0,8}|mangadex-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const canResolveCover=(id:string)=>eligible.test(id)||kitsuCoverIdentifier.test(id);
const remembered=new Map<string,{expires:number;value:Promise<string|null>}>();
const queue:(()=>void)[]=[];
let active=0;
function pump(){
  while(active<3&&queue.length>0)queue.shift()!();
}
export function resolveSearchCover(id:string):Promise<string|null>{
  if(!canResolveCover(id))return Promise.resolve(null);
  const reused=remembered.get(id);
  if(reused&&reused.expires>Date.now())return reused.value;
  if(queue.length>=24)return Promise.resolve(null);
  const value=new Promise<string|null>(resolve=>{
    queue.push(()=>{
      active++;
      void fetch("/api/catalog-cover/"+encodeURIComponent(id),{credentials:"omit",signal:AbortSignal.timeout(4500),referrerPolicy:"no-referrer"})
        .then(async r=>{
          if(!r.ok)return null;
          const j=await r.json() as {cover?:unknown};
          const c=j.cover;
          if(typeof c!=="string")return null;
          const kitsuId=kitsuCoverIdentifier.exec(id)?.[1];
          if(kitsuId)return isKitsuCoverUrl(kitsuId,c)?c:null;
          return /^\/api\/md\/img\/u_[a-z0-9_-]+={0,2}$/i.test(c) ||
            /^https:\/\/uploads\.mangadex\.org\/covers\/[a-f0-9-]{36}\/[a-z0-9_-]+\.(?:jpe?g|png|webp|avif)\.256\.jpg$/i.test(c) ? c:null;
        })
        .catch(()=>null)
        .then(resolve)
        .finally(()=>{active--;pump();});
    });
    pump();
  });
  remembered.set(id,{value,expires:Date.now()+120000});
  if(remembered.size>128)remembered.delete(remembered.keys().next().value!);
  return value;
}
