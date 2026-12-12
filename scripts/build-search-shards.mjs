import {normalizeSearchText} from "../shared/search-text.ts";
// 把 catalog.json 切成两类检索分片，写进 public/search/。
// 目的：Functions 不可用（D1 读额度耗尽 / Supabase 未配置）时，前端仍能对十万部目录做完整搜索，
// 而且每次只拉一两个小文件（首字母分片 + 词索引），不把 9.4 MB 的整表塞给浏览器。
//
//   search/<首字母>.json  按标题首字符分桶的完整记录（每桶 items 按热度降序）
//   search/words/<字母>.json  词索引：单词 -> [[桶, 桶内下标], ...]，解决「标题中段词」搜不到的问题
//   search/hot.json       热门榜兜底
//   search/manifest.json  桶计数与词表统计
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const source = JSON.parse(readFileSync(join(root, "public/catalog.json"), "utf8"));
const out = join(root, "public/search");

// catalog.json 是 Kitsu / MangaDex 元数据的快照，可能落后于新加入的可读作品。
// 这里直接用 readable.json 补齐，保证任何一批新素材上线后分片都立刻能搜到它们，
// 不依赖「先重跑 export_catalog.py 再跑本脚本」的人工顺序。
const READABLE_BASE = 100000;
let injected = 0;
try {
  const readable = JSON.parse(readFileSync(join(root, "public/readable.json"), "utf8"));
  const have = new Set(source.items.map((item) => item[0]));
  for (const spec of readable.series ?? []) {
    if (have.has(spec.id)) continue;
    const pages = (spec.chapters ?? []).reduce((sum, chapter) => sum + (chapter.pages?.length ?? 0), 0);
    source.items.push([spec.id, spec.title, 0, READABLE_BASE + pages, spec.cover ?? "", "readable"]);
    have.add(spec.id);
    injected += 1;
  }
} catch (error) {
  console.warn("readable.json missing, shards cover metadata only:", String(error));
}
// 漫蛙（中文源）全站 15,188 部：catalog.json 里全是英文/日文标题，中文关键词在
// 拉丁词索引里必然 0 命中，所以单独注入，并用「汉字二元组」建索引（中文没有词边界）。
let manwaInjected = 0;
const cjkTitles = [];
try {
  const manwa = JSON.parse(readFileSync(join(root, "public/manwa.json"), "utf8"));
  const have = new Set(source.items.map((item) => item[0]));
  for (const item of manwa.items ?? []) {
    const id = "mw-" + item.id;
    if (have.has(id)) continue;
    // 封面必须是本站代理地址：上游图是 AES 密文，直接给客户端只会显示裂图。
    const cover = item.cover ? "/api/md/img/u_" + Buffer.from(item.cover).toString("base64url") : "";
    source.items.push([id, item.title, 0, 0, cover, "manwa"]);
    cjkTitles.push([id, item.title]);
    have.add(id);
    manwaInjected += 1;
  }
} catch (error) {
  console.warn("manwa.json missing, CJK index skipped:", String(error));
}

const wordDir = join(out, "words");
mkdirSync(wordDir, { recursive: true });
for (const file of readdirSync(out)) {
  if (file === "words") continue;
  rmSync(join(out, file), { force: true, recursive: true });
}
for (const file of readdirSync(wordDir)) rmSync(join(wordDir, file), { force: true });

const idDir = join(out, "work-ids");
mkdirSync(idDir, { recursive: true });
const byId = Array.from({ length: 256 }, () => []);
for (const [id, title] of source.items) {
  if (typeof id !== "string" || typeof title !== "string" || !title) continue;
  let key = 0;
  for (let i = 0; i < id.length; i++) key = (Math.imul(key, 31) + id.charCodeAt(i)) & 255;
  byId[key].push([id, title]);
}
byId.forEach((rows, key) => writeFileSync(join(idDir, key + ".json"), JSON.stringify(rows)));

const bucketOf = (title) => {
  const text = (title ?? "").trimStart();
  if (!text) return "u0";
  const char = text[0];
  const lower = char.toLowerCase();
  if (lower >= "a" && lower <= "z") return lower;
  if (lower >= "0" && lower <= "9") return "0";
  const folded = lower.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
  if (folded && folded[0] >= "a" && folded[0] <= "z") return folded[0];
  // 日文假名、汉字等：按码位散列到 8 个桶，避免单个 u 桶过大
  return "u" + (char.codePointAt(0) % 8);
};

const groups = new Map();
for (const item of source.items) {
  const key = bucketOf(normalizeSearchText(item[1])||item[1]);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(item);
}

