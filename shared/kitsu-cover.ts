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
