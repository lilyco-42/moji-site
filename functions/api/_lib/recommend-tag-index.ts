import { recommendationGenres, type RecommendationGenre } from "./recommend-rank";

export const recommendationTagAssetPath="/search/recommend-tags-v1.json";
const genresInBitOrder:readonly RecommendationGenre[]=[
  "fantasy","adventure","humor","sci-fi","history","mystery","slice-of-life","education",
];
const allBits=(1<<genresInBitOrder.length)-1;
export type TaggedWork={id:string;title:string;genres:RecommendationGenre[];cover:string;author?:string};
export type RecommendationTagIndex={works:readonly TaggedWork[];genresById:ReadonlyMap<string,number>};
const validId=(n:unknown):n is number => typeof n==="number"&&Number.isSafeInteger(n)&&n>0&&n<=999999999;
const validBits=(n:unknown):n is number => typeof n==="number"&&Number.isInteger(n)&&n>0&&n<=allBits;
const genreMask=(bits:number)=>genresInBitOrder.filter((key,i)=>Object.hasOwn(recommendationGenres,key)&&(bits&(1<<i))!==0);

export function parseRecommendationTagIndex(value:unknown):RecommendationTagIndex|null{
  if(!value||typeof value!=="object")return null;
  const raw=value as {version?:unknown;lookup?:unknown;works?:unknown};
  if(raw.version!==1||!Array.isArray(raw.lookup)||!Array.isArray(raw.works)||raw.lookup.length>16000||raw.works.length>384)return null;
  const genresById=new Map<string,number>();
  for(const r of raw.lookup){
    if(!Array.isArray(r)||r.length!==2||!validId(r[0])||!validBits(r[1]))continue;
    genresById.set("mw-"+r[0],r[1]);
  }
  const works:TaggedWork[]=[];
  const seen=new Set<string>();
  for(const r of raw.works){
    if(!Array.isArray(r)||r.length!==4||!validId(r[0])||typeof r[1]!=="string"||!r[1].trim()||r[1].length>150||
      !validBits(r[2])||typeof r[3]!=="string"||r[3].length>90)continue;
    const id="mw-"+r[0];
    if(genresById.get(id)!==r[2]||seen.has(id))continue;
    seen.add(id);
    works.push({id,title:r[1],genres:genreMask(r[2]),cover:"",...(r[3]?{author:r[3]}:{})});
  }
  return {works,genresById};
}

export function taggedWorkGenres(id:string,index:RecommendationTagIndex|null|undefined):RecommendationGenre[]{
  return genreMask(index?.genresById.get(id)??0);
}

export function taggedCandidateWorks(index:RecommendationTagIndex|null|undefined,options:{
  genres?:readonly RecommendationGenre[];preferIds?:readonly string[];limit?:number;excludeId?:string;
}={}):TaggedWork[]{
  if(!index)return [];
  const limit=Math.max(0,Math.min(384,Math.floor(options.limit??120)));
  if(!limit)return [];
  const requested=new Set(options.genres??[]);
  const prefer=new Set((options.preferIds??[]).slice(0,120));
  const eligible=index.works.filter(w=>w.id!==options.excludeId&&(!requested.size||w.genres.some(g=>requested.has(g))));
  if(!prefer.size&&eligible.length<=limit)return eligible;
  // Stable sort preserves the build-time sample ordering among equal weights.
  return eligible.map((w,i)=>({w,i,weight:Number(prefer.has(w.id))*10+w.genres.reduce((n,g)=>n+Number(requested.has(g)),0)}))
    .sort((a,b)=>b.weight-a.weight||a.i-b.i).slice(0,limit).map(x=>x.w);
}
