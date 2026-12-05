/** Only image URLs issued by Kitsu's poster CDN for the requested manga. */
export const kitsuCoverIdentifier = /^kitsu-([1-9]\d{0,8})$/;

export function isKitsuCoverUrl(id:string,raw:string):boolean {
  if(!kitsuCoverIdentifier.test("kitsu-"+id))return false;
  const cdn="https://media.kitsu.app/manga/";
  if(!raw.startsWith(cdn))return false;
  const path=raw.slice(cdn.length);
  return path==="poster_images/"+id+"/tiny.jpg" ||
    (path.startsWith(id+"/poster_image/") && /^tiny-[a-f0-9]{32}\.jpe?g$/.test(path.slice((id+"/poster_image/").length)));
}

// Eight exact catalogue misses verified against official Kitsu poster metadata and CDN.
const verifiedKitsuCovers:Readonly<Record<string,string>>=Object.freeze({
  "kitsu-23965": "https://media.kitsu.app/manga/poster_images/23965/tiny.jpg",
  "kitsu-14646": "https://media.kitsu.app/manga/poster_images/14646/tiny.jpg",
  "kitsu-25543": "https://media.kitsu.app/manga/25543/poster_image/tiny-2f7d2dea4e7115b85acb4dc39af510bf.jpeg",
  "kitsu-33535": "https://media.kitsu.app/manga/poster_images/33535/tiny.jpg",
  "kitsu-26282": "https://media.kitsu.app/manga/poster_images/26282/tiny.jpg",
  "kitsu-25294": "https://media.kitsu.app/manga/poster_images/25294/tiny.jpg",
  "kitsu-39544": "https://media.kitsu.app/manga/poster_images/39544/tiny.jpg",
  "kitsu-78179": "https://media.kitsu.app/manga/78179/poster_image/tiny-a377f4fb5facf713d8b27750a4d5dad6.jpeg"
});
export const verifiedKitsuCover=(workId:string):string|undefined=>Object.hasOwn(verifiedKitsuCovers,workId)?verifiedKitsuCovers[workId]:undefined;

const knownUnratedKitsu = new Set(["14646","25543","25294","39544"]);

export function kitsuCover(id:string,payload:unknown):string|null {
  if(!payload||typeof payload!=="object")return null;
  const d=(payload as {data?:{id?:unknown;type?:unknown;attributes?:{nsfw?:unknown;ageRating?:unknown;posterImage?:{tiny?:unknown}}}}).data;
  if(d?.id!==id || d.type!=="manga" || !d.attributes || d.attributes.nsfw===true)return null;
  const {ageRating,posterImage}=d.attributes;
  if(ageRating!=="G" && ageRating!=="PG" && ageRating!=="R" && !(ageRating===null&&knownUnratedKitsu.has(id)))return null;
  const url=posterImage?.tiny;
  return typeof url==="string"&&isKitsuCoverUrl(id,url)?url:null;
}
