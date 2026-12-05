// Curated from the site's readable catalog. Never suggest arbitrary upstream IDs.
export const recommendationGenres = {
  fantasy:"奇幻",adventure:"冒险",humor:"搞笑","sci-fi":"科幻",
  history:"历史",mystery:"悬疑","slice-of-life":"日常",education:"知识",
} as const;
export type RecommendationGenre = keyof typeof recommendationGenres;
type Work = {id:string;title:string;genres:readonly RecommendationGenre[];cover:string};
export type RecommendationItem = Work & {reason:string};
type Row = readonly [string,string,...RecommendationGenre[]];
const rows: readonly Row[] = [
  ["pepper-carrot","小辣椒与萝卜头","fantasy","adventure","humor"],
  ["star-station","星海驿站","sci-fi","mystery"],
  ["xkcd","xkcd","education","humor"],
  ["sandra-and-woo","Sandra and Woo","slice-of-life","humor"],
  ["skin-horse","Skin Horse","sci-fi","humor","mystery"],
  ["rice-boy","Rice Boy","fantasy","adventure"],
  ["order-of-tales","Order of Tales","fantasy","adventure"],
  ["vattu","Vattu","fantasy","adventure"],
  ["3rd-voice","3rd Voice","fantasy","mystery"],
  ["gaia","Gaia","adventure","fantasy"],
  ["bound-by-law","Bound by Law?","education","history"],
  ["theft","Theft! A History of Music","history","education"],
  ["little-nemo","Little Nemo in Slumberland","fantasy","adventure","history"],
  ["dream-of-the-rarebit-fiend","Dream of the Rarebit Fiend","mystery","fantasy","history"],
  ["popeye","Thimble Theatre（大力水手）1919–1930","adventure","humor","history"],
  ["bringing-up-father","Bringing Up Father（1919–1924 精装合集）","humor","slice-of-life","history"],
  ["becassine","Bécassine（1919–1939 精装相册）","slice-of-life","history"],
  ["buck-rogers","Buck Rogers 2430 A.D.（1930–1931 周日版）","sci-fi","adventure","history"],
  ["foxy-grandpa","Foxy Grandpa（1902–1908 精装翻翻书与连环画）","humor","slice-of-life"],
  ["tailspin-tommy","Tailspin Tommy（1938–1939 周日版）","adventure","history"],
  ["charlie-chaplin","Charlie Chaplin’s Comic Capers（1917 整版彩印连环画）","humor","history"],
  ["bobby-make-believe","Bobby Make-Believe（1915–1917 周日版）","fantasy","adventure"],
  ["naps-of-polly-sleepyhead","Naps of Polly Sleepyhead（1906–1907 周日版）","fantasy","mystery"],
  ["freckles-and-his-friends","Freckles and His Friends（1919–1929 日报）","slice-of-life","history"],
  ["diary-of-snubs","Diary of Snubs, Our Dog（1923–1927 日报）","slice-of-life","humor"],
  ["newlyweds","Newlyweds（1907–1913 日报）","slice-of-life","humor"],
];
const works:readonly Work[]=rows.map(([id,title,...genres])=>({
  id,title,genres,cover:"https://media.lilyco42.top/covers/readable/"+id+".avif",
}));
const byId=new Map(works.map(work=>[work.id,work]));
export const recommendationSeedWorks:readonly Work[]=Object.freeze(works);
export const curatedRecommendationIds:readonly string[]=Object.freeze(works.map(work=>work.id));
export const isRecommendationGenre=(value:unknown):value is RecommendationGenre=>
  typeof value==="string"&&Object.hasOwn(recommendationGenres,value);

type RankOptions = {
  genres?: readonly RecommendationGenre[]; likes?: readonly string[]; favorites?: readonly string[];
  popularity?: ReadonlyMap<string,number>; cohort?: ReadonlyMap<string,number>; limit?:number;
};
export function recommendWorks({genres=[],likes=[],favorites=[],popularity,cohort,limit=12}:RankOptions={}):RecommendationItem[] {
  const preferred=new Set(genres.filter(isRecommendationGenre));
  const likesSet=new Set(likes.slice(0,60)); const savedSet=new Set(favorites.slice(0,60));
  const seen=new Set([...likesSet,...savedSet]);
  const interest=new Map<RecommendationGenre,number>();
  const add=(genre:RecommendationGenre,n:number)=>interest.set(genre,Math.min(8,(interest.get(genre)??0)+n));
  for(const genre of preferred) add(genre,4);
  for(const id of seen){
    const work=byId.get(id);
    if(!work)continue;
    for(const genre of work.genres) add(genre,(savedSet.has(id)?2:1)/work.genres.length);
  }
  const hot=(id:string)=>{
    const n=popularity?.get(id)??0;
    return Number.isFinite(n)&&n>0 ? Math.min(1,Math.log1p(n)/6) : 0;
  };
  const cohortBoost=(id:string)=>{
    const n=cohort?.get(id)??0;
    // Caller must first compute counts of distinct, opted-in people; independently suppress small cells.
    return interest.size>0&&Number.isSafeInteger(n)&&n>=5 ? Math.min(2.5,Math.log1p(n)) : 0;
  };
  const scored=works.map((item,index)=>{
    const affinity=item.genres.reduce((score,key)=>score+(interest.get(key)??0),0)/Math.sqrt(item.genres.length);
    const topic=[...item.genres].sort((a,b)=>(interest.get(b)??0)-(interest.get(a)??0))[0]!;
    const group=cohortBoost(item.id);
    return {item,index,affinity,topic,group,score:affinity+group+hot(item.id)*(interest.size ? 0.65 : 2)};
  });
  const picked:RecommendationItem[]=[];
  const q=Math.max(0,Math.min(24,Number.isFinite(limit)?Math.floor(limit):12));
  const used=new Map<RecommendationGenre,number>();
  while(scored.length&&picked.length<q){
    scored.sort((a,b)=>Number(seen.has(a.item.id))-Number(seen.has(b.item.id))||
      (b.score-(used.get(b.topic)??0)*0.45)-(a.score-(used.get(a.topic)??0)*0.45)||a.index-b.index);
    const {item,topic,affinity,group}=scored.shift()!;
    used.set(topic,(used.get(topic)??0)+1);
    const reason=group>0 ? "同好也喜欢" : affinity>0 ? (preferred.has(topic)?"与你选的题材相符：":"与你最近喜欢的题材相近：")+recommendationGenres[topic] :
      hot(item.id)>0 ? "站内热门" : "编辑精选";
    picked.push({...item,reason});
  }
  return picked;
}
