// Fast responses require both an exact local title (or canonical alias) and enough matching candidates.
export function sufficientLocal(rows: readonly (readonly [string, string, ...unknown[]])[], raw: string, canonical: string, limit: number): boolean {
  const terms = [...new Set([raw,canonical].map(s=>s.trim().toLowerCase()).filter(Boolean))];
  if (!terms.length) return false;
  const known = new Set<string>();
  let exact = false;
  for(const [id,name] of rows){
    const title=name.trim().toLowerCase();
    if(terms.includes(title)) exact = true;
    if(terms.some(t=>title.includes(t))) known.add(id);
  }
  return exact && known.size>=Math.min(8, Math.max(4, Math.ceil(limit/4)));
}

export function softDeadline<T>(pending:Promise<T>, ms:number):Promise<{ready:true;value:T}|{ready:false}> {
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>resolve({ready:false}),ms);
    pending.then(value=>{clearTimeout(timer);resolve({ready:true,value});},error=>{clearTimeout(timer);reject(error);});
  });
}

// Preserve the first row's ordering and attribution, but fill a missing artwork
// reference from a later record only when both records identify the same source and work.
type CatalogRow=[string,string,number,number,string,string];
export function keepSearchCovers(rows:readonly CatalogRow[]):CatalogRow[]{
  const out=new Map<string,CatalogRow>();
  for(const row of rows){
    const prev=out.get(row[0]);
    if(!prev)out.set(row[0],row);
    else if(!prev[4]&&row[4]&&prev[5]===row[5]){
      const filled:CatalogRow=[...prev];
      filled[4]=row[4];
      out.set(row[0],filled);
    }
  }
  return [...out.values()];
}
