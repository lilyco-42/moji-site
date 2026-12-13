import { useEffect, useState } from "react";
import { Sparkles, ChevronRight } from "lucide-react";
import { CommunitySection } from "./Social";

type Caption = {id:string;label:string};
type Work = {id:string;title:string;reason:string};
type Feed = {topics:Caption[];items:Work[]};
const valid=/^[a-z0-9][a-z0-9_-]{0,70}$/i;

export function RelatedWorks({id}:{id:string}) {
  const [feed,setFeed]=useState<Feed|null>(null);
  useEffect(()=>{
    setFeed(null);
    if(!valid.test(id))return;
    const abort=new AbortController();
    void fetch("/api/recommendations/related/"+encodeURIComponent(id),{credentials:"same-origin",signal:abort.signal})
      .then(async r=>r.ok?await r.json() as Feed:null)
      .then(x=>{if(!abort.signal.aborted&&x&&Array.isArray(x.items)&&Array.isArray(x.topics))setFeed(x);})
      .catch(()=>{});
    return ()=>abort.abort();
  },[id]);
  if(!feed?.items.length)return null;
  return <CommunitySection title="同类作品" aside={<Sparkles size={15} aria-hidden="true" className="text-ink-400"/>}>
    <p className="text-xs text-ink-400">根据本作的目录标签：{feed.topics.map(t=>t.label).join(" · ")}</p>
    <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
      {feed.items.filter(w=>w.id!==id&&valid.test(w.id)).map(work=><li key={work.id} className="min-w-0">
        <a className="row flex items-center gap-2 rounded-lg border border-white/10 px-2.5 py-2 text-sm text-ink-100" href={"#/series/"+encodeURIComponent(work.id)}>
          <span className="min-w-0 flex-1 break-words">{work.title}<span className="mt-0.5 block text-xs text-ink-400">{work.reason}</span></span>
          <ChevronRight size={14} className="shrink-0 text-ink-400" aria-hidden="true"/>
        </a>
      </li>)}
    </ul>
  </CommunitySection>;
}
