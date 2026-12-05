import assert from "node:assert/strict";
import {coverIdentifier,kitsuCover,mangaDexArtwork,mangaDexCover,safeManwaCover} from "../functions/api/_lib/catalog-cover.ts";
assert.equal(coverIdentifier("mw-0"),null);
assert.equal(coverIdentifier("http://other.example/cover.png"),null);
assert.deepEqual(coverIdentifier("mw-30737"),{id:"30737",source:"manwa"});
const id="06539daf-e44b-4a06-9793-dc9f6ba8dd55", name="safe-cover.jpg";
const fixture=(contentRating,fileName)=>({data:{id,attributes:{contentRating},relationships:[{type:"cover_art",attributes:{fileName}}]}});
assert.equal(mangaDexCover(id,fixture("safe",name)),"https://uploads.mangadex.org/covers/"+id+"/"+name+".256.jpg");
assert.equal(mangaDexCover(id,fixture("safe","../unknown.jpg")),null);
assert.equal(mangaDexCover(id,fixture("erotica",name)),null);
assert.deepEqual(mangaDexArtwork(id,fixture("erotica",name)),{cover:null,restricted:true});
assert.deepEqual(mangaDexArtwork(id,fixture("safe",null)),{cover:null});
assert.equal(mangaDexCover("11111111-1111-1111-1111-111111111111",fixture("safe",name)),null);
assert.equal(safeManwaCover("https://tu.mhttu.cc/en_images/202512/cover/30737.jpg"),true);
assert.equal(safeManwaCover("https://tu.mhttu.cc.other.invalid/en_images/202512/cover/30737.jpg"),false);
assert.equal(safeManwaCover("https://tu.mhttu.cc:80/en_images/202512/cover/30737.jpg"),false);
console.log("Cover resolver restricts IDs, trustworthy CDN origins, paths and safe ratings");

const officialLegacy=(id)=>"https://media.kitsu.app/manga/poster_images/"+id+"/tiny.jpg";
const officialHashed=(id)=>"https://media.kitsu.app/manga/"+id+"/poster_image/tiny-a377f4fb5facf713d8b27750a4d5dad6.jpeg";
const kitsu=(id,ageRating,tiny,nsfw=false)=>({data:{id,type:"manga",attributes:{ageRating,nsfw,posterImage:{tiny}}}});
assert.equal(coverIdentifier("kitsu-001"),null);
assert.deepEqual(coverIdentifier("kitsu-23965"),{id:"23965",source:"kitsu"});
for(const [id,rating,link] of [
  ["23965","R",officialLegacy],["14646",null,officialLegacy],["25543",null,officialHashed],
  ["33535","R",officialLegacy],["26282","R",officialLegacy],["25294",null,officialLegacy],
  ["39544",null,officialLegacy],["78179","R",officialHashed],
]){
  assert.equal(kitsuCover(id,kitsu(id,rating,link(id))),link(id),id);
}
for(const [rating,url,nsfw] of [
  ["R18",officialLegacy("23965"),false],["R",officialLegacy("23965"),true],[null,officialLegacy("23965"),false],
  ["PG",officialLegacy("14646"),false],["PG",officialLegacy("23965")+"?q=1",false],
  ["PG",officialLegacy("23965").replace("media.kitsu.app","media.kitsu.app.evil.invalid"),false],
  ["PG",officialHashed("23965").replace("tiny-","large-"),false],
])assert.equal(kitsuCover("23965",kitsu("23965",rating,url,nsfw)),null);
assert.equal(kitsuCover("23965",kitsu("14646","R",officialLegacy("23965"))),null);
console.log("Kitsu cover resolver accepts both official tiny-poster URL forms and rejects unrated unrelated/unsafe/mismatched entries");

const {verifiedKitsuCover,isKitsuCoverUrl}=await import("../shared/kitsu-cover.ts");
for(const id of [23965,14646,25543,33535,26282,25294,39544,78179])assert.equal(isKitsuCoverUrl(String(id),verifiedKitsuCover("kitsu-"+id)??""),true);
assert.equal(verifiedKitsuCover("constructor"),undefined);

const {readFile,readdir}=await import("node:fs/promises");
const snapshotDir=new URL("../public/catalog-thumbnails/",import.meta.url);
const thumbnailIds=JSON.parse(await readFile(new URL("../shared/mangadex-thumbnail-ids.json",import.meta.url),"utf8"));
assert.deepEqual(thumbnailIds,(await readdir(snapshotDir)).filter(name=>name.endsWith(".jpg")).map(name=>name.slice(0,-4)).sort());
for(const fullId of thumbnailIds){
  assert.equal(coverIdentifier(fullId)?.source,"mangadex");
  const jpg=await readFile(new URL(fullId+".jpg",snapshotDir));
  assert.equal(jpg.readUInt16BE(0),0xffd8);
}
