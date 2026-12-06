// Normalize how a title is typed, without changing its display or transliterating non-Latin scripts.
export function normalizeSearchText(value:string):string{
  const text=value.toLowerCase().trim();
  if(/^[a-z0-9]+(?: [a-z0-9]+)*$/.test(text))return text;
  return text.normalize("NFKC").normalize("NFD")
    .replace(/([a-z])\p{M}+/gu,"$1").normalize("NFC").toLowerCase()
    .replace(/[&+]/g," and ").replace(/['’]/g,"")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu," ").trim().replace(/\s+/g," ");
}

export const searchWords=(query:string):string[]=>[...new Set(query.match(/[a-z0-9]{3,}/g)??[])]
  .sort((a,b)=>b.length-a.length).slice(0,6);

export function mergeSearchPasses<T extends readonly [string,...unknown[]]>(first:T[],second:T[]):T[]{
  const rows=new Map(first.map(item=>[item[0],item]));
  // Keep the visible order while updating metadata, and append previously missing hits.
  for(const item of second){
    const before=rows.get(item[0]);
    rows.set(item[0],before?.[4]&&!item[4]?before:item);
  }
  return [...rows.values()];
}

// Character-based CJK matching must not silently discard a typed Latin code.
export function respectsMixedSearch(query:string,title:string):boolean{
  if(!/\p{Script=Han}/u.test(query))return true;
  const words=query.match(/[a-z0-9]{3,}/g);
  if(!words?.length)return true;
  const haystack=normalizeSearchText(title);
  return words.every(word=>haystack.includes(word));
}