const keys = [...groups.keys()].sort();
let total = 0;
const buckets = {};
// 记录每个 id 落在哪个桶的第几位，供词索引引用（比重复存整条记录省一半以上体积）。
const where = new Map();
for (const key of keys) {
  const rows = groups.get(key).sort((left, right) => (right[3] ?? 0) - (left[3] ?? 0) || (left[0] < right[0] ? -1 : 1));
  rows.forEach((item, index) => where.set(item[0], [key, index]));
  const raw = JSON.stringify({ bucket: key, count: rows.length, items: rows });
  writeFileSync(join(out, key + ".json"), raw);
  total += Buffer.byteLength(raw);
  buckets[key] = rows.length;
}

// ---- 词索引 ----
// 只收长度 ≥ 3 的拉丁词：2 字母词（to / of / no）命中面太大，靠首字母分片就够了。
const WORDS_PER_TERM = 56;
const popularity = new Map(source.items.map((item) => [item[0], item[3] ?? 0]));
const terms = new Map();
for (const item of source.items) {
  const seen = new Set();
  for (const token of normalizeSearchText(item[1] ?? "").match(/[a-z0-9]+/g) ?? []) {
    if (token.length < 3 || seen.has(token)) continue;
    seen.add(token);
    if (!terms.has(token)) terms.set(token, new Set());
    terms.get(token).add(item[0]);
  }
}
const wordFiles = new Map();
let wordBytes = 0;
for (const [term, ids] of terms) {
  const best = [...ids].sort((left, right) => popularity.get(right) - popularity.get(left)).slice(0, WORDS_PER_TERM);
  const letter = term[0];
  if (!wordFiles.has(letter)) wordFiles.set(letter, {});
  wordFiles.get(letter)[term] = best.map((id) => where.get(id));
}
const wordStats = {};
for (const letter of [...wordFiles.keys()].sort()) {
  const raw = JSON.stringify(wordFiles.get(letter));
  writeFileSync(join(wordDir, letter + ".json"), raw);
  wordBytes += Buffer.byteLength(raw);
  wordStats[letter] = Object.keys(wordFiles.get(letter)).length;
}

// ---- 汉字二元组索引 ----
// cjk.json: 二元组 -> [[桶, 桶内下标], ...]。搜「欺妻复欺妻」时取前两个二元组求交，
// 命中《欺妻复妻欺》这种同字异序的标题（二元组重合度高），再交给前端按相似度排序。
const cjkIndex = new Map();
for (const [id, title] of cjkTitles) {
  const chars = String(title).replace(/[^\u4e00-\u9fff]/g, "");
  if (chars.length < 2) continue;
  const seen = new Set();
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const gram = chars.slice(i, i + 2);
    if (seen.has(gram)) continue;
    seen.add(gram);
    if (!cjkIndex.has(gram)) cjkIndex.set(gram, []);
    cjkIndex.get(gram).push(where.get(id));
  }
}
const cjkRaw = JSON.stringify(Object.fromEntries(cjkIndex));
writeFileSync(join(out, "cjk.json"), cjkRaw);

// 热门榜兜底：/api/trending 在 D1 挂掉时读它（可读作品是占位热度，排除掉）
const hot = source.items.filter((item) => item[5] !== "readable").slice(0, 200);
writeFileSync(join(out, "hot.json"), JSON.stringify({ generated_at: source.generated_at, items: hot }));

writeFileSync(
  join(out, "manifest.json"),
  JSON.stringify({
    generated_at: source.generated_at,
    count: source.items.length,
    injected_readable: injected,
    injected_manwa: manwaInjected,
    buckets,
    words: { letters: Object.keys(wordStats).length, terms: terms.size, per_term: WORDS_PER_TERM, bytes: wordBytes },
    cjk: { grams: cjkIndex.size, bytes: Buffer.byteLength(cjkRaw) },
  }),
);
console.log(
  "shards",
  Object.keys(buckets).length,
  "bytes",
  total,
  "word_letters",
  Object.keys(wordStats).length,
  "word_bytes",
  wordBytes,
  "injected_readable",
  injected,
);

// The browser needs counts until a chapter is explicitly opened. Pages Functions
// read one trusted manifest, instead of parsing all 30,000 URLs on every open.
const collection=JSON.parse(readFileSync(join(root,"public/readable.json"),"utf8"));
const manifests=join(out,"reader");
mkdirSync(manifests,{recursive:true});
for(const book of collection.series){
  if(!/^[A-Za-z0-9_-]+$/.test(book.id))throw Error("Invalid book ID");
  writeFileSync(join(manifests,book.id+".json"),JSON.stringify(book));
  for(const chapter of book.chapters){
    chapter.pageCount=chapter.pages.length;
    chapter.pages=[];
  }
}
writeFileSync(join(out,"reader-index.json"),JSON.stringify(collection));
