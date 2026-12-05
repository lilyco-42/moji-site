import {readFile,writeFile,mkdir} from "node:fs/promises";

const publicDir=new URL("../public/",import.meta.url);
const assetDir=new URL("search/",publicDir);
const [snapshotText,fullTagText]=await Promise.all([
  readFile(new URL("manwa.json",publicDir),"utf8"),
  readFile(new URL("manwa-tags.txt",publicDir),"utf8"),
]);
// Bits are stable. Existing inverted-index labels are listed first; the other
// aliases are taken only from a work's explicit source tags.
const aliases=[
  ["奇幻","幻想","魔法","异世界","玄幻"],
  ["冒险","历险","寻宝","远征"],
  ["搞笑","喜剧","搞笑滑稽","幽默","爆笑"],
  ["科幻","科學幻想","科学幻想","太空","機器人","机器人","赛博朋克"],
  ["历史","古风","古代","历史题材","歷史"],
  ["悬疑","推理","侦探","懸疑","偵探"],
  ["日常","都市","生活","治愈","療癒"],
  ["知识","科普","教育","学习","知識","科學"],
];
const deny=/(?:\b18\s*\+|\b(?:r[ -]?18|adult|adults only|erotica|explicit|hentai|nsfw|porn(?:ography)?|sex(?:ual)?|uncensored|ntr|bdsm|fetish|smut)\b|成人(?:漫|向|内容)?|情色|色情|性爱|性虐|強姦|强奸|無修正|无修正|限制級|限制级|十八禁|18禁|凌辱|触手|觸手|淫|肉漫|色情漫画|小黄漫|里番|裏番|拔作|调教|調教|催眠性|内射|體內射精|调情|媚药|媚藥|露出|被姦|被奸)/iu;
const priorities=new Map(aliases.flatMap((values,index)=>values.map(value=>[value,1 << index])));
const normalized=new Map();
for(const line of fullTagText.split("\n")){
  const sep=line.indexOf("\t");
  const tag=line.slice(0,sep);
  const flag=priorities.get(tag);
  if(sep<1||!flag)continue;
  for(const v of line.slice(sep+1).split(",")){
    const id=Number(v);
    if(Number.isSafeInteger(id)&&id>0&&id<=999999999)normalized.set(id,(normalized.get(id)??0)|flag);
  }
}
const works=[];
for(const item of JSON.parse(snapshotText).items){
  if(!item||!Number.isSafeInteger(item.id)||item.id<1||item.id>999999999||typeof item.title!=="string"||
    typeof item.tags!=="string"||!item.tags.trim()||item.adult===true||item.isAdult===true)continue;
  const title=item.title.trim(), author=typeof item.author==="string"?item.author.trim().slice(0,90):"";
  if(!title||title.length>150||item.tags.length>1200||deny.test((title+" "+author+" "+item.tags).normalize("NFKC")))continue;
  const parser=(item.tags.normalize("NFKC").trim().split(/[,，、|/]/u)).map(x=>x.trim()).filter(Boolean);
  let bits=normalized.get(item.id)??0;
  for(const t of parser)bits|=priorities.get(t)??0;
  if(bits)works.push([item.id,title,bits,author]);
}
works.sort((a,b)=>a[0]-b[0]);
const byId=new Map(works.map(w=>[w[0],w]));
const wanted=new Map();
// Sample each title's actual genre catalogue at regular quantiles; cap the
// static display candidates per category but retain a complete metadata-bit lookup.
const target=48;
for(let b=0;b<aliases.length;b++){
  const set=[...byId.values()].filter(w=>w[2]&(1<<b));
  const n=Math.min(target,set.length);
  for(let i=0;i<n;i++){
    const item=set[Math.floor((i+0.5)*set.length/n)];
    if(item)wanted.set(item[0],item);
  }
}
const data={version:1,
  works:[...wanted.values()].sort((a,b)=>a[0]-b[0]),
  lookup:[...byId.values()].map(([id,_title,bits])=>[id,bits]),
};
const payload=JSON.stringify(data)+"\n";
if(Buffer.byteLength(payload)>150_000)throw Error("Recommendation tag index exceeds the 150 KB budget");
await mkdir(assetDir,{recursive:true});
await writeFile(new URL("recommend-tags-v1.json",assetDir),payload);
console.log("Recommendation tag index:", data.works.length, "candidate titles,",data.lookup.length,"tagged ids,",Buffer.byteLength(payload),"bytes");
