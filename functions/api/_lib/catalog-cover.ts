export { kitsuCover } from "../../../shared/kitsu-cover.ts";
import {kitsuCoverIdentifier} from "../../../shared/kitsu-cover.ts";

const mm=/^mw-([1-9]\d{0,8})$/;
const md=/^mangadex-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export function coverIdentifier(value:string){
  const a=mm.exec(value); if(a)return {source:"manwa" as const,id:a[1]};
  const b=md.exec(value); if(b)return {source:"mangadex" as const,id:b[1]};
  const c=kitsuCoverIdentifier.exec(value); if(c)return {source:"kitsu" as const,id:c[1]};
  return null;
}

export function mangaDexArtwork(id:string,payload:unknown):{cover:string|null;restricted?:true}{
  if(!md.test("mangadex-"+id)||!payload||typeof payload!=="object")return {cover:null};
  const d=(payload as {data?:{id?:unknown;attributes?:{contentRating?:unknown};relationships?:{type?:unknown;attributes?:{fileName?:unknown}}[]}}).data;
  if(d?.id!==id)return {cover:null};
  if(d.attributes?.contentRating!=="safe")return typeof d.attributes?.contentRating==="string"?{cover:null,restricted:true}:{cover:null};
  if(!Array.isArray(d.relationships))return {cover:null};
  const name=d.relationships.find(x=>x?.type==="cover_art")?.attributes?.fileName;
  if(typeof name!=="string"||!/^[-_a-z0-9]{1,195}\.(?:jpe?g|png|webp|avif)$/i.test(name))return {cover:null};
  return {cover:"https://uploads.mangadex.org/covers/"+id+"/"+name+".256.jpg"};
}

export function mangaDexCover(id:string,payload:unknown):string|null{
  return mangaDexArtwork(id,payload).cover;
}

export function safeManwaCover(raw:string):boolean {
  try {
    const url=new URL(raw);
    return url.protocol==="https:" && !url.username && !url.password && !url.port &&
      ["tu.mhttu.cc","tu.mwzu.cc"].includes(url.hostname) && /^\/en_images\/[a-z0-9/_\-.]{1,360}\.(?:jpg|jpeg|png|webp|avif)$/i.test(url.pathname);
  } catch { return false; }
}

// Workerd supports manual/follow. Reject redirects without contacting a second origin.
export async function fetchCoverSource(url: string, headers: Record<string,string>, timeout: number) {
  const response = await fetch(url,{headers,redirect:"manual",signal:AbortSignal.timeout(timeout)});
  if(response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error("Unexpected cover redirect");
  }
  return response;
}
