// Warm safe public thumbnail assets from live catalogue searches. No account data.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { coverIdentifier, mangaDexArtwork } from "../functions/api/_lib/catalog-cover.ts";

if (!process.argv[2]) throw Error("Usage: node scripts/seed-mangadex-thumbnails.mjs <catalogue search> [...]");
const root = new URL("../public/catalog-thumbnails/", import.meta.url);
const origin = "https://moji.lilyco42.top";
const headers = { "User-Agent": "moji-site/1.0 (manga catalog reader)" };
const ids = new Set();
for (const q of process.argv.slice(2,12)) {
  const search = new URL("/api/search", origin);
  search.search = new URLSearchParams({q,complete:"1",limit:"40"}).toString();
  const r = await fetch(search,{headers,signal:AbortSignal.timeout(8000)});
  if(!r.ok) throw Error("Search returned "+r.status);
  const data = await r.json();
  for (const [fullId] of data.items) if(coverIdentifier(fullId)?.source==="mangadex")ids.add(fullId);
}
await mkdir(root,{recursive:true});
const counts = {saved:0,already:0,restricted:0,missing:0,unavailable:0};
const queue = [...ids];
async function pull() {
  while (queue.length) {
    const fullId = queue.shift();
    try{
      const file = new URL(fullId+".jpg",root);
      if(await readFile(file).then(()=>true,()=>false)){counts.already++;continue;}
      const id = coverIdentifier(fullId).id;
      const upstream = await fetch("https://api.mangadex.org/manga/"+id+"?includes%5B%5D=cover_art",{headers,signal:AbortSignal.timeout(7000)});
      if(!upstream.ok){counts.unavailable++;continue;}
      const artwork = mangaDexArtwork(id,await upstream.json());
      if(artwork.restricted){counts.restricted++;continue;}
      if(!artwork.cover){counts.missing++;continue;}
      const image = await fetch(artwork.cover,{headers,signal:AbortSignal.timeout(7000),redirect:"error"});
      if(!image.ok||!image.headers.get("content-type")?.startsWith("image/jpeg")||Number(image.headers.get("content-length"))>512_000){
        counts.unavailable++;continue;
      }
      const bytes = new Uint8Array(await image.arrayBuffer());
      if(bytes.length<8||bytes.length>512_000||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217){
        counts.unavailable++;continue;
      }
      await writeFile(file,bytes);
      counts.saved++;
    }catch{counts.unavailable++;}
  }
}
await Promise.all(Array.from({length:3},pull));
const entries=(await readdir(root)).filter(name=>name.endsWith(".jpg")&&coverIdentifier(name.slice(0,-4))?.source==="mangadex").map(name=>name.slice(0,-4)).sort();
await writeFile(new URL("../shared/mangadex-thumbnail-ids.json",import.meta.url),JSON.stringify(entries,null,2)+"\n");
console.log(JSON.stringify({total:ids.size,...counts}));
