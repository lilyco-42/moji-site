import {isRecommendationGenre,recommendationGenres,type RecommendationGenre} from "./recommend-rank";

export type TaggedWork = {id:string;title:string;genres:readonly RecommendationGenre[];cover?:string};
export type WorkEngagement = {likes?:number;favorites?:number;commenters?:number};
export type RankedTaggedWork = TaggedWork & {reason:string};

type RankOptions = {
  candidates:readonly TaggedWork[];
  preferred?:readonly RecommendationGenre[];
  historyGenres?:readonly RecommendationGenre[];
  engagement?:ReadonlyMap<string,WorkEngagement>;
  cohort?:ReadonlyMap<string,number>;
  exclude?:ReadonlySet<string>;
  limit?:number;
};

const MIN_COHORT_USERS=5;
const CAP=512;
const amount=(n:number|undefined,max:number)=>typeof n==="number"&&Number.isFinite(n)&&n>0?Math.min(max,n):0;
const distinctGenres=(values:readonly RecommendationGenre[])=>[...new Set(values.filter(isRecommendationGenre))];

export function rankTaggedWorks({candidates,preferred=[],historyGenres=[],engagement,cohort,exclude,limit=12}:RankOptions):RankedTaggedWork[]{
  const wanted=new Set(distinctGenres(preferred));
  const history=new Map<RecommendationGenre,number>();
  for(const genre of historyGenres.slice(0,160)){
    if(isRecommendationGenre(genre))history.set(genre,Math.min(6,(history.get(genre)??0)+1));
  }
  const weight=(genre:RecommendationGenre)=>(wanted.has(genre)?4:0)+Math.min(3,Math.log2(1+(history.get(genre)??0)));
  const length=Math.sqrt((Object.keys(recommendationGenres) as RecommendationGenre[]).reduce((sum,g)=>sum+weight(g)**2,0));
  const selected:RankedTaggedWork[]=[];
  const seen=new Set<string>(); const used=new Map<RecommendationGenre,number>();
  const max=Math.max(0,Math.min(30,Number.isFinite(limit)?Math.floor(limit):12));
  const pool=candidates.slice(0,CAP).flatMap(item=>{
    if(!item.id||!item.title||seen.has(item.id)||exclude?.has(item.id))return [];
    const genres=distinctGenres(item.genres);
    if(!genres.length)return [];
    seen.add(item.id);
    const similarity=length ? genres.reduce((sum,g)=>sum+weight(g),0)/(Math.sqrt(genres.length)*length):0;
    // Keep distinct relevance tiers ahead of popularity. Damping stops high-count outliers
    // from dominating even within one tier; these are reactions, not a citation graph.
    const relevance=similarity>0?Math.max(1,Math.floor(similarity*20+1e-9)):0;
    const best=genres.reduce((a,b)=>weight(a)>=weight(b)?a:b);
    const stats=engagement?.get(item.id);
    const hot=.65*Math.log1p(amount(stats?.likes,1000))+.9*Math.log1p(amount(stats?.favorites,1000))
      +.35*Math.log1p(amount(stats?.commenters,500));
    const votes=cohort?.get(item.id)??0;
    const group=similarity>0&&Number.isSafeInteger(votes)&&votes>=MIN_COHORT_USERS?Math.min(2,Math.log1p(votes)/2):0;
    return [{item:{...item,genres},relevance,similarity,best,hot,group}];
  });
  while(pool.length&&selected.length<max){
    let bestIndex=0;
    const score=(x:typeof pool[number])=>x.hot+x.group-(used.get(x.best)??0)*.22;
    for(let i=1;i<pool.length;i++){
      const a=pool[i],b=pool[bestIndex];
      const delta=a.relevance-b.relevance || score(a)-score(b) || a.similarity-b.similarity;
      if(delta>0||(delta===0&&a.item.id<b.item.id))bestIndex=i;
    }
    const [{item,similarity,best,hot,group}]=pool.splice(bestIndex,1);
    used.set(best,(used.get(best)??0)+1);
    const reason=group>0?"同好也喜欢":similarity>0
      ? (wanted.has(best)?"与你选的题材相符：":"与你最近喜欢的题材相近：")+recommendationGenres[best]
      : hot>0?"站内热门":"站内精选";
    selected.push({...item,reason});
  }
  return selected;
}
